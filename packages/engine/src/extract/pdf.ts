import { open, type FileHandle } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  getDocument,
  GlobalWorkerOptions,
  PDFDataRangeTransport,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { Block } from '../chunker';
import { countWords } from '../text';
import { ExtractError, type ExtractedPage, type ExtractOptions } from './types';

const require = createRequire(import.meta.url);
const PDFJS_DIR = dirname(require.resolve('pdfjs-dist/package.json'));
GlobalWorkerOptions.workerSrc = pathToFileURL(join(PDFJS_DIR, 'legacy/build/pdf.worker.mjs')).href;

interface TextItemLike {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
}

function isTextItem(x: unknown): x is TextItemLike {
  return typeof x === 'object' && x !== null && 'str' in x && 'transform' in x;
}

/** Feeds pdf.js only the byte ranges it asks for, so large files never load whole into memory. */
class FileRangeTransport extends PDFDataRangeTransport {
  constructor(
    length: number,
    initial: Uint8Array,
    private readonly fh: FileHandle,
  ) {
    super(length, initial);
  }
  override requestDataRange(begin: number, end: number): void {
    const len = Math.max(0, end - begin);
    const buf = Buffer.alloc(len);
    this.fh
      .read(buf, 0, len, begin)
      .then(({ bytesRead }) => this.onDataRange(begin, new Uint8Array(buf.buffer, buf.byteOffset, bytesRead)))
      .catch(() => this.onDataRange(begin, new Uint8Array(0)));
  }
}

export interface OpenedPdf {
  doc: PDFDocumentProxy;
  close: () => Promise<void>;
}

export async function openPdf(path: string): Promise<OpenedPdf> {
  const fh = await open(path, 'r');
  const { size } = await fh.stat();
  const initialLen = Math.min(size, 128 * 1024);
  const initial = Buffer.alloc(initialLen);
  await fh.read(initial, 0, initialLen, 0);
  const transport = new FileRangeTransport(size, new Uint8Array(initial.buffer, initial.byteOffset, initialLen), fh);
  const task = getDocument({
    range: transport,
    length: size,
    rangeChunkSize: 128 * 1024,
    disableAutoFetch: true,
    disableStream: true,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
    standardFontDataUrl: join(PDFJS_DIR, 'standard_fonts') + '/',
    cMapUrl: join(PDFJS_DIR, 'cmaps') + '/',
    cMapPacked: true,
  });
  let doc: PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (err) {
    await fh.close();
    const name = (err as { name?: string }).name;
    if (name === 'PasswordException') throw new ExtractError('password', 'This PDF is password-protected. Remove the password and upload it again.');
    throw new ExtractError(`pdf open failed: ${(err as Error).message}`, 'This PDF could not be opened. It may be damaged.');
  }
  return {
    doc,
    close: async () => {
      try {
        await doc.destroy();
      } finally {
        await fh.close();
      }
    },
  };
}

interface Line {
  text: string;
  y: number;
  x: number;
  size: number;
}

function fontSize(t: number[]): number {
  return Math.max(1, Math.hypot(t[2] ?? 0, t[3] ?? 0));
}

/** Groups pdf.js text items into lines. */
function toLines(items: TextItemLike[]): Line[] {
  const lines: Line[] = [];
  let cur: Line | null = null;
  let lastEnd = 0;
  for (const it of items) {
    if (!it.str && !it.hasEOL) continue;
    const size = fontSize(it.transform);
    const x = it.transform[4] ?? 0;
    const y = it.transform[5] ?? 0;
    if (!cur || Math.abs(y - cur.y) > Math.max(cur.size, size) * 0.5) {
      if (cur && cur.text.trim()) lines.push(cur);
      cur = { text: it.str, y, x, size };
    } else {
      const gap = x - lastEnd;
      const needsSpace = gap > size * 0.15 && !cur.text.endsWith(' ') && !it.str.startsWith(' ');
      cur.text += (needsSpace ? ' ' : '') + it.str;
      cur.size = Math.max(cur.size, size);
    }
    lastEnd = x + (it.width || 0);
    if (it.hasEOL) {
      if (cur.text.trim()) lines.push(cur);
      cur = null;
    }
  }
  if (cur && cur.text.trim()) lines.push(cur);
  return lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text);
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

/** Turns one page's lines into heading and paragraph blocks. */
export function linesToBlocks(lines: Line[], bodySize: number, page: number): Block[] {
  const blocks: Block[] = [];
  let para: Line[] = [];
  const flushPara = () => {
    if (!para.length) return;
    let text = '';
    for (const l of para) {
      if (!text) text = l.text;
      else if (/\p{L}-$/u.test(text) && /^\p{Ll}/u.test(l.text)) text = text.slice(0, -1) + l.text;
      else text += ' ' + l.text;
    }
    blocks.push({ type: 'para', text, page });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    // Page numbers and bare running numbers are noise.
    if (/^(page\s+)?\d{1,4}$/i.test(l.text)) continue;
    const ratio = bodySize > 0 ? l.size / bodySize : 1;
    const isHeading = ratio >= 1.18 && countWords(l.text) <= 16 && l.text.length <= 120;
    if (isHeading) {
      flushPara();
      const level = ratio >= 1.6 ? 1 : ratio >= 1.3 ? 2 : 3;
      const prev = blocks[blocks.length - 1];
      // A heading that wraps onto two lines arrives as two lines of the same size.
      if (prev && prev.type === 'heading' && prev.level === level && i > 0 && Math.abs((lines[i - 1]?.size ?? 0) - l.size) < 0.5) {
        prev.text += ' ' + l.text;
      } else {
        blocks.push({ type: 'heading', level, text: l.text, page });
      }
      continue;
    }
    const prev = para[para.length - 1];
    if (prev) {
      const gap = Math.abs(prev.y - l.y);
      const bigGap = gap > Math.max(prev.size, l.size) * 1.75;
      const sizeChange = Math.abs(prev.size - l.size) > 1.5;
      const listItem = /^([-*•▪●]|\d+[.)]|[a-z][.)])\s+/i.test(l.text);
      if (bigGap || sizeChange || listItem) flushPara();
    }
    para.push(l);
  }
  flushPara();
  return blocks;
}

/** PDF extractor: page by page, resumable from any page. */
export async function* extractPdf(path: string, opts: ExtractOptions): AsyncGenerator<ExtractedPage> {
  const { doc, close } = await openPdf(path);
  try {
    const total = doc.numPages;
    if (total > opts.maxPages) {
      throw new ExtractError(`too many pages: ${total}`, `This PDF has ${total} pages. The limit is ${opts.maxPages} pages per file.`);
    }
    let title: string | undefined;
    try {
      const meta = await doc.getMetadata();
      const info = meta.info as { Title?: unknown } | undefined;
      if (info && typeof info.Title === 'string' && info.Title.trim()) title = info.Title.trim();
    } catch {
      // Metadata is optional.
    }
    opts.onMeta?.({ pageCount: total, ...(title ? { title } : {}) });
    const sizes: number[] = [];
    for (let n = opts.startIndex + 1; n <= total; n++) {
      opts.signal?.throwIfAborted();
      const page: PDFPageProxy = await doc.getPage(n);
      const tc = await page.getTextContent();
      const items: TextItemLike[] = [];
      for (const it of tc.items) if (isTextItem(it)) items.push(it);
      const lines = toLines(items);
      const chars = lines.reduce((a, l) => a + l.text.length, 0);
      // Body size: weighted median of line sizes seen so far (robust to title pages).
      for (const l of lines) for (let k = 0; k < Math.min(20, Math.ceil(l.text.length / 20)); k++) sizes.push(Math.round(l.size * 2) / 2);
      if (sizes.length > 4000) sizes.splice(0, sizes.length - 4000);
      const body = median(sizes);
      const blocks = linesToBlocks(lines, body, n);
      page.cleanup();
      if (n % 50 === 0) await doc.cleanup(true);
      yield {
        index: n - 1,
        page: n,
        total,
        blocks,
        progress: { done: n, total, unit: 'page' },
        scanned: chars < 20,
      };
    }
  } finally {
    await close();
  }
}
