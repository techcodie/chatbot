import { open } from 'node:fs/promises';
import yauzl from 'yauzl';
import type { DocKind } from '@sutra/shared';
import { ExtractError } from './types';

export interface Detected {
  kind: DocKind;
  mime: string;
}

const MIME: Record<DocKind, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  html: 'text/html; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  url: 'application/x-ndjson',
};

export function mimeFor(kind: DocKind): string {
  return MIME[kind];
}

/** Lists the entries of a zip from its central directory, without decompressing anything. */
export function zipEntries(path: string): Promise<{ name: string; uncompressed: number }[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('zip open failed'));
      const out: { name: string; uncompressed: number }[] = [];
      zip.on('entry', (e: yauzl.Entry) => {
        out.push({ name: e.fileName, uncompressed: e.uncompressedSize });
        if (out.length > 20000) {
          zip.close();
          reject(new ExtractError('too many zip entries', 'This file has an unusual structure and cannot be read safely.'));
          return;
        }
        zip.readEntry();
      });
      zip.on('end', () => resolve(out));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

/** Decides the type from the first bytes (magic numbers), never from the extension alone. */
export async function detectKind(path: string, filename: string): Promise<Detected> {
  const fh = await open(path, 'r');
  const head = Buffer.alloc(65536);
  let n = 0;
  try {
    const r = await fh.read(head, 0, head.length, 0);
    n = r.bytesRead;
  } finally {
    await fh.close();
  }
  const buf = head.subarray(0, n);
  if (n === 0) throw new ExtractError('empty file', 'This file is empty.');

  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return { kind: 'pdf', mime: MIME.pdf };

  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    const entries = await zipEntries(path);
    if (entries.some((e) => e.name === 'word/document.xml')) return { kind: 'docx', mime: MIME.docx };
    if (entries.some((e) => e.name === 'xl/workbook.xml')) return { kind: 'xlsx', mime: MIME.xlsx };
    throw new ExtractError('unsupported zip', 'This looks like a zip archive. Upload a PDF, Word, Excel, CSV, text or Markdown file.');
  }

  // Binary formats we do not read (images, legacy Office, archives, executables).
  const sig = buf.subarray(0, 8).toString('hex');
  if (/^(89504e47|ffd8ff|47494638|d0cf11e0|1f8b|425a68|377abcaf|7f454c46|cafebabe|4d5a)/.test(sig)) {
    throw new ExtractError('binary format', 'This file type is not supported. Upload a PDF, Word, Excel, CSV, text or Markdown file.');
  }
  // Text: no NUL bytes in the first 64 KB.
  if (buf.includes(0)) {
    throw new ExtractError('binary data', 'This file does not look like a document Sutra can read.');
  }
  const text = buf.toString('utf8').replace(/^﻿/, '');
  const lower = filename.toLowerCase();
  const start = text.trimStart().slice(0, 200).toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm') || start.startsWith('<!doctype html') || start.startsWith('<html')) {
    return { kind: 'html', mime: MIME.html };
  }
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) return { kind: 'csv', mime: MIME.csv };
  if (lower.endsWith('.md') || lower.endsWith('.markdown') || /^#{1,6} \S/m.test(text.slice(0, 4000))) {
    return { kind: 'md', mime: MIME.md };
  }
  return { kind: 'txt', mime: MIME.txt };
}
