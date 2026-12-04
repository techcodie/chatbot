/**
 * Knowledge gaps: the questions visitors asked that found no answer, or whose answer they marked as not
 * helpful, grouped when they ask for the same thing, so the owner can answer each group once with an FAQ.
 *
 * Grouping uses the embedding model the API already has loaded for answers. While that model is not ready,
 * it falls back to pg_trgm similarity plus shared content words. Thresholds are in DECISIONS.md.
 */
import type { FastifyInstance } from 'fastify';
import { toVector, type Sql } from '@sutra/db';
import { contentWords, normalizeQuestion } from '@sutra/engine';
import type { ModelHub } from '@sutra/engine/models';
import type { AppContext } from '../context';
import { bumpBot } from '../services/files';
import { HttpError, isUuid, ownedBot, requireCsrf, requireUser } from './util';

/**
 * Two wordings are the same gap when their embeddings (bge-small, with its query instruction, as FAQs are
 * matched) reach this cosine with every wording already in the group. Calibrated on 132 labelled shop
 * questions (DECISIONS.md): precision first, because a wrong group hides a question behind someone else's FAQ.
 */
export const MEANING_THRESHOLD = 0.8;
/** The fallback's bar, on the larger of pg_trgm similarity and the share of content words in common. */
export const WORDING_THRESHOLD = 0.65;
const EMBED_KIND = 'query' as const;
/** Lower bars for "possibly the same question": wordings offered, unticked, when the owner writes a group's FAQ. */
const RELATED_MEANING = 0.7;
const RELATED_WORDING = 0.45;
const MAX_RELATED = 4;

const MAX_QUESTIONS = 3000;
const MAX_WORDINGS = 300;
const TOP = 10;

/** One distinct wording (after normalising) and every question asked in it. */
export interface Wording {
  key: string;
  /** The visitor's own words, from the latest question in this wording. */
  text: string;
  count: number;
  last: number;
  ids: number[];
  notFound: number;
  notHelpful: number;
}

export interface Gap {
  id: string;
  /** The most asked wording (on a tie, the one closest to the others). */
  label: string;
  count: number;
  /** Every distinct wording, most asked first, with its questions, so the owner can leave one out. */
  wordings: { text: string; count: number; ids: number[] }[];
  notFound: number;
  notHelpful: number;
  lastAsked: string;
  questionIds: number[];
  /** Wordings outside the group that come close to it (not counted in it), for the owner to add by hand. */
  related?: { text: string; count: number; ids: number[] }[];
}

export interface GapsOut {
  days: number;
  method: 'meaning' | 'wording';
  /** Unanswered questions in the period, and the groups they formed (only the top ones are listed). */
  questions: number;
  groups: number;
  gaps: Gap[];
}

export type Sim = (a: number, b: number) => number;

// --------------------------------------------------------------------------------------- wording

const TEXTSPEAK = new Map([
  ['u', 'you'],
  ['ur', 'your'],
  ['r', 'are'],
  ['hv', 'have'],
  ['hav', 'have'],
  ['wat', 'what'],
  ['abt', 'about'],
  ['pls', ''],
  ['plz', ''],
  ['please', ''],
  ['kindly', ''],
]);
const GREETING = new Set(['hi', 'hii', 'hiii', 'hello', 'hey', 'hlo', 'dear', 'sir', 'madam', 'maam', "ma'am", 'mam', 'ok', 'okay', 'thanks', 'thx', 'ty', 'thanku', 'thankyou']);

/** The form wordings are compared in: normalised, text-speak spelled out, greetings and "please" dropped. */
export function gapKey(text: string): string {
  const w = normalizeQuestion(text)
    .replace(/\bthank you\b/g, ' ')
    .split(' ')
    .map((x) => TEXTSPEAK.get(x) ?? x)
    .filter(Boolean);
  let a = 0;
  let b = w.length;
  while (a < b && GREETING.has(w[a]!)) a++;
  while (b > a && GREETING.has(w[b - 1]!)) b--;
  return w.slice(a, b).join(' ');
}

interface QuestionIn {
  id: number;
  text: string;
  norm: string;
  outcome: string;
  feedback: number | null;
  created_at: Date;
}

/** Folds questions into distinct wordings, most asked first, then most recent. Greetings on their own are skipped. */
export function collectWordings(rows: QuestionIn[]): Wording[] {
  const by = new Map<string, Wording>();
  for (const r of rows) {
    const key = gapKey(r.norm || r.text);
    if (!key) continue;
    const t = r.created_at.getTime();
    let w = by.get(key);
    if (!w) {
      w = { key, text: r.text.replace(/\s+/g, ' ').trim().slice(0, 300), count: 0, last: t, ids: [], notFound: 0, notHelpful: 0 };
      by.set(key, w);
    }
    w.count++;
    w.ids.push(Number(r.id));
    if (r.outcome === 'none') w.notFound++;
    else if (r.feedback === -1) w.notHelpful++;
    if (t > w.last) {
      w.last = t;
      w.text = r.text.replace(/\s+/g, ' ').trim().slice(0, 300);
    }
  }
  return [...by.values()].sort((a, b) => b.count - a.count || b.last - a.last);
}

// --------------------------------------------------------------------------------------- similarity

/** Embeddings of wordings, kept per model so the page does not re-embed the same week of questions on every visit. */
const vectorCache = new WeakMap<ModelHub, Map<string, Float32Array>>();
const CACHE_MAX = 2000;

async function embedKeys(models: ModelHub, keys: string[]): Promise<Float32Array[]> {
  let cache = vectorCache.get(models);
  if (!cache) vectorCache.set(models, (cache = new Map()));
  const got = new Map<string, Float32Array>();
  const missing: string[] = [];
  for (const k of keys) {
    const v = cache.get(k);
    if (v) {
      cache.delete(k);
      cache.set(k, v);
      got.set(k, v);
    } else missing.push(k);
  }
  // Small batches, so visitors' questions are not held up behind a long one.
  for (let s = 0; s < missing.length; s += 32) {
    const batch = missing.slice(s, s + 32);
    const vecs = await models.embed(batch, EMBED_KIND);
    batch.forEach((k, j) => {
      const v = vecs[j];
      if (!v) return;
      got.set(k, v);
      cache.set(k, v);
      if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
    });
  }
  return keys.map((k) => got.get(k) ?? new Float32Array());
}

/** Cosine similarity of normalised embeddings, as a lookup. */
export function cosineSim(vectors: Float32Array[]): Sim {
  const n = vectors.length;
  const m = new Float32Array(n * n);
  for (let i = 0; i < n; i++) {
    m[i * n + i] = 1;
    const a = vectors[i]!;
    for (let j = i + 1; j < n; j++) {
      const b = vectors[j]!;
      let d = 0;
      for (let k = 0; k < a.length && k < b.length; k++) d += a[k]! * b[k]!;
      m[i * n + j] = d;
      m[j * n + i] = d;
    }
  }
  return (a, b) => m[a * n + b]!;
}

/** Plural and possessive endings off, so "costumes" and "costume" count as one word. */
function stem(w: string): string {
  const s = w.replace(/'s$/, '');
  if (s.length > 4 && s.endsWith('ies')) return `${s.slice(0, -3)}y`;
  if (s.length > 4 && /(?:ss|sh|ch|x|z)es$/.test(s)) return s.slice(0, -2);
  if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) return s.slice(0, -1);
  return s;
}

/** Share of content words two wordings have in common (Dice coefficient). */
export function wordOverlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const w of a) if (b.has(w)) common++;
  return (2 * common) / (a.size + b.size);
}

export function contentSet(key: string): Set<string> {
  return new Set(contentWords(key).map(stem));
}

/**
 * Fallback without the model: the larger of pg_trgm similarity (catches typos, "jwellery") and the share of
 * content words in common (catches reordering, "jewellery on rent" / "do you rent jewellery").
 */
export async function wordingSim(sql: Sql, keys: string[]): Promise<Sim> {
  const n = keys.length;
  const m = new Float32Array(n * n);
  const trgm = await sql<{ a: number; b: number; s: number }[]>`
    SELECT a.i::int - 1 AS a, b.i::int - 1 AS b, similarity(a.t, b.t)::float8 AS s
    FROM unnest(${keys}::text[]) WITH ORDINALITY AS a(t, i)
    JOIN unnest(${keys}::text[]) WITH ORDINALITY AS b(t, i) ON a.i < b.i
    WHERE similarity(a.t, b.t) > 0.1`;
  for (const r of trgm) {
    m[r.a * n + r.b] = r.s;
    m[r.b * n + r.a] = r.s;
  }
  const sets = keys.map(contentSet);
  for (let i = 0; i < n; i++) {
    m[i * n + i] = 1;
    for (let j = i + 1; j < n; j++) {
      const s = Math.max(m[i * n + j]!, wordOverlap(sets[i]!, sets[j]!));
      m[i * n + j] = s;
      m[j * n + i] = s;
    }
  }
  return (a, b) => m[a * n + b]!;
}

// --------------------------------------------------------------------------------------- grouping

/**
 * Greedy complete-linkage grouping. Items are visited in the order given (most asked first); each joins the
 * group it is closest to, but only if it reaches `threshold` with every member of that group, or starts a new
 * one. Requiring every member (not the average) keeps a group from drifting through a chain of neighbours.
 */
export function greedyGroups(order: number[], sim: Sim, threshold: number): number[][] {
  const groups: number[][] = [];
  for (const i of order) {
    let best = -1;
    let bestScore = -Infinity;
    for (let g = 0; g < groups.length; g++) {
      let s = Infinity;
      for (const m of groups[g]!) s = Math.min(s, sim(i, m));
      if (s >= threshold && s > bestScore) {
        bestScore = s;
        best = g;
      }
    }
    if (best >= 0) groups[best]!.push(i);
    else groups.push([i]);
  }
  return groups;
}

function toGap(members: number[], wordings: Wording[], sim: Sim): Gap {
  // The label is the most asked wording; on a tie, the one closest to the others, then the most recent.
  const central = (i: number) => (members.length < 2 ? 1 : members.reduce((s, m) => (m === i ? s : s + sim(i, m)), 0) / (members.length - 1));
  const ranked = [...members].sort((a, b) => {
    const wa = wordings[a]!;
    const wb = wordings[b]!;
    return wb.count - wa.count || central(b) - central(a) || wb.last - wa.last;
  });
  const ws = ranked.map((i) => wordings[i]!);
  const lead = ws[0]!;
  const ids = ws.flatMap((w) => w.ids);
  return {
    id: String(Math.max(...lead.ids)),
    label: lead.text,
    count: ws.reduce((s, w) => s + w.count, 0),
    wordings: ws.map((w) => ({ text: w.text, count: w.count, ids: w.ids })),
    notFound: ws.reduce((s, w) => s + w.notFound, 0),
    notHelpful: ws.reduce((s, w) => s + w.notHelpful, 0),
    lastAsked: new Date(Math.max(...ws.map((w) => w.last))).toISOString(),
    questionIds: ids,
  };
}

/**
 * Wordings outside a group that come close to one of its members: offered (unticked) when the owner writes
 * the group's FAQ, since the grouping bar is set for precision and leaves some paraphrases apart.
 */
export function nearby(members: number[], n: number, sim: Sim, threshold: number, max = MAX_RELATED): number[] {
  const inGroup = new Set(members);
  const out: { i: number; s: number }[] = [];
  for (let i = 0; i < n; i++) {
    if (inGroup.has(i)) continue;
    let s = -Infinity;
    for (const m of members) s = Math.max(s, sim(i, m));
    if (s >= threshold) out.push({ i, s });
  }
  return out
    .sort((a, b) => b.s - a.s)
    .slice(0, max)
    .map((x) => x.i);
}

/** Groups wordings by meaning (or by wording when the model is not ready); the biggest groups first, then the most recent. */
export async function groupWordings(ctx: { sql: Sql; models: ModelHub }, wordings: Wording[], top = TOP): Promise<{ method: GapsOut['method']; total: number; gaps: Gap[] }> {
  const keys = wordings.map((w) => w.key);
  let method: GapsOut['method'] = ctx.models.ready('embed') ? 'meaning' : 'wording';
  let sim: Sim = () => 1;
  if (keys.length > 1) {
    if (method === 'meaning') {
      try {
        sim = cosineSim(await embedKeys(ctx.models, keys));
      } catch {
        method = 'wording';
      }
    }
    if (method === 'wording') sim = await wordingSim(ctx.sql, keys);
  }
  const order = wordings.map((_, i) => i);
  const groups = greedyGroups(order, sim, method === 'meaning' ? MEANING_THRESHOLD : WORDING_THRESHOLD)
    .map((members) => ({ members, gap: toGap(members, wordings, sim) }))
    .sort((a, b) => b.gap.count - a.gap.count || b.gap.lastAsked.localeCompare(a.gap.lastAsked));
  const related = method === 'meaning' ? RELATED_MEANING : RELATED_WORDING;
  const gaps = groups.slice(0, top).map(({ members, gap }) => ({
    ...gap,
    related: nearby(members, wordings.length, sim, related).map((i) => ({ text: wordings[i]!.text, count: wordings[i]!.count, ids: wordings[i]!.ids })),
  }));
  return { method, total: groups.length, gaps };
}

/** This bot's open gaps from the last `days` days: not found or not helpful, not yet handled, visitors only. */
export async function findGaps(ctx: { sql: Sql; models: ModelHub }, botId: string, days: number): Promise<GapsOut> {
  const rows = await ctx.sql<QuestionIn[]>`
    SELECT id, text, norm, outcome, feedback, created_at FROM questions
    WHERE bot_id = ${botId} AND channel <> 'playground' AND resolved_at IS NULL
      AND (outcome = 'none' OR feedback = -1)
      AND created_at > now() - make_interval(days => ${days})
    ORDER BY created_at DESC
    LIMIT ${MAX_QUESTIONS}`;
  const wordings = collectWordings(rows).slice(0, MAX_WORDINGS);
  const { method, total, gaps } = await groupWordings(ctx, wordings);
  return { days, method, questions: rows.length, groups: total, gaps };
}

// --------------------------------------------------------------------------------------- routes

function cleanStr(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function questionIds(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  const ids = v.map((x) => (typeof x === 'string' && /^\d{1,15}$/.test(x) ? Number(x) : x)).filter((x): x is number => Number.isSafeInteger(x) && x > 0);
  return [...new Set(ids)].slice(0, MAX_QUESTIONS);
}

export async function gapRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { sql } = ctx;

  async function embedFaq(q: string): Promise<string | null> {
    if (!ctx.models.ready('embed')) return null;
    const [v] = await ctx.models.embed([q], 'query');
    return v ? toVector(v) : null;
  }

  app.get('/api/bots/:id/gaps', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    const days = Math.min(90, Math.max(1, Math.round(Number((req.query as { days?: string }).days) || 7)));
    return findGaps(ctx, bot.id, days);
  });

  /** "Write FAQ": one FAQ for the whole group, and every question in it (and its older repeats) marked handled. */
  app.post('/api/bots/:id/gaps/faq', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    const body = (req.body ?? {}) as { question?: unknown; answer?: unknown; categoryId?: unknown; questionIds?: unknown };
    const question = cleanStr(body.question, 300);
    const answer = cleanStr(body.answer, 4000);
    if (!question || !answer) throw new HttpError(400, 'Write both the question and the answer.');
    const ids = questionIds(body.questionIds);
    if (!ids.length) throw new HttpError(400, 'Choose the questions this FAQ answers.');
    let categoryId: string | null = null;
    if (typeof body.categoryId === 'string' && isUuid(body.categoryId)) {
      const [c] = await sql`SELECT 1 FROM categories WHERE id = ${body.categoryId} AND bot_id = ${bot.id} AND deleted_at IS NULL`;
      if (!c) throw new HttpError(400, 'That category does not belong to this assistant.');
      categoryId = body.categoryId;
    }
    const [known] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM questions WHERE bot_id = ${bot.id} AND id = ANY(${ids}::bigint[])`;
    if (!known?.n) throw new HttpError(404, 'Those questions were not found.', 'not_found');
    const embedding = await embedFaq(question);
    // One transaction: the FAQ's created_at and the questions' resolved_at are the same instant, which is how undo finds them.
    const out = await sql.begin(async (tx) => {
      const [faq] = await tx<{ id: string }[]>`
        INSERT INTO faqs (workspace_id, bot_id, category_id, question, answer, origin, question_norm, embedding)
        VALUES (${user.workspaceId}, ${bot.id}, ${categoryId}, ${question}, ${answer}, 'gap', ${normalizeQuestion(question)}, ${embedding})
        RETURNING id`;
      const done = await tx<{ id: number }[]>`
        UPDATE questions SET resolved_at = now()
        WHERE bot_id = ${bot.id} AND resolved_at IS NULL AND channel <> 'playground' AND (outcome = 'none' OR feedback = -1)
          AND (id = ANY(${ids}::bigint[]) OR norm IN (SELECT norm FROM questions WHERE bot_id = ${bot.id} AND id = ANY(${ids}::bigint[])))
        RETURNING id`;
      return { faqId: faq!.id, resolved: done.length };
    });
    await bumpBot(sql, bot.id);
    return { ok: true, faqId: out.faqId, resolved: out.resolved };
  });

  /** Undo "Write FAQ": the FAQ goes, and the questions it marked handled are open again. */
  app.post('/api/bots/:id/gaps/undo', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    const faqId = (req.body as { faqId?: unknown } | undefined)?.faqId;
    if (typeof faqId !== 'string' || !isUuid(faqId)) throw new HttpError(404, 'FAQ not found.', 'not_found');
    const out = await sql.begin(async (tx) => {
      const [faq] = await tx`
        UPDATE faqs SET deleted_at = now() WHERE id = ${faqId} AND bot_id = ${bot.id} AND origin = 'gap' AND deleted_at IS NULL
        RETURNING id`;
      if (!faq) return null;
      // Compared in SQL: the timestamps carry microseconds, which a JavaScript Date would drop.
      const reopened = await tx`
        UPDATE questions SET resolved_at = NULL
        WHERE bot_id = ${bot.id} AND resolved_at = (SELECT created_at FROM faqs WHERE id = ${faqId})
        RETURNING id`;
      return { reopened: reopened.length };
    });
    if (!out) throw new HttpError(410, 'This can no longer be undone.', 'gone');
    await bumpBot(sql, bot.id);
    return { ok: true, reopened: out.reopened };
  });
}
