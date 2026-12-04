import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { parse } from 'csv-parse';
import ExcelJS from 'exceljs';
import type { Block } from '../chunker';
import { zipEntries } from './detect';
import { ExtractError, LIMITS, type ExtractedPage, type ExtractOptions } from './types';

const ROWS_PER_PAGE = 100;

/** A header pair that means "this sheet is a list of questions and answers". */
export function isQaHeader(header: string[]): boolean {
  if (header.length !== 2) return false;
  const [a, b] = header.map((h) => h.trim().toLowerCase());
  return /^(q|question|questions|faq|query)$/.test(a ?? '') && /^(a|answer|answers|reply|response)$/.test(b ?? '');
}

function rowText(header: string[], values: string[]): string {
  const lines: string[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = (values[i] ?? '').replace(/\s+/g, ' ').trim();
    if (!v) continue;
    const h = (header[i] ?? '').replace(/\s+/g, ' ').trim() || `Column ${i + 1}`;
    lines.push(`${h}: ${v}`);
  }
  return lines.join('\n');
}

async function sniffDelimiter(path: string): Promise<string> {
  const fh = await open(path, 'r');
  try {
    const b = Buffer.alloc(8192);
    const { bytesRead } = await fh.read(b, 0, b.length, 0);
    const first = b.subarray(0, bytesRead).toString('utf8').split(/\r?\n/)[0] ?? '';
    const counts: [string, number][] = [',', ';', '\t', '|'].map((d) => [d, first.split(d).length - 1]);
    counts.sort((x, y) => y[1] - x[1]);
    return counts[0] && counts[0][1] > 0 ? counts[0][0] : ',';
  } finally {
    await fh.close();
  }
}

/** CSV: each row becomes a record ("Column: value" lines); a two-column Q/A sheet becomes FAQs. */
export async function* extractCsv(path: string, opts: ExtractOptions): AsyncGenerator<ExtractedPage> {
  const delimiter = await sniffDelimiter(path);
  const parser = createReadStream(path).pipe(
    parse({ delimiter, bom: true, relax_column_count: true, relax_quotes: true, skip_empty_lines: true, trim: true }),
  );
  let header: string[] | null = null;
  let qa = false;
  const faqs: { question: string; answer: string }[] = [];
  let blocks: Block[] = [];
  let rows = 0;
  let index = 0;
  for await (const rec of parser as AsyncIterable<string[]>) {
    opts.signal?.throwIfAborted();
    if (!header) {
      header = rec.map((h) => String(h));
      qa = isQaHeader(header);
      continue;
    }
    rows++;
    if (rows > LIMITS.maxRows) throw new ExtractError('too many rows', `This sheet has more than ${LIMITS.maxRows.toLocaleString('en-IN')} rows. Split it into smaller files.`);
    if (qa) {
      const [q, a] = rec;
      if (q && a) faqs.push({ question: String(q).trim(), answer: String(a).trim() });
      continue;
    }
    const text = rowText(header, rec.map(String));
    if (text) blocks.push({ type: 'row', text, page: null });
    if (blocks.length >= ROWS_PER_PAGE) {
      const p: ExtractedPage = { index, page: null, total: null, blocks, progress: { done: rows, total: rows, unit: 'row' } };
      blocks = [];
      index++;
      if (p.index >= opts.startIndex) yield p;
    }
  }
  if (qa) opts.onMeta?.({ faqs });
  if (blocks.length && index >= opts.startIndex) {
    yield { index, page: null, total: null, blocks, progress: { done: rows, total: rows, unit: 'row' } };
  }
}

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('richText' in v && Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('');
    if ('text' in v && typeof v.text === 'string') return v.text;
    if ('result' in v && v.result !== undefined && v.result !== null) return cellText(v.result as ExcelJS.CellValue);
    if ('error' in v) return '';
  }
  return '';
}

/** XLSX: streamed sheet by sheet; same row/FAQ rules as CSV. */
export async function* extractXlsx(path: string, opts: ExtractOptions): AsyncGenerator<ExtractedPage> {
  const entries = await zipEntries(path);
  const declared = entries.reduce((a, e) => a + e.uncompressed, 0);
  if (declared > LIMITS.maxXlsxUncompressed) {
    throw new ExtractError('xlsx too large', 'This spreadsheet expands to more than the size limit and cannot be read safely.');
  }
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(path, {
    sharedStrings: 'cache',
    hyperlinks: 'ignore',
    worksheets: 'emit',
    styles: 'ignore',
    entries: 'emit',
  });
  const faqs: { question: string; answer: string }[] = [];
  let blocks: Block[] = [];
  let rows = 0;
  let index = 0;
  for await (const sheet of reader) {
    let header: string[] | null = null;
    let qa = false;
    const sheetName = (sheet as unknown as { name?: string }).name ?? '';
    for await (const row of sheet) {
      opts.signal?.throwIfAborted();
      const values = (row.values as ExcelJS.CellValue[]).slice(1).map(cellText);
      if (!header) {
        if (values.every((v) => !v)) continue;
        header = values;
        qa = isQaHeader(header.filter(Boolean));
        if (!qa && sheetName) blocks.push({ type: 'heading', level: 1, text: sheetName, page: null });
        continue;
      }
      rows++;
      if (rows > LIMITS.maxRows) throw new ExtractError('too many rows', `This spreadsheet has more than ${LIMITS.maxRows.toLocaleString('en-IN')} rows. Split it into smaller files.`);
      if (qa) {
        const [q, a] = values;
        if (q && a) faqs.push({ question: q.trim(), answer: a.trim() });
        continue;
      }
      const text = rowText(header, values);
      if (text) blocks.push({ type: 'row', text, page: null });
      if (blocks.length >= ROWS_PER_PAGE) {
        const p: ExtractedPage = { index, page: null, total: null, blocks, progress: { done: rows, total: rows, unit: 'row' } };
        blocks = [];
        index++;
        if (p.index >= opts.startIndex) yield p;
      }
    }
  }
  if (faqs.length) opts.onMeta?.({ faqs });
  if (blocks.length && index >= opts.startIndex) {
    yield { index, page: null, total: null, blocks, progress: { done: rows, total: rows, unit: 'row' } };
  }
}
