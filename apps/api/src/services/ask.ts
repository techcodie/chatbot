import type { Sql } from '@sutra/db';
import { answerQuestion, DEFAULT_THRESHOLDS, normalizeQuestion, type EngineCard, type EngineResult, type ModelHub, type Thresholds } from '@sutra/engine';
import { swatchById, type AnswerCard, type AskRequest, type AskResponse, type AskVia, type CategoryRef, type TraceStep } from '@sutra/shared';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../config';
import { sign } from '../lib/security';
import { loadScope } from './scope';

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

export interface AskCall {
  botId: string;
  req: AskRequest;
  channel: 'widget' | 'api' | 'playground' | 'share';
  conversationId: string | null;
  log: boolean;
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

/** Runs one question for a bot: cache, engine, logging, and the public response shape. */
export async function ask(ctx: AskContext, call: AskCall): Promise<AskResponse> {
  const t0 = performance.now();
  const { sql } = ctx;
  const q = call.req.question.trim().slice(0, 500);
  const loaded = await loadScope(sql, call.botId);
  if (!loaded) throw new Error('bot not found');
  const categoryId = call.req.categoryId ?? null;
  const prevKey = call.req.previous?.question ? normalizeQuestion(call.req.previous.question) : '';
  const key = `${call.botId}:${loaded.gen}:${categoryId ?? '*'}:${normalizeQuestion(q)}:${prevKey}`;
  let result = loaded.processing ? null : cacheGet(key);
  const cached = !!result;
  if (!result) {
    result = await answerQuestion(ctx, loaded.scope, {
      question: q,
      categoryId,
      previous: call.req.previous ?? null,
      thresholds: THRESHOLDS,
      trace: true,
    });
    // Answers made while a model is still loading (or has failed) are weaker: never keep them.
    const fullStrength = ctx.models.ready('embed') && ctx.models.ready('rerank') && ctx.models.ready('qa');
    if (!loaded.processing && fullStrength) cachePut(key, result);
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
    };
    const [row] = await sql<{ id: number }[]>`
      INSERT INTO questions (bot_id, conversation_id, category_id, text, norm, outcome, confidence, via, channel, cache_hit, answer, latency_ms)
      VALUES (${call.botId}, ${call.conversationId}, ${result.categoryId && cats.has(result.categoryId) ? result.categoryId : null}, ${q},
              ${result.normalized}, ${outcome}, ${result.topScore}, ${via}, ${call.channel}, ${cached}, ${sql.json(answer as never)}, ${ms})
      RETURNING id`;
    id = row ? String(row.id) : null;
  }

  const res: AskResponse = {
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
  return res;
}
