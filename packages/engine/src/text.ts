import { createHash } from 'node:crypto';

export const STOPWORDS = new Set(
  (
    'a about above after again against all am an and any are as at be because been before being below between both but by ' +
    'can could did do does doing down during each few for from further had has have having he her here hers herself him ' +
    'himself his how i if in into is it its itself just me more most my myself no nor not now of off on once only or other ' +
    'our ours ourselves out over own same she should so some such than that the their theirs them themselves then there ' +
    'these they this those through to too under until up very was we were what when where which while who whom why will ' +
    'with would you your yours yourself yourselves tell please know want need get got also may might shall must us let ' +
    'like give show find anything something way ways thing things'
  ).split(/\s+/),
);

/** Lower-case, Unicode-normalised, punctuation-light form of a question. */
export function normalizeQuestion(q: string): string {
  return q
    .normalize('NFKC')
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, ' ')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Plain rewording of a few everyday phrasings that the re-ranker and keyword search read badly, applied to the
 * normalised question before searching ("get candle wax out of a costume" → "remove candle wax from a costume").
 * The visitor's own wording is kept for display, "Did you mean" and the answer cache.
 */
const REPHRASE: [RegExp, string][] = [
  [/\b(?:get|take|clean)\s+rid\s+of\b/g, 'remove'],
  [/\b(?:get|take)\s+(.{1,40}?)\s+(?:out\s+of|off\s+of|off)\s+(?=\S)/g, 'remove $1 from '],
  [/\b(?:get|take)\s+(.{1,40}?)\s+out\s*$/g, 'remove $1'],
];
export function rephrase(normalized: string): string {
  let out = normalized;
  for (const [re, to] of REPHRASE) out = out.replace(re, to);
  return out.replace(/\s+/g, ' ').trim();
}

/** Word tokens (letters/digits, apostrophes stripped at the edges). */
export function words(text: string): string[] {
  const out: string[] = [];
  const re = /[\p{L}\p{N}]+(?:['-][\p{L}\p{N}]+)*/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[0].toLowerCase());
  return out;
}

export function contentWords(text: string): string[] {
  return words(text).filter((w) => !STOPWORDS.has(w) && w.length > 1);
}

export function countWords(text: string): number {
  let n = 0;
  const re = /\S+/g;
  while (re.exec(text)) n++;
  return n;
}

/** Collapses whitespace for hashing and comparison. */
export function canonical(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

export function sha256(text: string | Buffer): Buffer {
  return createHash('sha256').update(text).digest();
}

/** Hash used for "never re-embed the same text" and for change detection on re-upload. */
export function textHash(text: string): Buffer {
  return sha256(canonical(text));
}

const ABBREV = /\b(?:mr|mrs|ms|dr|st|no|fig|figs|vol|ch|e\.g|i\.e|etc|viz|cf|approx|ca|inc|ltd|co|jr|sr|vs|pp|p)\.$/i;

/** Sentence spans [start, end) within `text`. Handles common abbreviations and initials. */
export function sentenceSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  let start = 0;
  const re = /[.!?]+["')\]]*\s+|\n{2,}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const end = m.index + m[0].length;
    const candidate = text.slice(start, m.index + m[0].trimEnd().length);
    const before = text.slice(Math.max(0, m.index - 6), m.index + 1);
    // Skip abbreviation and single-letter initial boundaries ("Mrs.", "J. S.").
    if (m[0].startsWith('.') && (ABBREV.test(before) || /(?:^|\s)[A-Z]\.$/.test(before))) continue;
    // Do not split when the next character is lower-case (likely not a sentence start).
    const next = text.charAt(end);
    if (m[0].indexOf('\n') === -1 && next && /[a-z]/.test(next)) continue;
    if (candidate.trim().length > 0) spans.push([start, m.index + m[0].trimEnd().length]);
    start = end;
  }
  if (start < text.length && text.slice(start).trim()) spans.push([start, text.length]);
  return spans;
}

export function splitSentences(text: string): string[] {
  return sentenceSpans(text).map(([a, b]) => text.slice(a, b).trim());
}

/** Term frequencies for the spelling vocabulary: words of 2+ letters, no digits-only tokens. */
export function termFrequencies(text: string, into: Map<string, number> = new Map()): Map<string, number> {
  const re = /\p{L}[\p{L}'-]*\p{L}/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const t = m[0].toLowerCase().replace(/'s$/, '');
    if (t.length < 2 || t.length > 40) continue;
    into.set(t, (into.get(t) ?? 0) + 1);
  }
  return into;
}

/** Cuts text to at most `max` characters at a word boundary, adding an ellipsis. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd() + '…';
}

/** Strips Gutenberg-style emphasis markers and stray markup from display text. */
export function cleanDisplay(text: string): string {
  return text
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s.,;:!?)]|$)/g, '$1$2')
    .replace(/\[Illustration[^\]]*\]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}
