import type { Sql } from '@sutra/db';
import { ALL_STAGES, answerQuestion, DEFAULT_THRESHOLDS, faqCardShape, normalizeQuestion, type EngineCard, type EngineResult, type ModelHub, type Thresholds } from '@sutra/engine';
import { swatchById, type AnswerCard, type AskRequest, type AskResponse, type AskVia, type CategoryRef, type TraceStep } from '@sutra/shared';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../config';
import { sign } from '../lib/security';
import { summarizeAnswer, type AnswerSummary } from './ai-plugin';
import { loadScope } from './scope';
import { signalAnswering } from '../yield';

/** Thresholds calibrated on the eval set (written by `pnpm eval --write-thresholds`), else defaults. */
function loadThresholds(): Thresholds {
  const p = join(REPO_ROOT, 'eval/thresholds.json');
  if (!existsSync(p)) return DEFAULT_THRESHOLDS;
  try {
    return { ...DEFAULT_THRESHOLDS, ...(JSON.parse(readFileSync(p, 'utf8')) as Partial<Thresholds>) };
  } catch {
    return DEFAULT_THRESHOLDS;
  }
}
export const THRESHOLDS = loadThresholds();

const MESSAGES = {
  sure: '',
  partial: 'Here is what I found.',
  none: 'I could not find that in the documents I have.',
};

// ---------------------------------------------------------------------------------------------
// Answer cache: identical normalised question to the same bot, until the bot's documents change.

interface CacheEntry {
  res: EngineResult;
  at: number;
}
const CACHE_MAX = 3000;
const answerCache = new Map<string, CacheEntry>();

/** `SUTRA_ANSWER_CACHE=off` makes every answer run the full pipeline (for honest load tests). */
const cacheOff = process.env.SUTRA_ANSWER_CACHE === 'off';

/**
 * Busy mode: once SUTRA_BUSY_AT answers are already being worked out, further ones read SUTRA_BUSY_WINDOWS
 * sentence windows instead of the usual 20 and skip the word highlights (0 turns busy mode off). The cost in
 * accuracy is measured in RUN-REPORT.
 */
const BUSY_AT = Number(process.env.SUTRA_BUSY_AT ?? 4);
const BUSY_WINDOWS = Number(process.env.SUTRA_BUSY_WINDOWS ?? 10);
let inFlight = 0;

function cacheGet(key: string): EngineResult | null {
  if (cacheOff) return null;
  const e = answerCache.get(key);
  if (!e) return null;
  answerCache.delete(key);
  answerCache.set(key, e); // LRU touch
  return e.res;
}

function cachePut(key: string, res: EngineResult): void {
  if (cacheOff) return;
  answerCache.set(key, { res, at: Date.now() });
  if (answerCache.size > CACHE_MAX) {
    const first = answerCache.keys().next().value;
    if (first !== undefined) answerCache.delete(first);
  }
}

/** Drops every cached answer for a bot (called when its documents or FAQs change). */
export function clearBotCache(botId: string): void {
  for (const k of answerCache.keys()) if (k.startsWith(botId + ':')) answerCache.delete(k);
}

export function cacheSize(): number {
  return answerCache.size;
}

// ---------------------------------------------------------------------------------------------

export interface AskContext {
  sql: Sql;
  models: ModelHub;
}

/** Counts an answer against the workspace's plan (services/billing/gate.ts). Declared here so this file imports
 *  nothing from billing; with no meter (off mode, the playground) nothing is counted. */
export interface AnswerMeter {
  monthId: number;
  count(questionId: number): Promise<void>;
}

export interface AskCall {
  botId: string;
  req: AskRequest;
  channel: 'widget' | 'api' | 'playground' | 'share';
  conversationId: string | null;
  log: boolean;
  meter?: AnswerMeter;
}

async function categoryRefs(sql: Sql, botId: string): Promise<Map<string, CategoryRef>> {
  const rows = await sql<{ id: string; name: string; swatch: string }[]>`
    SELECT id, name, swatch FROM categories WHERE bot_id = ${botId} AND deleted_at IS NULL`;
  return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, swatch: swatchById(r.swatch).id }]));
}

function toCard(c: EngineCard, botId: string, cats: Map<string, CategoryRef>): AnswerCard {
  const viewerToken =
    c.chunkId !== null && c.documentId
      ? sign({ b: botId, d: c.documentId, c: c.chunkId, r: c.excerptRange, t: c.text.slice(0, 400), h: c.highlight ? c.text.slice(c.highlight[0], c.highlight[1]).slice(0, 200) : null }, 6 * 3600)
      : null;
  return {
    id: c.chunkId !== null ? String(c.chunkId) : (c.faqId ?? ''),
    kind: c.kind,
    text: c.text,
    highlight: c.highlight,
    score: Math.round(c.score * 100) / 100,
    source: {
      documentId: c.documentId ?? '',
      title: c.title,
      heading: c.heading,
      page: c.page,
      kind: c.docKind,
      url: c.url,
      viewerToken,
      category: c.categoryId ? (cats.get(c.categoryId) ?? null) : null,
    },
    ...(c.steps ? { steps: c.steps } : {}),
    ...(c.table ? { table: c.table } : {}),
    ...(c.definition ? { definition: c.definition } : {}),
    ...(c.contact ? { contact: c.contact } : {}),
  };
}

/** The FAQ whose stored question equals this one after normalisation (lead-capture answers only these: no model
 *  runs). The card is built exactly as the engine builds an FAQ hit. */
export async function faqOnlyAnswer(ctx: AskContext, botId: string, question: string): Promise<{ card: AnswerCard; faqId: string } | null> {
  const norm = normalizeQuestion(question.trim().slice(0, 500));
  if (!norm) return null;
  const [f] = await ctx.sql<{ id: string; question: string; answer: string; category_id: string | null }[]>`
    SELECT id, question, answer, category_id FROM faqs
    WHERE bot_id = ${botId} AND deleted_at IS NULL AND question_norm = ${norm}
    ORDER BY (origin = 'learned'), created_at LIMIT 1`;
  if (!f) return null;
  const engineCard: EngineCard = {
    chunkId: null,
    faqId: f.id,
    kind: 'faq',
    text: f.answer,
    highlight: null,
    score: 1,
    documentId: null,
    title: f.question,
    heading: null,
    page: null,
    docKind: 'faq',
    url: null,
    categoryId: f.category_id,
    excerptRange: null,
    spanScore: null,
    ...faqCardShape(f.answer),
  };
  const cats = await categoryRefs(ctx.sql, botId);
  return { card: toCard(engineCard, botId, cats), faqId: f.id };
}

/** Runs one question for a bot: cache, engine, logging, and the public response shape. */
export async function ask(ctx: AskContext, call: AskCall): Promise<AskResponse> {
  const t0 = performance.now();
  const { sql } = ctx;
  const q = call.req.question.trim().slice(0, 500);
  const loaded = await loadScope(sql, call.botId);
  if (!loaded) throw new Error('bot not found');
  const categoryId = call.req.categoryId ?? null;
  // A follow-up with no category of its own searches the earlier question's category, so both are in the key.
  const prevKey = call.req.previous?.question ? `${normalizeQuestion(call.req.previous.question)}:${call.req.previous.categoryId ?? '*'}` : '';
  const key = `${call.botId}:${loaded.gen}:${categoryId ?? '*'}:${normalizeQuestion(q)}:${prevKey}`;
  let result = loaded.processing ? null : cacheGet(key);
  const cached = !!result;
  if (!result) {
    // Busy mode: with several answers already being worked out, read fewer sentence windows so answers stay
    // quick instead of queueing behind each other (the models are the bottleneck).
    const busy = BUSY_WINDOWS > 0 && inFlight >= BUSY_AT;
    signalAnswering(sql);
    inFlight++;
    try {
      result = await answerQuestion(ctx, loaded.scope, {
        question: q,
        categoryId,
        previous: call.req.previous ?? null,
        thresholds: THRESHOLDS,
        trace: true,
        // The QA model only adds word-level highlights (it never decides), so a busy answer goes without them.
        ...(busy ? { focusWindows: BUSY_WINDOWS, stages: { ...ALL_STAGES, pinpoint: false } } : {}),
      });
    } finally {
      inFlight--;
    }
    if (busy && result.trace) {
      result.trace.steps.push({ name: 'pinpoint', fired: false, ms: 0, detail: `Skipped at a busy moment: read the best ${BUSY_WINDOWS} windows and left out word highlights, to answer quickly` });
    }
    // Answers made while a model is still loading (or has failed), or in busy mode, are weaker: never keep them.
    const fullStrength = ctx.models.ready('embed') && ctx.models.ready('rerank') && ctx.models.ready('qa');
    if (!loaded.processing && fullStrength && !busy) cachePut(key, result);
  }
  const cats = await categoryRefs(sql, call.botId);
  const ms = Math.round(performance.now() - t0);

  let id: string | null = null;
  if (call.log) {
    const via: AskVia = call.req.via ?? 'text';
    const outcome = result.faqHit ? 'faq' : result.confidence;
    const answer = {
      cards: result.cards.map((c) => ({ chunk: c.chunkId, faq: c.faqId, doc: c.documentId, hl: c.highlight, r: c.excerptRange })),
      top: result.topScore,
      // A follow-up ("and the sherwani?") makes sense only after the question it follows, which is kept with it.
      ...(result.followUpOf ? { fu: result.followUpOf } : {}),
    };
    // A sourced answer was shown: the rule the Overview uses for "answered", and what a plan counts.
    const counts = !!call.meter && (outcome === 'sure' || outcome === 'partial' || outcome === 'faq');
    const [row] = await sql<{ id: number }[]>`
      INSERT INTO questions (bot_id, conversation_id, category_id, text, norm, outcome, confidence, via, channel, cache_hit, answer, latency_ms, usage_month_id)
      VALUES (${call.botId}, ${call.conversationId}, ${result.categoryId && cats.has(result.categoryId) ? result.categoryId : null}, ${q},
              ${result.normalized}, ${outcome}, ${result.topScore}, ${via}, ${call.channel}, ${cached}, ${sql.json(answer as never)}, ${ms},
              ${counts && call.meter ? call.meter.monthId : null})
      RETURNING id`;
    id = row ? String(row.id) : null;
    // After the INSERT, so the meter can move the question to the month it was really counted in.
    if (counts && row && call.meter) await call.meter.count(row.id);
  }

  const res: AskResponse & { summary?: AnswerSummary } = {
    id,
    confidence: result.confidence,
    message: result.faqHit ? '' : MESSAGES[result.confidence],
    cards: result.cards.map((c) => toCard(c, call.botId, cats)),
    suggestions: result.suggestions,
    followUpOf: result.followUpOf,
    didYouMean: result.didYouMean && result.didYouMean !== normalizeQuestion(q) ? result.didYouMean : null,
    handoff: result.confidence === 'none',
    cached,
    ms,
  };
  if (call.req.trace && result.trace) {
    const steps: TraceStep[] = [
      { name: 'cache', fired: cached, ms: 0, detail: cached ? 'Answered from the cache: same question, documents unchanged' : 'Not in the cache' },
      ...result.trace.steps,
    ];
    res.trace = { ...result.trace, steps };
  }
  // Optional AI plugin (a server-wide switch, off by default): a short answer citing the cards shown.
  const summary = await summarizeAnswer(result, { channel: call.channel, question: q, confidence: res.confidence, faqHit: !!result.faqHit, cards: res.cards });
  if (summary) res.summary = summary;
  return res;
}
