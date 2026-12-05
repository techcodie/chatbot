import type { AnswerCard, AskResponse, SourceRef, TableData } from '@sutra/shared';
import { wordsOf } from './relevance';

/**
 * The place in the document, from a heading path: "Costume Atelier: Shop Guide › Contact" under the title "Shop
 * Guide" is just "Contact". The path's earlier parts and any part naming the document again only repeat the title
 * beside it, and they push the place itself out of a narrow chip.
 */
export function placeIn(title: string, heading: string | null | undefined): string {
  const same = (t: string) => t.toLowerCase() === title.trim().toLowerCase();
  const parts = (heading ?? '')
    .split(/\s*[›»]\s*/)
    .map((t) => t.trim())
    .filter((t) => t && !same(t) && !same(t.replace(/^[^:]*:\s*/, '')));
  return parts[parts.length - 1] ?? '';
}

/** "Price List · Silk · p. 3" */
export function sourceLabel(s: SourceRef): { title: string; rest: string } {
  const bits: string[] = [];
  const place = placeIn(s.title, s.heading);
  if (place) bits.push(place);
  if (s.page) bits.push(s.kind === 'url' ? `page ${s.page}` : `p. ${s.page}`);
  return { title: s.kind === 'faq' ? 'Frequently asked' : s.title, rest: bits.join(' · ') };
}

/**
 * Why the full document behind an answer did not open, in words about the document rather than "the assistant". The
 * passage itself is still shown from the answer card, so this is one quiet line under it; `retry` says whether trying
 * again could help (not for an expired link or a removed document).
 */
export function sourceTrouble(err: unknown): { text: string; retry: boolean } {
  const e = err as { status?: number; code?: string } | null;
  if (e?.code === 'expired' || e?.status === 410) return { text: 'The link to the full document has expired. Ask the question again to open it.', retry: false };
  if (e?.code === 'gone') return { text: 'The full document is no longer available.', retry: false };
  return { text: 'The full document could not be opened right now.', retry: true };
}

export function sourceLine(s: SourceRef): string {
  const { title, rest } = sourceLabel(s);
  return rest ? `${title}, ${rest}` : title;
}

const MONEY_COL = /₹|\b(price|cost|rent|rental|fee|fees|deposit|charges?|rate|amount|mrp|inr|rs)\b/i;

/** "Price (₹)" + "4500" → "₹4,500". Returns null when the value is not money. */
export function money(col: string, val: string): string | null {
  const v = val.trim();
  if (/^(₹|rs\.?|inr)\s?\d/i.test(v)) return v;
  const n = v.replace(/[,\s]/g, '');
  if (MONEY_COL.test(col) && /^\d+(\.\d{1,2})?$/.test(n)) return `₹${Number(n).toLocaleString('en-IN')}`;
  return null;
}

/** Column name without its unit, when the value carries the unit instead. */
export function plainCol(col: string): string {
  return col.replace(/\s*\((₹|rs\.?|inr)\)\s*/i, ' ').replace(/\s+/g, ' ').trim();
}

export interface Row {
  title: string | null;
  pairs: { k: string; v: string; money: boolean }[];
}

/** A one-row table as a titled list of label/value pairs. */
export function rowView(t: TableData): Row | null {
  if (t.rows.length !== 1) return null;
  const row = t.rows[0] ?? [];
  const first = (t.columns[0] ?? '').toLowerCase();
  const titled = /^(item|name|product|service|title|costume|fabric|style|piece|outfit)$/.test(first) && !!row[0];
  const pairs: Row['pairs'] = [];
  t.columns.forEach((c, i) => {
    if (titled && i === 0) return;
    const v = (row[i] ?? '').trim();
    if (!v) return;
    const m = money(c, v);
    pairs.push({ k: m ? plainCol(c) : c, v: m ?? v, money: !!m });
  });
  return { title: titled ? (row[0] ?? null) : null, pairs };
}

/** What a card says when read aloud, and where each step starts inside it. */
export function speechOf(card: AnswerCard): { text: string; starts: number[] } {
  if (card.kind === 'steps' && card.steps?.length) {
    const starts: number[] = [];
    let text = '';
    card.steps.forEach((s, i) => {
      starts.push(text.length);
      text += `${s.replace(/[.\s]+$/, '')}${i < card.steps!.length - 1 ? '. ' : '.'}`;
    });
    return { text, starts };
  }
  if (card.kind === 'table' && card.table) {
    const r = rowView(card.table);
    if (r) return { text: [r.title, ...r.pairs.map((p) => `${p.k}: ${p.v.replace('₹', 'rupees ')}`)].filter(Boolean).join('. '), starts: [] };
  }
  if (card.kind === 'definition' && card.definition) {
    const { term, meaning } = card.definition;
    return { text: `${term}: ${meaning.charAt(0).toUpperCase()}${meaning.slice(1)}`, starts: [] };
  }
  return { text: card.text, starts: [] };
}

export function copyOf(card: AnswerCard): string {
  let body = card.text;
  if (card.kind === 'steps' && card.steps?.length) body = card.steps.map((s, i) => `${i + 1}. ${s}`).join('\n');
  else if (card.kind === 'table' && card.table) {
    const r = rowView(card.table);
    if (r) body = [r.title, ...r.pairs.map((p) => `${p.k}: ${p.v}`)].filter(Boolean).join('\n');
  } else if (card.kind === 'definition' && card.definition) body = `${card.definition.term}: ${card.definition.meaning}`;
  else if (card.kind === 'contact' && card.contact) {
    const { phones, emails, addresses } = card.contact;
    const lines = [...phones.map((x) => `Phone: ${x}`), ...emails.map((x) => `Email: ${x}`), ...addresses.map((x) => `Address: ${x}`)];
    if (lines.length) body = lines.join('\n');
  }
  return `${body}\n\nSource: ${sourceLine(card.source)}`;
}

/** The answer's words in one line, for transcripts and announcements. */
export function answerText(res: AskResponse): string {
  const c = res.cards[0];
  if (!c || res.confidence === 'none') return res.message;
  const body = copyOf(c).split('\n\nSource:')[0] ?? c.text;
  return res.message && res.confidence === 'partial' ? `${res.message}\n${body}` : body;
}

const FOLLOW_START = /^(what about|how about|and|also|what of|same for|and for|then|or|but)\b/i;
const PRONOUN = /\b(it|its|they|them|their|this|that|these|those|one|ones)\b/i;

/**
 * Whether a question leans on the previous one ("What about silk?", "Is it washable?", "Cotton?").
 * Stricter than the engine's own rule on purpose: "What is zari?" stands alone, so the widget only
 * sends `previous` (and shows the "Following up on" chip) when the question clearly needs it.
 */
export function looksLikeFollowUp(q: string): boolean {
  const t = q.trim();
  if (t.length < 2) return false;
  if (FOLLOW_START.test(t)) return true;
  const content = wordsOf(t).length;
  if (PRONOUN.test(t) && content <= 3) return true;
  return t.split(/\s+/).length <= 2 && content <= 2;
}

/** True when two questions differ only by plurals, case or punctuation ("helmets" / "helmet"). */
export function sameWords(a: string, b: string): boolean {
  const norm = (x: string) =>
    x
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => (w.length > 3 ? w.replace(/(es|s)$/, '') : w))
      .join(' ');
  return norm(a) === norm(b);
}

export interface Segment {
  t: string;
  hl: boolean;
  spk: boolean;
  w: number;
  /** The first and last runs of the pinpointed answer: only they round the marker's ends, so it reads as one stroke. */
  edge: 'start' | 'end' | 'both' | null;
}

/**
 * Splits `text` into runs: plain text, words inside the pinpointed answer (marker sweep, numbered
 * for the stagger), and the word being read aloud.
 */
export function segments(text: string, hl: [number, number] | null, spoken: [number, number] | null): Segment[] {
  const out: Segment[] = [];
  let w = 0;
  const re = /\S+|\s+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const s = m.index;
    const e = s + m[0].length;
    const space = /^\s/.test(m[0]);
    const inHl = !!hl && (space ? s >= hl[0] && e <= hl[1] : s < hl[1] && e > hl[0]);
    const isSpk = !space && !!spoken && s < spoken[1] && e > spoken[0];
    const last = out[out.length - 1];
    if (space && inHl && last?.hl && !last.spk) {
      last.t += m[0];
      continue;
    }
    if (!inHl && !isSpk) {
      if (last && !last.hl && !last.spk) last.t += m[0];
      else out.push({ t: m[0], hl: false, spk: false, w: 0, edge: null });
      continue;
    }
    out.push({ t: m[0], hl: inHl, spk: isSpk, w: inHl ? w++ : 0, edge: null });
  }
  const marked = out.filter((s) => s.hl);
  const first = marked[0];
  const end = marked[marked.length - 1];
  if (first) first.edge = 'start';
  if (end) end.edge = end === first ? 'both' : 'end';
  return out;
}

/** What the waiting row says as the search goes on: the question read, the documents searched, the best passage checked. */
export function waitLabel(ms: number, scope: string): string {
  if (ms < 900) return 'Reading your question…';
  if (ms < 2400) return `Searching ${scope}…`;
  return 'Checking the best passage…';
}

/** A suggestion split into the words the visitor typed and the rest, so the rest can stand out. */
export function matchParts(suggestion: string, typed: string): { t: string; typed: boolean }[] {
  const words = typed.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
  const out: { t: string; typed: boolean }[] = [];
  for (const t of suggestion.split(/([^\p{L}\p{N}]+)/u)) {
    if (!t) continue;
    const hit = words.some((w) => t.toLowerCase().startsWith(w));
    const last = out[out.length - 1];
    const sep = !/[\p{L}\p{N}]/u.test(t);
    if (last && (sep || last.typed === hit)) last.t += t;
    else out.push({ t, typed: hit });
  }
  return out;
}

export function safeHttpUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const url = new URL(u, location.href);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function reducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function timeAgo(at: number): string {
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}
