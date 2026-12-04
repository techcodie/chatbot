import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { Block } from '../chunker';
import { countWords } from '../text';
import type { ExtractedPage, ExtractOptions } from './types';

const PARAS_PER_PAGE = 40;
const LIST_RE = /^\s*([-*+\u2022]|\d+[.)]|[a-z][.)]|step\s+\d+[:.)]?)\s+/i;

interface Para {
  text: string;
  lines: number;
}

function isAllCaps(s: string): boolean {
  const letters = s.replace(/[^\p{L}]/gu, '');
  if (letters.length < 3) return false;
  const upper = letters.replace(/[^\p{Lu}]/gu, '').length;
  return upper / letters.length >= 0.85;
}

const CHAPTER_RE = /^(chapter|part|book|section|lesson|appendix)\s+([0-9]+|[ivxlcdm]+)\b\.?/i;

/** Classifies a plain-text paragraph as a heading (with level) or body text. */
export function classifyPlain(p: Para, next: Para | null): { heading: boolean; level: number } {
  const t = p.text.trim();
  if (p.lines > 2 || t.length > 90) return { heading: false, level: 0 };
  const wc = countWords(t);
  if (wc > 12) return { heading: false, level: 0 };
  if (/^\[/.test(t) || /[,;]$/.test(t)) return { heading: false, level: 0 };
  if (CHAPTER_RE.test(t)) return { heading: true, level: 1 };
  if (isAllCaps(t) && !/^[\d\s.,-]+$/.test(t)) return { heading: true, level: 2 };
  // Short sentence-case title ("Mending.", "Net and damask stitches.") followed by real prose.
  if (
    wc <= 6 &&
    /^\p{Lu}/u.test(t) &&
    !/\d/.test(t) &&
    /[.\p{L}]$/u.test(t) &&
    next !== null &&
    countWords(next.text) >= 30
  ) {
    return { heading: true, level: 3 };
  }
  return { heading: false, level: 0 };
}

async function* paragraphs(path: string, markdown: boolean, onBytes: (n: number) => void): AsyncGenerator<{ para: Para; mdLevel: number }> {
  const stream = createReadStream(path, { encoding: 'utf8', highWaterMark: 64 * 1024 });
  let bytes = 0;
  stream.on('data', (c: string | Buffer) => {
    bytes += typeof c === 'string' ? Buffer.byteLength(c) : c.length;
    onBytes(bytes);
  });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let buf: string[] = [];
  let inFence = false;
  let illustrationDepth = 0;
  const emit = function* (): Generator<{ para: Para; mdLevel: number }> {
    if (!buf.length) return;
    const raw = buf.join('\n');
    buf = [];
    // Drop "[Illustration: ...]" blocks, which may span paragraphs.
    if (illustrationDepth > 0 || /^\s*\[Illustration/.test(raw)) {
      for (const ch of raw) {
        if (ch === '[') illustrationDepth++;
        else if (ch === ']') illustrationDepth = Math.max(0, illustrationDepth - 1);
      }
      return;
    }
    const lines = raw.split('\n');
    const listy = lines.filter((l) => LIST_RE.test(l)).length;
    // Lists keep one item per line so steps stay recognisable; prose lines are re-flowed.
    const text =
      lines.length >= 2 && listy / lines.length >= 0.6
        ? lines.map((l) => l.trim().replace(/\s+/g, ' ')).filter(Boolean).join('\n')
        : lines.map((l) => l.trim()).join(' ').replace(/\s+/g, ' ').trim();
    if (!text || /^[*\s.]+$/.test(text)) return;
    yield { para: { text, lines: lines.length }, mdLevel: 0 };
  };
  for await (const line0 of rl) {
    const line = line0.replace(/﻿/g, '');
    if (markdown) {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (!inFence) {
        const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
        if (h) {
          yield* emit();
          yield { para: { text: h[2]!.trim(), lines: 1 }, mdLevel: h[1]!.length };
          continue;
        }
        if (/^\s*([-*_]\s*){3,}$/.test(line)) {
          yield* emit();
          continue;
        }
        // List items and table rows keep their own lines.
        if (/^\s*([-*+]|\d+[.)])\s+/.test(line) || /^\s*\|/.test(line)) {
          if (buf.length && !/^\s*([-*+]|\d+[.)])\s+|^\s*\|/.test(buf[buf.length - 1] ?? '')) yield* emit();
          buf.push(line);
          continue;
        }
      }
    }
    if (!line.trim()) {
      yield* emit();
      continue;
    }
    buf.push(line);
  }
  yield* emit();
}

/** Plain-text and Markdown extractor. Streams line by line; never holds the whole file. */
export function makeTextExtractor(markdown: boolean) {
  return async function* extractText(path: string, opts: ExtractOptions): AsyncGenerator<ExtractedPage> {
    const size = (await stat(path)).size || 1;
    let readBytes = 0;
    let index = 0;
    let blocks: Block[] = [];
    let pending: { para: Para; mdLevel: number } | null = null;
    let firstHeading: string | null = null;

    const flushPage = (): ExtractedPage | null => {
      if (!blocks.length) return null;
      const page: ExtractedPage = {
        index,
        page: null,
        total: null,
        blocks,
        progress: { done: Math.min(99, Math.round((readBytes / size) * 100)), total: 100, unit: 'percent' },
      };
      blocks = [];
      index++;
      return page;
    };

    const toBlock = (item: { para: Para; mdLevel: number }, next: { para: Para; mdLevel: number } | null): Block => {
      if (item.mdLevel > 0) return { type: 'heading', level: item.mdLevel, text: item.para.text, page: null };
      if (markdown) {
        // Markdown lists keep line breaks so steps stay visible.
        return { type: 'para', text: item.para.text, page: null };
      }
      const c = classifyPlain(item.para, next ? next.para : null);
      return c.heading ? { type: 'heading', level: c.level, text: item.para.text, page: null } : { type: 'para', text: item.para.text, page: null };
    };

    let count = 0;
    for await (const item of paragraphs(path, markdown, (b) => (readBytes = b))) {
      opts.signal?.throwIfAborted();
      if (pending) {
        const b = toBlock(pending, item);
        if (!firstHeading && b.type === 'heading') firstHeading = b.text;
        // Pages before a restart point are parsed again (cheap) but not yielded.
        blocks.push(b);
        count++;
        if (count % PARAS_PER_PAGE === 0) {
          const p = flushPage();
          if (p && p.index >= opts.startIndex) yield p;
        }
      }
      pending = item;
    }
    if (pending) {
      blocks.push(toBlock(pending, null));
    }
    if (firstHeading) opts.onMeta?.({ title: firstHeading });
    const last = flushPage();
    if (last && last.index >= opts.startIndex) {
      last.progress = { done: 100, total: 100, unit: 'percent' };
      yield last;
    }
  };
}
