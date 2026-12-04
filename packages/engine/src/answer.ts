import { toVector, type Sql } from '@sutra/db';
import type { AskTrace, CardKind, Confidence, ContactData, DocKind, TableData, TracePassage, TraceStep } from '@sutra/shared';
import { detectCard, detectContact } from './cards';
import { resolveFollowUp } from './followup';
import { headingQuestion } from './suggest';
import type { ModelHub, SpanResult } from './models';
import { expandTerms, type SynonymMap } from './synonyms';
import { clip, cleanDisplay, contentWords, countWords, normalizeQuestion, rephrase, sentenceSpans, words } from './text';
import { locate } from './models';

/** What one bot may search: its ready files, and which files belong to each category. */
export interface BotScope {
  botId: string;
  workspaceId: string;
  fileIds: string[];
  categoryFiles: Map<string, string[]>;
  synonyms: SynonymMap;
}

export interface Stages {
  faq: boolean;
  keyword: boolean;
  vector: boolean;
  rerank: boolean;
  pinpoint: boolean;
}

export const ALL_STAGES: Stages = { faq: true, keyword: true, vector: true, rerank: true, pinpoint: true };

/** Chunk-level re-ranking depth and sentence-window ("focus") depth; chosen on the eval (see RUN-REPORT.md). */
export const DEFAULT_RERANK_TOP = Number(process.env.SUTRA_RERANK_TOP ?? 0);
export const DEFAULT_FOCUS_TOP = Number(process.env.SUTRA_FOCUS_TOP ?? 12);
/** At most this many windows are re-read by the cross-encoder per question (0 = all of them). */
export const DEFAULT_FOCUS_WINDOWS = Number(process.env.SUTRA_FOCUS_WINDOWS ?? 20);

/** Decision thresholds; calibrated on the eval set (see RUN-REPORT.md). */
export interface Thresholds {
  /** Re-ranker logit for "sure" and "partly sure". */
  rerankSure: number;
  rerankPartial: number;
  /** Fused (RRF) score thresholds when re-ranking is off. */
  fusedSure: number;
  fusedPartial: number;
  /** Keyword rank (ts_rank_cd) thresholds for the keyword-only stage. */
  keywordSure: number;
  keywordPartial: number;
  /** QA span probability below which a "sure" answer is downgraded to "partly sure". */
  spanMin: number;
  /** FAQ match. */
  faqEmbed: number;
  faqFuzzy: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  rerankSure: 3.0,
  rerankPartial: -2.0,
  fusedSure: 0.03,
  fusedPartial: 0.022,
  keywordSure: 0.08,
  keywordPartial: 0.02,
  spanMin: 0.02,
  faqEmbed: 0.9,
  faqFuzzy: 0.62,
};

export interface AskInput {
  question: string;
  categoryId?: string | null;
  previous?: { question: string; categoryId?: string | null } | null;
  stages?: Stages;
  thresholds?: Thresholds;
  /** Re-rank this many fused candidates (brief: ~30). */
  rerankTop?: number;
  /** Re-read this many leading passages window by window (0 turns it off). */
  focusTop?: number;
  /** Cross-encode at most this many of their windows, picked by the question's rarer words (0 = all). */
  focusWindows?: number;
  trace?: boolean;
}

export interface EngineCard {
  chunkId: number | null;
  faqId: string | null;
  kind: CardKind;
  text: string;
  highlight: [number, number] | null;
  score: number;
  documentId: string | null;
  title: string;
  heading: string | null;
  page: number | null;
  docKind: DocKind | 'faq';
  url: string | null;
  categoryId: string | null;
  steps?: string[];
  table?: TableData;
  definition?: { term: string; meaning: string };
  contact?: ContactData;
  /** Character range of the shown excerpt inside the chunk (for the source viewer). */
  excerptRange: [number, number] | null;
  /** Probability of the pinpointed span, when one was found. */
  spanScore: number | null;
}

export interface EngineResult {
  confidence: Confidence;
  cards: EngineCard[];
  suggestions: string[];
  normalized: string;
  corrected: string | null;
  didYouMean: string | null;
  followUpOf: string | null;
  categoryId: string | null;
  faqHit: string | null;
  topScore: number | null;
  /** Ranked chunk ids with their scores after each stage (used by the eval). */
  ranked: { keyword: Scored[]; vector: Scored[]; fused: Scored[]; reranked: Scored[]; rerankedChunks: Scored[] };
  trace: AskTrace | null;
  timings: Record<string, number>;
}

export interface Scored {
  id: number;
  score: number;
}

interface Candidate {
  id: number;
  keywordRank: number | null;
  vectorRank: number | null;
  keywordScore: number;
  fused: number;
  rerank: number | null;
}

interface ChunkDetail {
  id: number;
  file_id: string;
  text: string;
  heading: string | null;
  page_start: number | null;
  page_offsets: number[] | null;
  chunk_kind: string;
  doc_id: string;
  title: string;
  category_id: string | null;
  file_kind: DocKind;
  url: string | null;
  pages: { url: string; title: string }[] | null;
}

const RRF_K = 60;

function tsTerm(w: string): string | null {
  const t = w.toLowerCase().replace(/[^a-z0-9]/g, '');
  return t.length >= 2 ? t : null;
}

/** Builds an OR query over the question's words, each with its synonyms. */
/**
 * Drops question words that are far more common in the bot's documents than the question's rarest
 * word (an IDF-like rule using the vocabulary table). Never drops everything.
 */
export async function pruneCommonTerms(sql: Sql, fileIds: string[], terms: string[]): Promise<string[]> {
  if (terms.length < 2 || !fileIds.length) return terms;
  const rows = await sql<{ term: string; f: number }[]>`
    SELECT term, sum(freq)::int AS f FROM file_terms WHERE file_id = ANY(${fileIds}::uuid[]) AND term = ANY(${terms}::text[]) GROUP BY term`;
  const freq = new Map(rows.map((r) => [r.term, r.f]));
  const known = terms.map((t) => freq.get(t) ?? 0).filter((f) => f > 0);
  if (known.length < 2) return terms;
  const rarest = Math.min(...known);
  const kept = terms.filter((t) => {
    const f = freq.get(t) ?? 0;
    return f === 0 || f <= 150 || f <= rarest * 15;
  });
  return kept.length ? kept : terms;
}

/** One tsquery group per question word: the word or any of its synonyms. */
export function buildTsGroups(terms: string[], syn: Map<string, string[]>): string[] {
  const groups: string[] = [];
  for (const t of terms) {
    const alts = [t, ...(syn.get(t) ?? [])].map(tsTerm).filter((x): x is string => !!x);
    if (!alts.length) continue;
    groups.push(alts.length === 1 ? alts[0]! : `(${alts.join(' | ')})`);
  }
  return [...new Set(groups)];
}

export function buildTsQuery(terms: string[], syn: Map<string, string[]>): string {
  return buildTsGroups(terms, syn).join(' | ');
}

function scopeFiles(scope: BotScope, categoryId: string | null | undefined): string[] {
  if (categoryId && scope.categoryFiles.has(categoryId)) return scope.categoryFiles.get(categoryId)!;
  return scope.fileIds;
}

/** Corrects unknown words to the closest word that really occurs in the bot's documents. */
async function correctSpelling(sql: Sql, fileIds: string[], terms: string[], syn: SynonymMap): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const candidates = terms.filter((t) => /^\p{L}{4,}$/u.test(t) && !syn.has(t));
  if (!candidates.length || !fileIds.length) return out;
  const known = await sql<{ term: string }[]>`
    SELECT DISTINCT term FROM file_terms WHERE file_id = ANY(${fileIds}::uuid[]) AND term = ANY(${candidates}::text[])`;
  const knownSet = new Set(known.map((k) => k.term));
  const unknown = candidates.filter((t) => !knownSet.has(t));
  for (const w of unknown.slice(0, 4)) {
    const rows = await sql<{ term: string; s: number; f: number }[]>`
      SELECT term, similarity(term, ${w}) AS s, sum(freq)::int AS f
      FROM file_terms WHERE file_id = ANY(${fileIds}::uuid[]) AND term % ${w}
      GROUP BY term ORDER BY s DESC, f DESC LIMIT 1`;
    const best = rows[0];
    // Another form of the same word ("helmets" / "helmet") is no misspelling: search stems both alike.
    if (best && stemWord(best.term) === stemWord(w)) continue;
    if (best && best.s >= 0.4 && levenshtein(best.term, w) <= (w.length >= 8 ? 3 : 2)) out.set(w, best.term);
  }
  return out;
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  // Optimal string alignment distance: insert, delete, substitute, or swap two neighbouring letters.
  let prev2: number[] = [];
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j]!, prev2[j - 2]! + 1);
    }
    prev2 = prev;
    prev = cur;
  }
  return prev[n]!;
}

/** Picks 1-3 sentences around the answer span; returns the excerpt and the span inside it. */
const INTENT_BOOST = 4;
const PRICE_RE = /(₹|\bRs\.?\s?\d|\bINR\b|\bprice\b|\brental per day\b)/i;

/** The lines of a passage that carry phone numbers, emails or addresses, with the heading above them. */
export function contactBlock(text: string): [number, number] | null {
  const lines: [number, number][] = [];
  let pos = 0;
  for (const line of text.split('\n')) {
    const start = pos;
    pos += line.length + 1;
    if (line.trim() && detectContact(line) && line.length < 200) lines.push([start, start + line.length]);
  }
  if (!lines.length) return null;
  // The contiguous run around the first contact line.
  let [a, b] = lines[0]!;
  for (const [s, e] of lines.slice(1)) if (s - b <= 2 && e > b) b = e;
  // Include a following address line ("Address: …") even when the pattern misses it.
  const after = text.slice(b + 1).split('\n')[0] ?? '';
  if (/^\s*(address|visit us|location)\b/i.test(after)) b = b + 1 + after.length;
  return [a, b];
}

/** A coarse, rule-based reading of what kind of answer the question wants. */
export function questionIntent(q: string): 'contact' | 'price' | null {
  const s = q.toLowerCase();
  if (/\b(phone|telephone|call you|contact|e-?mail|address|reach you|whatsapp|where are you|located|location)\b/.test(s)) return 'contact';
  if (/\b(price|prices|cost|costs|how much|rate|rates|charge|charges|fee|fees)\b/.test(s)) return 'price';
  return null;
}

/**
 * An index or table of contents: mostly bare page numbers between short terms ("Candle wax, colored 12 Candy 12
 * Carbon paper 13"). Prices ("₹4,500") and measurements are not bare page numbers.
 */
export function looksLikeIndex(text: string): boolean {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length < 30) return false;
  const pages = tokens.filter((t) => /^\d{1,4}[,.;]?$/.test(t)).length;
  const sentences = (text.match(/\p{Ll}{2,}[.!?](?:\s|$)/gu) ?? []).length;
  return pages / tokens.length >= 0.12 && sentences < pages / 3;
}

/** A line that reads as a section heading inside chunk text ("Candle Wax, Colored"): short, capitalised, no full stop. */
export function isHeadingLine(line: string): boolean {
  const t = line.trim();
  return t.length >= 2 && t.length <= 80 && !/[.!?:;,]$/.test(t) && !/\d/.test(t) && t.split(/\s+/).length <= 9 && /^[A-Z]/.test(t);
}

/** The section heading in force at `offset` inside a chunk (a chunk can span several short sections). */
export function headingAt(text: string, offset: number, chunkHeading: string | null): string | null {
  let found: string | null = null;
  const re = /(^|\n\n)([^\n]{2,80})(?=\n\n)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && m.index < offset) {
    const line = m[2]!.trim();
    if (!isHeadingLine(line)) continue;
    found = line;
  }
  if (!found) return chunkHeading;
  const parts = (chunkHeading ?? '').split(' › ').filter(Boolean);
  if (parts[parts.length - 1] === found) return chunkHeading;
  return parts.length ? `${parts[0]} › ${found}` : found;
}

/** Drops heading lines at the start of an excerpt: the card shows the heading separately. */
/** A spreadsheet row as one readable line for the re-ranker: the sheet's title, then "Column: value" pairs. */
export function rowForReading(title: string, text: string): string {
  const cells = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.replace(/[.;]+$/, ''));
  return `${title}: ${cells.join('. ')}.`;
}

function stripLeadingHeadings(excerpt: string): string {
  let out = excerpt;
  for (let i = 0; i < 3; i++) {
    const m = /^([^\n]{2,80})\n+(?=\S)/.exec(out);
    if (!m || /[.!?:;,]$/.test(m[1]!.trim()) || m[1]!.trim().split(/\s+/).length > 9) break;
    out = out.slice(m[0].length);
  }
  return out;
}

/** A light English stem, so "stains", "stained" and "staining" meet "stain" when windows are picked. */
export function stemWord(word: string): string {
  let w = word;
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (/(?:ss|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1);
  return w;
}

/**
 * Picks which windows the cross-encoder reads. Every leading passage keeps its best window (so each can still be
 * re-ordered), then the remaining places go to the windows holding the most of the question's rarer words.
 * Returns indexes into `pairs`, in their original order.
 */
export function preselectWindows(pairs: { id: number; text: string }[], leaderIds: number[], questionWords: string[], cap: number): number[] {
  const all = pairs.map((_, i) => i);
  if (cap <= 0 || pairs.length <= cap) return all;
  const q = [...new Set(questionWords.map(stemWord))];
  const sets = pairs.map((p) => new Set(words(p.text).map(stemWord)));
  const df = new Map<string, number>();
  for (const t of q) df.set(t, sets.reduce((n, set) => n + (set.has(t) ? 1 : 0), 0));
  const idf = (t: string) => Math.log(1 + pairs.length / (1 + (df.get(t) ?? 0)));
  const score = sets.map((set) => q.reduce((sum, t) => sum + (set.has(t) ? idf(t) : 0), 0));
  const chosen = new Set<number>();
  for (const id of leaderIds) {
    let best = -1;
    pairs.forEach((p, i) => {
      if (p.id === id && (best < 0 || score[i]! > score[best]!)) best = i;
    });
    if (best >= 0) chosen.add(best);
    if (chosen.size >= cap) break;
  }
  const rest = all.filter((i) => !chosen.has(i) && score[i]! > 0).sort((a, b) => score[b]! - score[a]! || a - b);
  for (const i of rest) {
    if (chosen.size >= cap) break;
    chosen.add(i);
  }
  return [...chosen].sort((a, b) => a - b);
}

/**
 * Overlapping windows of whole sentences, about 45-90 words each, used to re-read a passage closely.
 * Windows of three or more sentences share their last sentence with the next window. A window never runs
 * across a section heading: the end of one section joined to the next heading ("…rubbing thoroughly. Candle
 * Wax, Colored") reads to the re-ranker like an answer about the next section.
 */
export function sentenceWindows(text: string, minWords = 45, maxWords = 90): [number, number][] {
  const all = sentenceSpans(text);
  if (!all.length) return text.trim() ? [[0, text.length]] : [];
  // Split into sections at heading lines (a heading is its own paragraph); the heading lines themselves are left out.
  const sections: [number, number][][] = [[]];
  for (const sp of all) {
    const own = text.slice(sp[0], sp[1]);
    const alone = (sp[0] === 0 || text.slice(Math.max(0, sp[0] - 2), sp[0]) === '\n\n') && (sp[1] >= text.length || text.startsWith('\n\n', sp[1]));
    if (alone && !own.includes('\n') && isHeadingLine(own)) {
      if (sections[sections.length - 1]!.length) sections.push([]);
    } else sections[sections.length - 1]!.push(sp);
  }
  const out: [number, number][] = [];
  for (const spans of sections) {
    if (!spans.length) continue;
    const wc = spans.map(([a, b]) => countWords(text.slice(a, b)));
    let i = 0;
    while (i < spans.length) {
      let j = i;
      let w = wc[i]!;
      while (j + 1 < spans.length && w < minWords && w + wc[j + 1]! <= maxWords) {
        j++;
        w += wc[j]!;
      }
      out.push([spans[i]![0], spans[j]![1]]);
      if (j + 1 >= spans.length) break;
      i = j - i >= 2 ? j : j + 1;
    }
  }
  // A chunk that is nothing but headings still gets read.
  return out.length ? out : [[0, text.length]];
}

/** The excerpt is the focused window itself; the pinpointed words inside it are highlighted. */
export function excerptFromWindow(text: string, range: [number, number], span: [number, number] | null): { excerpt: string; highlight: [number, number] | null; range: [number, number] } {
  const excerpt = stripLeadingHeadings(cleanDisplay(text.slice(range[0], range[1])));
  let highlight: [number, number] | null = null;
  if (span && span[0] >= range[0] && span[1] <= range[1]) highlight = locate(excerpt, cleanDisplay(text.slice(span[0], span[1])));
  return { excerpt, highlight, range };
}

export function excerptAround(text: string, span: [number, number] | null, query: string): { excerpt: string; highlight: [number, number] | null; range: [number, number] } {
  const spans = sentenceSpans(text);
  if (!spans.length) return { excerpt: clip(text, 400), highlight: null, range: [0, Math.min(text.length, 400)] };
  let idx = 0;
  if (span) {
    idx = Math.max(0, spans.findIndex(([a, b]) => span[0] >= a && span[0] < b));
  } else {
    // No span: the sentence sharing the most words with the question.
    const qw = new Set(contentWords(query));
    let best = -1;
    spans.forEach(([a, b], i) => {
      const sw = contentWords(text.slice(a, b));
      const score = sw.filter((w) => qw.has(w)).length / Math.sqrt(sw.length + 1);
      if (score > best) {
        best = score;
        idx = i;
      }
    });
  }
  let lo = idx;
  let hi = idx;
  const wc = (a: number, b: number) => text.slice(spans[a]![0], spans[b]![1]).split(/\s+/).length;
  // Grow to neighbours while short: at most 3 sentences, about 75 words.
  if (hi + 1 < spans.length && wc(lo, hi + 1) <= 75) hi++;
  if (lo - 1 >= 0 && wc(lo - 1, hi) <= 75 && hi - lo < 2) lo--;
  if (hi - lo < 2 && hi + 1 < spans.length && wc(lo, hi + 1) <= 60) hi++;
  const start = spans[lo]![0];
  const end = spans[hi]![1];
  const raw = text.slice(start, end);
  const excerpt = cleanDisplay(raw);
  let highlight: [number, number] | null = null;
  if (span) {
    const spanText = cleanDisplay(text.slice(span[0], span[1]));
    highlight = locate(excerpt, spanText);
  }
  return { excerpt, highlight, range: [start, end] };
}

const now = () => performance.now();

/** The whole question-to-answer pipeline. */
export async function answerQuestion(deps: { sql: Sql; models: ModelHub }, scope: BotScope, input: AskInput): Promise<EngineResult> {
  const { sql, models } = deps;
  const stages = input.stages ?? ALL_STAGES;
  const th = input.thresholds ?? DEFAULT_THRESHOLDS;
  const timings: Record<string, number> = {};
  const steps: TraceStep[] = [];
  const t0 = now();

  // 1. Clean up: follow-ups, normalisation, spelling, synonyms.
  const follow = resolveFollowUp(input.question, input.previous);
  const asked = follow ? follow.merged : input.question;
  const categoryId = input.categoryId ?? follow?.categoryId ?? null;
  const normalized = normalizeQuestion(asked);
  const files = scopeFiles(scope, categoryId);
  const terms = [...new Set(contentWords(normalized))];
  const fixes = await correctSpelling(sql, files, terms, scope.synonyms);
  // Words the rewording adds ("remove") are searched as they are, never spell-corrected; misspelled words stay replaced.
  const added = contentWords(rephrase(normalized)).filter((w) => !terms.includes(w));
  const fixedTerms = [...new Set([...terms.map((t) => fixes.get(t) ?? t), ...added])];
  const corrected = fixes.size ? words(normalized).map((w) => fixes.get(w) ?? w).join(' ') : null;
  const syn = expandTerms(fixedTerms, scope.synonyms);
  const searchText = rephrase(corrected ?? normalized);
  timings.clean = now() - t0;

  const empty = (): EngineResult => ({
    confidence: 'none',
    cards: [],
    suggestions: [],
    normalized,
    corrected,
    didYouMean: corrected,
    followUpOf: follow?.basedOn ?? null,
    categoryId,
    faqHit: null,
    topScore: null,
    ranked: { keyword: [], vector: [], fused: [], reranked: [], rerankedChunks: [] },
    trace: null,
    timings,
  });
  if (!fixedTerms.length && !files.length) return empty();

  // Query embedding (shared by the FAQ check and vector search).
  let qvec: Float32Array | null = null;
  if ((stages.vector || stages.faq) && models.ready('embed')) {
    const te = now();
    qvec = (await models.embed([searchText], 'query'))[0] ?? null;
    timings.embed = now() - te;
  }

  // 2. FAQs and pinned answers first.
  type FaqRow = { id: string; question: string; answer: string; category_id: string | null; sim: number | null; trgm: number };
  let faqRows: FaqRow[] = [];
  if (stages.faq) {
    const tf = now();
    // FAQs saved while the embedding model was down have no vector yet: those still match by wording.
    faqRows = qvec
      ? await sql<FaqRow[]>`
          SELECT id, question, answer, category_id,
                 CASE WHEN embedding IS NULL THEN NULL ELSE 1 - (embedding <=> ${toVector(qvec)}::vector) END AS sim,
                 similarity(question_norm, ${normalized}) AS trgm
          FROM faqs WHERE bot_id = ${scope.botId} AND deleted_at IS NULL
            AND (embedding IS NOT NULL OR question_norm % ${normalized})
            AND (${categoryId}::uuid IS NULL OR category_id IS NULL OR category_id = ${categoryId}::uuid)
          ORDER BY CASE WHEN embedding IS NULL THEN 1 - similarity(question_norm, ${normalized}) ELSE embedding <=> ${toVector(qvec)}::vector END
          LIMIT 6`
      : await sql<FaqRow[]>`
          SELECT id, question, answer, category_id, NULL::float8 AS sim, similarity(question_norm, ${normalized}) AS trgm
          FROM faqs WHERE bot_id = ${scope.botId} AND deleted_at IS NULL AND question_norm % ${normalized}
          ORDER BY similarity(question_norm, ${normalized}) DESC LIMIT 6`;
    timings.faq = now() - tf;
    const best = faqRows
      .map((f) => ({ f, score: f.sim !== null ? Math.max(f.sim, 0.55 * f.sim + 0.45 * f.trgm) : f.trgm }))
      .sort((a, b) => b.score - a.score)[0];
    const hit = best && ((best.f.sim !== null && best.score >= th.faqEmbed) || best.f.trgm >= th.faqFuzzy) ? best : null;
    steps.push({ name: 'faq', fired: !!hit, ms: timings.faq, detail: hit ? `Matched FAQ “${clip(hit.f.question, 60)}” (${Math.round(hit.score * 100)}%)` : best ? `Closest FAQ ${Math.round(best.score * 100)}%, below the bar` : 'No FAQs yet' });
    if (hit) {
      const suggestions = faqRows.filter((f) => f.id !== hit.f.id).slice(0, 3).map((f) => f.question);
      const res: EngineResult = {
        ...empty(),
        confidence: 'sure',
        faqHit: hit.f.id,
        topScore: hit.score,
        cards: [
          {
            chunkId: null,
            faqId: hit.f.id,
            kind: 'faq',
            text: hit.f.answer,
            highlight: null,
            score: hit.score,
            documentId: null,
            title: hit.f.question,
            heading: null,
            page: null,
            docKind: 'faq',
            url: null,
            categoryId: hit.f.category_id,
            excerptRange: null,
            spanScore: null,
            ...faqCardShape(hit.f.answer),
          },
        ],
        suggestions,
      };
      res.trace = input.trace ? buildTrace(normalized, corrected, syn, follow?.basedOn ?? null, steps, [], new Map(), null, th, hit.score) : null;
      timings.total = now() - t0;
      return res;
    }
  }

  if (!files.length) return empty();

  // 3. Retrieve with both methods.
  const kwIds: { id: number; rank: number }[] = [];
  let dropped: string[] = [];
  if (stages.keyword) {
    const tk = now();
    // Keyword ranking has no notion of rare and common words, so a word that is everywhere in these
    // documents ("costume" in a costume library) would drown the words that matter ("candle wax").
    // Off by default: on the eval it lifted keyword recall@5 (50% → 61%) but lowered final accuracy (see DECISIONS.md).
    const kept = process.env.SUTRA_PRUNE === '1' ? await pruneCommonTerms(sql, files, fixedTerms) : fixedTerms;
    dropped = fixedTerms.filter((t) => !kept.includes(t));
    const groups = buildTsGroups(kept, syn);
    const tsq = groups.join(' | ');
    if (tsq) {
      // Passages containing more of the question's distinct words come first ("silk dupatta price"
      // beats a page that says "silk" twenty times); cover density orders passages within each level.
      const rows = await sql<{ id: number; rank: number; hits: number }[]>`
        WITH g AS MATERIALIZED (SELECT to_tsquery('english', x) AS gq FROM unnest(${groups}::text[]) AS x)
        SELECT c.id, ts_rank_cd(c.tsv, q, 1) AS rank, (SELECT count(*) FROM g WHERE c.tsv @@ g.gq)::int AS hits
        FROM chunks c, to_tsquery('english', ${tsq}) q
        WHERE c.file_id = ANY(${files}::uuid[]) AND c.tsv @@ q
        ORDER BY hits DESC, rank DESC LIMIT 50`;
      kwIds.push(...rows);
    }
    timings.keyword = now() - tk;
    const note = dropped.length ? ` (looked past very common words: ${dropped.join(', ')})` : '';
    steps.push({ name: 'keyword', fired: kwIds.length > 0, ms: timings.keyword, detail: (kwIds.length ? `${kwIds.length} passages share words with the question` : 'No passage shares words with the question') + note });
  }
  const vecIds: { id: number; dist: number }[] = [];
  if (stages.vector && qvec) {
    const tv = now();
    // Passage vectors are stored in half precision (migration 003); the question's vector is cast to match.
    const rows = await sql<{ id: number; dist: number }[]>`
      SELECT c.id, c.embedding <=> ${toVector(qvec)}::halfvec AS dist
      FROM chunks c
      WHERE c.file_id = ANY(${files}::uuid[]) AND c.embedding IS NOT NULL
      ORDER BY c.embedding <=> ${toVector(qvec)}::halfvec LIMIT 50`;
    vecIds.push(...rows.sort((a, b) => a.dist - b.dist));
    timings.vector = now() - tv;
    steps.push({ name: 'vector', fired: vecIds.length > 0, ms: timings.vector, detail: vecIds.length ? `Closest meaning match ${Math.round((1 - vecIds[0]!.dist) * 100)}% similar` : 'No meaning matches' });
  } else if (stages.vector) {
    steps.push({ name: 'vector', fired: false, ms: 0, detail: 'Meaning search unavailable: running on keywords only' });
  }

  // Reciprocal Rank Fusion (k = 60).
  const cands = new Map<number, Candidate>();
  kwIds.forEach((r, i) => {
    cands.set(r.id, { id: r.id, keywordRank: i + 1, vectorRank: null, keywordScore: r.rank, fused: 1 / (RRF_K + i + 1), rerank: null });
  });
  vecIds.forEach((r, i) => {
    const c = cands.get(r.id) ?? { id: r.id, keywordRank: null, vectorRank: null, keywordScore: 0, fused: 0, rerank: null };
    c.vectorRank = i + 1;
    c.fused += 1 / (RRF_K + i + 1);
    cands.set(r.id, c);
  });
  let ranked = [...cands.values()].sort((a, b) => b.fused - a.fused);
  if (stages.keyword && stages.vector) steps.push({ name: 'fusion', fired: ranked.length > 0, ms: 0, detail: `Merged ${kwIds.length} keyword and ${vecIds.length} meaning results` });

  // 4. Re-rank the top ~30 with the cross-encoder.
  const rerankTop = input.rerankTop ?? DEFAULT_RERANK_TOP;
  const focusTop = input.focusTop ?? DEFAULT_FOCUS_TOP;
  const focusWindows = input.focusWindows ?? DEFAULT_FOCUS_WINDOWS;
  let windowsRead = 0;
  const pool = ranked.slice(0, rerankTop);
  const details = await fetchDetails(sql, scope.botId, categoryId, ranked.slice(0, Math.max(rerankTop, focusTop, 5)).map((c) => c.id));
  let reranked: Candidate[] = [];
  if (rerankTop > 0 && stages.rerank && models.ready('rerank') && pool.length) {
    const tr = now();
    const texts = pool.map((c) => {
      const d = details.get(c.id);
      return d ? (d.heading ? `${d.heading}. ${d.text}` : d.text) : '';
    });
    const scores = await models.rerank(searchText, texts, 256);
    pool.forEach((c, i) => (c.rerank = scores[i] ?? -99));
    reranked = [...pool].sort((a, b) => (b.rerank ?? -99) - (a.rerank ?? -99));
    timings.rerank = now() - tr;
    steps.push({ name: 'rerank', fired: true, ms: timings.rerank, detail: `Re-read the top ${pool.length} passages closely; kept the best 5` });
    ranked = [...reranked, ...ranked.slice(rerankTop)];
  }

  // 4b. Focus: re-read the leading passages a few sentences at a time. A short window that holds the
  // answer scores far higher than a long passage that merely contains it, so the best window both
  // re-orders the leaders and becomes the excerpt that is shown.
  const windows = new Map<number, { range: [number, number]; score: number }>();
  const chunkLevel = reranked.map((c) => ({ id: c.id, score: c.rerank ?? -99 }));
  if (focusTop > 0 && stages.rerank && models.ready('rerank') && ranked.length) {
    const tf = now();
    const leaders = (reranked.length ? reranked : ranked).slice(0, focusTop);
    const pairs: { id: number; range: [number, number]; text: string }[] = [];
    for (const c of leaders) {
      const d = details.get(c.id);
      if (!d) continue;
      // A spreadsheet row is read whole; prose is read a few sentences at a time.
      const ranges: [number, number][] = d.chunk_kind === 'row' ? [[0, d.text.length]] : sentenceWindows(d.text);
      for (const r of ranges) {
        // Each window carries the section heading in force where it starts ("Candle Wax"), not the chunk's first heading.
        if (d.chunk_kind === 'row') {
          // A row is read whole as one line ("Price List: Item: Silk dupatta. Price (₹): 4500. …"); its
          // short "Column: value" lines are not headings and must not be stripped.
          pairs.push({ id: c.id, range: r, text: rowForReading(d.title, d.text) });
          continue;
        }
        const h = process.env.SUTRA_WINDOW_HEADING === 'chunk' ? d.heading : headingAt(d.text, r[0] + 1, d.heading);
        pairs.push({ id: c.id, range: r, text: (h ? `${h}. ` : '') + stripLeadingHeadings(d.text.slice(r[0], r[1])) });
      }
    }
    // Only the most promising windows are cross-encoded: this is most of the answer time.
    const picked = preselectWindows(pairs, leaders.map((c) => c.id), [...fixedTerms, ...[...syn.values()].flat()], focusWindows);
    windowsRead = picked.length;
    if (picked.length) {
      const scores = await models.rerank(searchText, picked.map((i) => pairs[i]!.text), 160);
      picked.forEach((pi, k) => {
        const p = pairs[pi]!;
        const sc = scores[k] ?? -99;
        const cur = windows.get(p.id);
        if (!cur || sc > cur.score) windows.set(p.id, { range: p.range, score: sc });
      });
      const intent = questionIntent(searchText);
      for (const c of leaders) {
        const w = windows.get(c.id);
        if (w && w.score > (c.rerank ?? -99)) c.rerank = w.score;
        // Rules, not AI: a contact question prefers passages with contact details, a price question prefers prices.
        const d = details.get(c.id);
        if (d && c.rerank !== null && intent) {
          const text = w && d.chunk_kind !== 'row' ? d.text.slice(w.range[0], w.range[1]) : d.text;
          if (intent === 'contact') {
            const block = d.chunk_kind === 'row' ? null : contactBlock(d.text);
            if (block) {
              // The contact details themselves are the answer: show them, and say so with at least "partly sure".
              windows.set(c.id, { range: block, score: c.rerank });
              c.rerank = Math.max(c.rerank + INTENT_BOOST, th.rerankPartial + INTENT_BOOST);
            } else if (detectContact(text)) c.rerank += INTENT_BOOST;
          }
          if (intent === 'price' && PRICE_RE.test(text)) c.rerank += d.chunk_kind === 'row' ? INTENT_BOOST : INTENT_BOOST / 2;
        }
      }
      leaders.sort((a, b) => (b.rerank ?? -99) - (a.rerank ?? -99));
      const lead = new Set(leaders.map((c) => c.id));
      reranked = [...leaders, ...reranked.filter((c) => !lead.has(c.id))];
      ranked = [...reranked, ...ranked.filter((c) => !lead.has(c.id) && c.rerank === null)];
    }
    timings.focus = now() - tf;
    steps.push({ name: 'focus', fired: pairs.length > 0, ms: timings.focus, detail: `Re-read the best ${leaders.length} passages closely, a few sentences at a time (${windowsRead} of ${pairs.length} windows)` });
  }

  // Index and contents pages ("Candle wax, colored 12 Candy 12 …") match many words but answer nothing.
  const top = ranked.filter((c) => details.has(c.id) && !looksLikeIndex(details.get(c.id)!.text)).slice(0, 5);

  // 6. How sure are we?
  let topScore: number | null = null;
  let confidence: Confidence = 'none';
  const lead = top[0];
  if (lead) {
    // Judge by the stages that actually ran: with the models down, only keyword search did.
    const vectorRan = stages.vector && qvec !== null;
    if (stages.rerank && lead.rerank !== null) {
      topScore = lead.rerank;
      confidence = topScore >= th.rerankSure ? 'sure' : topScore >= th.rerankPartial ? 'partial' : 'none';
    } else if (vectorRan && stages.keyword) {
      topScore = lead.fused;
      confidence = topScore >= th.fusedSure ? 'sure' : topScore >= th.fusedPartial ? 'partial' : 'none';
    } else if (vectorRan) {
      topScore = lead.vectorRank !== null ? 1 - (vecIds[lead.vectorRank - 1]?.dist ?? 1) : 0;
      confidence = topScore >= 0.8 ? 'sure' : topScore >= 0.72 ? 'partial' : 'none';
    } else {
      topScore = lead.keywordScore;
      // Models down (vectors were wanted but could not run): keyword matches are still shown, as
      // "partly sure", above a low bar; the eval-calibrated keyword-only bar abstains almost always.
      const degraded = stages.vector && !vectorRan;
      const partialBar = degraded ? Math.min(th.keywordPartial, DEFAULT_THRESHOLDS.keywordPartial) : th.keywordPartial;
      confidence = topScore >= th.keywordSure ? 'sure' : topScore >= partialBar ? 'partial' : 'none';
    }
  }

  // 5. Pinpoint the answer span in the first card (QA highlights; it never decides). Further cards show their
  // focused window without word-level highlights: reading three contexts tripled the QA time for little.
  const shown = confidence === 'none' ? [] : top.slice(0, 1);
  const spans = new Map<number, SpanResult>();
  let bestSpan: SpanResult | null = null;
  if (stages.pinpoint && models.ready('qa') && shown.length) {
    const tp = now();
    // Read the focused window when there is one (shorter, and it is what will be shown).
    const offsets = shown.map((c) => windows.get(c.id)?.range[0] ?? 0);
    const ctx = shown.map((c) => {
      const d = details.get(c.id)!;
      const w = windows.get(c.id);
      return w ? d.text.slice(w.range[0], w.range[1]) : d.text;
    });
    const res = await models.pinpoint(searchText, ctx, 384);
    for (const r0 of res) {
      const off = offsets[r0.context] ?? 0;
      const r = { ...r0, start: r0.start + off, end: r0.end + off };
      spans.set(shown[r.context]!.id, r);
      if (r.context === 0) bestSpan = r;
    }
    timings.pinpoint = now() - tp;
    steps.push({ name: 'pinpoint', fired: res.length > 0, ms: timings.pinpoint, detail: bestSpan ? `Found the exact words (${Math.round(bestSpan.score * 100)}% sure)` : 'Could not single out exact words' });
    // A confident passage whose exact answer cannot be found is shown with more context.
    if (confidence === 'sure' && bestSpan && bestSpan.score < th.spanMin && top.length > 1) {
      confidence = 'partial';
    }
  }

  // "Partly sure" shows up to three passages, each of which must clear the same bar as the first.
  const finalShown =
    confidence === 'sure'
      ? top.slice(0, 1)
      : confidence === 'partial'
        ? top.slice(0, 3).filter((c, i) => i === 0 || c.rerank === null || c.rerank >= th.rerankPartial)
        : [];
  const cards: EngineCard[] = finalShown.map((c, i) => {
    const d = details.get(c.id)!;
    const sp = spans.get(c.id) ?? null;
    const w = windows.get(c.id);
    const { excerpt, highlight, range } =
      d.chunk_kind === 'row'
        ? { excerpt: d.text, highlight: null, range: [0, d.text.length] as [number, number] }
        : w
          ? excerptFromWindow(d.text, w.range, sp ? [sp.start, sp.end] : null)
          : excerptAround(d.text, sp ? [sp.start, sp.end] : null, searchText);
    const shape = detectCard(d.text, excerpt, d.chunk_kind, searchText);
    const page = pageForOffset(d, range[0]);
    const pageUrl = d.file_kind === 'url' && d.pages && page ? d.pages[page - 1]?.url ?? d.url : d.url;
    const score = c.rerank !== null ? 1 / (1 + Math.exp(-c.rerank / 2)) : Math.min(1, c.fused * 30);
    return {
      chunkId: c.id,
      faqId: null,
      kind: shape.kind,
      text: excerpt,
      highlight: i === 0 || sp ? highlight : null,
      score,
      documentId: d.doc_id,
      title: d.title,
      heading: d.chunk_kind === 'row' ? d.heading : headingAt(d.text, range[0] + 1, d.heading),
      page,
      docKind: d.file_kind,
      url: pageUrl,
      categoryId: d.category_id,
      excerptRange: range,
      spanScore: sp ? sp.score : null,
      ...(shape.steps ? { steps: shape.steps } : {}),
      ...(shape.table ? { table: shape.table } : {}),
      ...(shape.definition ? { definition: shape.definition } : {}),
      ...(shape.contact ? { contact: shape.contact } : {}),
    };
  });

  // 7. Three follow-up suggestions: similar FAQ titles, then the headings of other passages the re-ranker found
  // relevant (at least "partly sure"), leaving out any that would only ask the question again.
  const suggestions: string[] = [];
  for (const f of faqRows) if (suggestions.length < 3 && (f.sim ?? 0) > 0.6) suggestions.push(f.question);
  const askedStems = new Set(contentWords(searchText).map(stemWord));
  for (const c of top.slice(confidence === 'none' ? 0 : 1)) {
    const d = details.get(c.id);
    if (!d?.heading || suggestions.length >= 3) continue;
    if (c.rerank !== null && c.rerank < th.rerankPartial) continue;
    const q = headingQuestion(d.heading, d.text);
    if (!q || suggestions.some((x) => x.toLowerCase() === q.toLowerCase())) continue;
    const topicWords = contentWords(q.replace(/^(?:tell me about|how do i)\s+/i, '')).map(stemWord);
    if (!topicWords.length || topicWords.filter((w) => askedStems.has(w)).length / topicWords.length >= 0.5) continue;
    suggestions.push(q);
  }

  timings.total = now() - t0;
  const trace = input.trace ? buildTrace(normalized, corrected, syn, follow?.basedOn ?? null, steps, ranked.slice(0, 8), details, bestSpan, th, topScore) : null;
  return {
    confidence,
    cards,
    suggestions: suggestions.slice(0, 3),
    normalized,
    corrected,
    didYouMean: corrected,
    followUpOf: follow?.basedOn ?? null,
    categoryId,
    faqHit: null,
    topScore,
    ranked: {
      keyword: kwIds.map((r) => ({ id: r.id, score: r.rank })),
      vector: vecIds.map((r) => ({ id: r.id, score: 1 - r.dist })),
      fused: [...cands.values()].sort((a, b) => b.fused - a.fused).map((c) => ({ id: c.id, score: c.fused })),
      reranked: reranked.map((c) => ({ id: c.id, score: c.rerank ?? -99 })),
      rerankedChunks: chunkLevel,
    },
    trace,
    timings,
  };
}

function faqCardShape(answer: string): Partial<EngineCard> {
  const shape = detectCard(answer, answer, 'text');
  return {
    kind: shape.kind === 'answer' ? 'faq' : shape.kind,
    ...(shape.steps ? { steps: shape.steps } : {}),
    ...(shape.contact ? { contact: shape.contact } : {}),
    ...(shape.table ? { table: shape.table } : {}),
    ...(shape.definition ? { definition: shape.definition } : {}),
  };
}

function pageForOffset(d: ChunkDetail, offset: number): number | null {
  if (d.page_start === null) return null;
  let p = d.page_start;
  for (const o of d.page_offsets ?? []) if (offset >= o) p++;
  return p;
}

async function fetchDetails(sql: Sql, botId: string, categoryId: string | null, ids: number[]): Promise<Map<number, ChunkDetail>> {
  const map = new Map<number, ChunkDetail>();
  if (!ids.length) return map;
  const rows = await sql<ChunkDetail[]>`
    SELECT DISTINCT ON (c.id) c.id, c.file_id, c.text, c.heading, c.page_start, c.page_offsets, c.kind AS chunk_kind,
           d.id AS doc_id, d.title, d.category_id, f.kind AS file_kind, coalesce(d.source_url, f.source_url) AS url,
           f.meta->'pages' AS pages
    FROM chunks c
    JOIN documents d ON d.file_id = c.file_id AND d.bot_id = ${botId} AND d.deleted_at IS NULL
    JOIN files f ON f.id = c.file_id
    WHERE c.id = ANY(${ids}::bigint[])
    ORDER BY c.id, (d.category_id = ${categoryId}::uuid) DESC NULLS LAST`;
  for (const r of rows) map.set(r.id, r);
  return map;
}

function buildTrace(
  normalized: string,
  corrected: string | null,
  syn: Map<string, string[]>,
  followUpOf: string | null,
  steps: TraceStep[],
  ranked: Candidate[],
  details: Map<number, ChunkDetail>,
  span: SpanResult | null,
  th: Thresholds,
  topScore: number | null,
): AskTrace {
  const passages: TracePassage[] = ranked
    .filter((c) => details.has(c.id))
    .slice(0, 6)
    .map((c) => {
      const d = details.get(c.id)!;
      return {
        chunkId: String(c.id),
        title: d.title,
        heading: d.heading,
        page: d.page_start,
        keywordRank: c.keywordRank,
        vectorRank: c.vectorRank,
        fused: c.fused,
        rerank: c.rerank,
        preview: clip(cleanDisplay(d.text), 220),
      };
    });
  return {
    normalized,
    corrected,
    expanded: [...syn.entries()].map(([k, v]) => `${k} ~ ${v.join(', ')}`),
    followUpOf,
    steps,
    passages,
    span: span ? { text: span.text, score: span.score } : null,
    thresholds: { sure: th.rerankSure, partial: th.rerankPartial },
    topScore,
  };
}
