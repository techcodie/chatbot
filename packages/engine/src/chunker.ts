import { countWords, sentenceSpans } from './text';

export type BlockType = 'heading' | 'para' | 'row';

export interface Block {
  type: BlockType;
  text: string;
  /** Heading level 1..6 (headings only). */
  level?: number;
  /** Real page number (1-based) when the format has pages. */
  page: number | null;
}

export interface ChunkOut {
  ord: number;
  text: string;
  heading: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  /** Offsets into the document text: all chunks of a file joined with "\n\n". */
  charStart: number;
  charEnd: number;
  /** Offsets inside `text` where each following page begins (PDF chunks that cross a page). */
  pageOffsets: number[] | null;
  kind: 'text' | 'row';
  wordCount: number;
}

interface Part {
  text: string;
  page: number | null;
  words: number;
}

export interface ChunkerState {
  headings: { level: number; text: string }[];
  parts: Part[];
  headingAtStart: string | null;
  nextOrd: number;
  charPos: number;
}

export interface ChunkerOptions {
  min: number;
  target: number;
  max: number;
}

export const DEFAULT_CHUNKING: ChunkerOptions = { min: 150, target: 260, max: 350 };

/** Title-cases an ALL-CAPS heading for display ("IN THE FOURTEENTH CENTURY" -> "In the Fourteenth Century"). */
export function displayHeading(text: string): string {
  const t = text.replace(/\s+/g, ' ').replace(/[.:]+$/, '').trim();
  const letters = t.replace(/[^\p{L}]/gu, '');
  if (letters.length >= 3 && letters === letters.toUpperCase()) {
    const small = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);
    return t
      .toLowerCase()
      .split(' ')
      .map((w, i, all) => {
        const roman = /^([ivxlcdm]{1,6})([.,:;)]*)$/.exec(w);
        if (roman) return roman[1]!.toUpperCase() + roman[2];
        // A small word stays small, except first or right after a full stop or colon.
        if (i > 0 && small.has(w) && !/[.:;]$/.test(all[i - 1]!)) return w;
        return w.charAt(0).toUpperCase() + w.slice(1);
      })
      .join(' ');
  }
  return t;
}

/**
 * Builds chunks of `min`..`max` words from a stream of blocks. Chunks tile the text: joining all
 * chunk texts with "\n\n" gives back the document text, so the text is never stored twice.
 */
export class Chunker {
  private s: ChunkerState;

  constructor(
    private readonly opts: ChunkerOptions = DEFAULT_CHUNKING,
    state?: ChunkerState,
  ) {
    this.s = state
      ? structuredClone(state)
      : { headings: [], parts: [], headingAtStart: null, nextOrd: 0, charPos: 0 };
  }

  state(): ChunkerState {
    return structuredClone(this.s);
  }

  private path(): string | null {
    if (!this.s.headings.length) return null;
    return this.s.headings.map((h) => displayHeading(h.text)).join(' › ');
  }

  private bufferWords(): number {
    let n = 0;
    for (const p of this.s.parts) n += p.words;
    return n;
  }

  private flush(kind: 'text' | 'row' = 'text'): ChunkOut | null {
    const parts = this.s.parts;
    if (!parts.length) return null;
    let text = '';
    const pageOffsets: number[] = [];
    let lastPage: number | null = parts[0]!.page;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!;
      if (i > 0) text += '\n\n';
      if (i > 0 && p.page !== null && lastPage !== null && p.page !== lastPage) {
        pageOffsets.push(text.length);
      }
      if (p.page !== null) lastPage = p.page;
      text += p.text;
    }
    const pages = parts.map((p) => p.page).filter((p): p is number => p !== null);
    const out: ChunkOut = {
      ord: this.s.nextOrd++,
      text,
      heading: this.s.headingAtStart,
      pageStart: pages.length ? pages[0]! : null,
      pageEnd: pages.length ? pages[pages.length - 1]! : null,
      charStart: this.s.charPos,
      charEnd: this.s.charPos + text.length,
      pageOffsets: pageOffsets.length ? pageOffsets : null,
      kind,
      wordCount: parts.reduce((n, p) => n + p.words, 0),
    };
    this.s.charPos = out.charEnd + 2;
    this.s.parts = [];
    this.s.headingAtStart = this.path();
    return out;
  }

  private add(text: string, page: number | null): void {
    if (!this.s.parts.length) this.s.headingAtStart = this.path();
    this.s.parts.push({ text, page, words: countWords(text) });
  }

  push(block: Block): ChunkOut[] {
    const out: ChunkOut[] = [];
    const text = block.text.trim();
    if (!text) return out;
    const { min, target, max } = this.opts;

    if (block.type === 'row') {
      const f = this.flush();
      if (f) out.push(f);
      this.add(text, block.page);
      const r = this.flush('row');
      if (r) out.push(r);
      return out;
    }

    if (block.type === 'heading') {
      if (this.bufferWords() >= min) {
        const f = this.flush();
        if (f) out.push(f);
      }
      const level = Math.max(1, Math.min(6, block.level ?? 2));
      while (this.s.headings.length && this.s.headings[this.s.headings.length - 1]!.level >= level) this.s.headings.pop();
      this.s.headings.push({ level, text: text.replace(/\s+/g, ' ') });
      // A short tail of the previous section should not give the chunk its heading.
      const wordsBefore = this.bufferWords();
      this.add(text, block.page);
      if (wordsBefore < 40) this.s.headingAtStart = this.path();
      return out;
    }

    // Paragraph. Very long paragraphs are cut at sentence boundaries.
    const words = countWords(text);
    if (words > max) {
      // Every piece is at most `target` words, so this never recurses more than once.
      for (const piece of splitBySentences(text, target)) {
        const ws = piece.split(/\s+/);
        for (let i = 0; i < ws.length; i += target) {
          out.push(...this.push({ type: 'para', text: ws.slice(i, i + target).join(' '), page: block.page }));
        }
      }
      return out;
    }
    const have = this.bufferWords();
    if (have + words > max) {
      if (have >= min) {
        const f = this.flush();
        if (f) out.push(f);
      } else {
        // Fill this chunk up to the target with leading sentences, carry the rest over.
        const [head, tail] = splitAtWords(text, target - have, max - have);
        if (head) this.add(head, block.page);
        const f = this.flush();
        if (f) out.push(f);
        if (tail) this.add(tail, block.page);
        return out;
      }
    }
    this.add(text, block.page);
    if (this.bufferWords() >= target) {
      const f = this.flush();
      if (f) out.push(f);
    }
    return out;
  }

  finish(): ChunkOut[] {
    const f = this.flush();
    return f ? [f] : [];
  }
}

/** Splits text into pieces of about `target` words at sentence boundaries. */
export function splitBySentences(text: string, target: number): string[] {
  const spans = sentenceSpans(text);
  const pieces: string[] = [];
  let cur = '';
  let curWords = 0;
  for (const [a, b] of spans) {
    const s = text.slice(a, b).trim();
    const w = countWords(s);
    if (curWords && curWords + w > target) {
      pieces.push(cur);
      cur = '';
      curWords = 0;
    }
    if (w > target) {
      // A single enormous "sentence" (lists, tables, run-on text): cut on words.
      if (cur) {
        pieces.push(cur);
        cur = '';
        curWords = 0;
      }
      const ws = s.split(/\s+/);
      for (let i = 0; i < ws.length; i += target) pieces.push(ws.slice(i, i + target).join(' '));
      continue;
    }
    cur = cur ? `${cur} ${s}` : s;
    curWords += w;
  }
  if (cur) pieces.push(cur);
  return pieces;
}

/**
 * Splits text after roughly `n` words, at a sentence boundary when one is near. A first sentence
 * longer than `hard` words is cut on words (after a comma when one is near), so a chunk never
 * grows past the maximum.
 */
function splitAtWords(text: string, n: number, hard = Infinity): [string, string] {
  if (n <= 0) return ['', text];
  const spans = sentenceSpans(text);
  let acc = 0;
  let cut = -1;
  for (const [a, b] of spans) {
    const w = countWords(text.slice(a, b));
    if (acc + w > n && acc > 0) break;
    if (acc === 0 && w > hard) {
      const re = /\S+/g;
      re.lastIndex = a;
      let m: RegExpExecArray | null;
      let count = 0;
      let end = a;
      let comma = -1;
      while ((m = re.exec(text)) && m.index < b) {
        count++;
        end = m.index + m[0].length;
        if (count >= Math.min(n, hard) * 0.6 && /[,;:]$/.test(m[0])) comma = end;
        if (count >= Math.min(n, hard)) break;
      }
      cut = comma > 0 ? comma : end;
      break;
    }
    acc += w;
    cut = b;
    if (acc >= n) break;
  }
  if (cut <= 0 || cut >= text.length) return [text, ''];
  return [text.slice(0, cut).trim(), text.slice(cut).trim()];
}
