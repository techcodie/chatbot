import { SaxesParser } from 'saxes';
import yauzl from 'yauzl';
import type { Readable } from 'node:stream';
import type { Block } from '../chunker';
import { zipEntries } from './detect';
import { ExtractError, LIMITS, type ExtractedPage, type ExtractOptions } from './types';

const BLOCKS_PER_PAGE = 40;

function openEntry(path: string, name: string): Promise<Readable | null> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('zip open failed'));
      let found = false;
      zip.on('entry', (e: yauzl.Entry) => {
        if (e.fileName === name) {
          found = true;
          zip.openReadStream(e, (err2, stream) => {
            if (err2 || !stream) return reject(err2 ?? new Error('entry open failed'));
            stream.on('end', () => zip.close());
            resolve(stream);
          });
        } else zip.readEntry();
      });
      zip.on('end', () => {
        if (!found) resolve(null);
      });
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

/** Counts real decompressed bytes as they stream, so a zip that lies about sizes is still capped. */
async function* capped(stream: Readable, cap: number): AsyncGenerator<string> {
  let total = 0;
  for await (const c of stream as AsyncIterable<Buffer>) {
    total += c.length;
    if (total > cap) {
      stream.destroy();
      throw new ExtractError('docx decompressed size over cap', 'This Word file expands to more than the size limit and cannot be read safely.');
    }
    yield c.toString('utf8');
  }
}

/** Maps style ids to heading levels from word/styles.xml (small file). */
async function headingStyles(path: string): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  const s = await openEntry(path, 'word/styles.xml');
  if (!s) return map;
  const parser = new SaxesParser({ xmlns: false });
  let curId: string | null = null;
  parser.on('opentag', (tag) => {
    const a = tag.attributes as Record<string, string>;
    if (tag.name === 'w:style') curId = a['w:styleId'] ?? null;
    else if (curId && tag.name === 'w:name') {
      const name = (a['w:val'] ?? '').toLowerCase();
      const m = /^heading\s*(\d)$/.exec(name);
      if (m) map.set(curId, Number(m[1]));
      else if (name === 'title') map.set(curId, 1);
      else if (name === 'subtitle') map.set(curId, 2);
    } else if (curId && tag.name === 'w:outlineLvl') {
      const lvl = Number(a['w:val']);
      if (Number.isFinite(lvl) && lvl < 6 && !map.has(curId)) map.set(curId, lvl + 1);
    }
  });
  parser.on('closetag', (tag) => {
    if (tag.name === 'w:style') curId = null;
  });
  for await (const chunk of capped(s, 8 * 1024 * 1024)) parser.write(chunk);
  parser.close();
  return map;
}

/** Word extractor: streams word/document.xml; images and other parts are never decompressed. */
export async function* extractDocx(path: string, opts: ExtractOptions): AsyncGenerator<ExtractedPage> {
  const entries = await zipEntries(path);
  const declared = entries.reduce((a, e) => a + e.uncompressed, 0);
  const docEntry = entries.find((e) => e.name === 'word/document.xml');
  if (!docEntry) throw new ExtractError('no document.xml', 'This Word file has no text body.');
  if (docEntry.uncompressed > LIMITS.maxDocxUncompressed || declared > LIMITS.maxDocxUncompressed * 4) {
    throw new ExtractError('docx too large uncompressed', 'This Word file expands to more than the size limit and cannot be read safely.');
  }
  const styles = await headingStyles(path);
  const stream = await openEntry(path, 'word/document.xml');
  if (!stream) throw new ExtractError('no document.xml', 'This Word file has no text body.');

  const parser = new SaxesParser({ xmlns: false });
  const blocks: Block[] = [];
  let para: { text: string; style: string | null; list: boolean } | null = null;
  let inText = false;
  let tableDepth = 0;
  let row: string[] | null = null;
  let cell: string[] | null = null;
  let tableRows: string[][] = [];
  let firstHeading: string | null = null;

  const emitTable = () => {
    if (!tableRows.length) return;
    const header = tableRows[0]!;
    const looksHeader = tableRows.length > 1 && header.every((h) => h.length > 0 && h.length < 60);
    if (looksHeader) {
      for (const r of tableRows.slice(1)) {
        const lines = r.map((v, i) => (v ? `${header[i] || `Column ${i + 1}`}: ${v}` : '')).filter(Boolean);
        if (lines.length) blocks.push({ type: 'row', text: lines.join('\n'), page: null });
      }
    } else {
      for (const r of tableRows) {
        const t = r.filter(Boolean).join(' | ');
        if (t) blocks.push({ type: 'para', text: t, page: null });
      }
    }
    tableRows = [];
  };

  parser.on('opentag', (tag) => {
    const a = tag.attributes as Record<string, string>;
    switch (tag.name) {
      case 'w:tbl':
        tableDepth++;
        break;
      case 'w:tr':
        if (tableDepth === 1) row = [];
        break;
      case 'w:tc':
        if (tableDepth === 1) cell = [];
        break;
      case 'w:p':
        para = { text: '', style: null, list: false };
        break;
      case 'w:pStyle':
        if (para) para.style = a['w:val'] ?? null;
        break;
      case 'w:numPr':
        if (para) para.list = true;
        break;
      case 'w:t':
        inText = true;
        break;
      case 'w:tab':
        if (para) para.text += ' ';
        break;
      case 'w:br':
      case 'w:cr':
        if (para) para.text += '\n';
        break;
      default:
        break;
    }
  });
  parser.on('text', (t) => {
    if (inText && para) para.text += t;
  });
  parser.on('closetag', (tag) => {
    switch (tag.name) {
      case 'w:t':
        inText = false;
        break;
      case 'w:p': {
        if (!para) break;
        const text = para.text.replace(/[ \t]+/g, ' ').trim();
        if (text) {
          if (tableDepth > 0) {
            cell?.push(text);
          } else {
            const level = para.style ? styles.get(para.style) ?? (/^heading(\d)$/i.exec(para.style)?.[1] ? Number(/^heading(\d)$/i.exec(para.style)![1]) : 0) : 0;
            if (level > 0 && text.length < 200) {
              blocks.push({ type: 'heading', level, text, page: null });
              firstHeading ??= text;
            } else {
              blocks.push({ type: 'para', text: para.list ? `• ${text}` : text, page: null });
            }
          }
        }
        para = null;
        break;
      }
      case 'w:tc':
        if (tableDepth === 1 && row && cell) row.push(cell.join(' ').trim());
        cell = null;
        break;
      case 'w:tr':
        if (tableDepth === 1 && row) tableRows.push(row);
        row = null;
        break;
      case 'w:tbl':
        tableDepth--;
        if (tableDepth === 0) emitTable();
        break;
      default:
        break;
    }
  });

  let index = 0;
  const take = (all: boolean): ExtractedPage[] => {
    const pages: ExtractedPage[] = [];
    while (blocks.length >= BLOCKS_PER_PAGE || (all && blocks.length)) {
      const part = blocks.splice(0, BLOCKS_PER_PAGE);
      pages.push({ index, page: null, total: null, blocks: part, progress: { done: 0, total: 100, unit: 'percent' } });
      index++;
    }
    return pages;
  };
  let read = 0;
  for await (const chunk of capped(stream, LIMITS.maxDocxUncompressed)) {
    opts.signal?.throwIfAborted();
    read += chunk.length;
    parser.write(chunk);
    for (const p of take(false)) {
      p.progress.done = Math.min(99, Math.round((read / Math.max(1, docEntry.uncompressed)) * 100));
      if (p.index >= opts.startIndex) yield p;
    }
  }
  parser.close();
  if (firstHeading) opts.onMeta?.({ title: firstHeading });
  for (const p of take(true)) {
    p.progress.done = 100;
    if (p.index >= opts.startIndex) yield p;
  }
}
