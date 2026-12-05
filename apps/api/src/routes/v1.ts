import { Type } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { cleanDisplay, headingAt, normalizeQuestion } from '@sutra/engine';
import type { AskRequest } from '@sutra/shared';
import { config } from '../config';
import type { AppContext } from '../context';
import { limits } from '../lib/ratelimit';
import { isLoopbackDomain, originAllowed, sha256Buf, verify } from '../lib/security';
import { ask } from '../services/ask';
import { assertServerApi } from '../services/billing/enforce';
import { answerMeter, billingGate } from '../services/billing/gate';
import { adjustForFeedback } from '../services/billing/meter';
import { billingOn } from '../services/billing/mode';
import { leadCaptureReply, pausedReply } from '../services/billing/replies';
import { widgetConfig, type BotSettings } from '../services/bots';
import { loadScope } from '../services/scope';
import { HttpError, isUuid, type BotRow } from './util';

export interface PublicBot {
  bot: BotRow;
  via: 'pk' | 'sk';
}

/** `sample`: the bot belongs to the sample workspace; null until loaded (only billing modes load it). */
const pkCache = new Map<string, { bot: BotRow; at: number; sample: boolean | null }>();

export function forgetPublishableKey(pk: string): void {
  pkCache.delete(pk);
}

/**
 * The site a browser request came from. Browsers send Origin on cross-origin calls, but not on
 * same-origin GETs (our own landing page, share page and dashboard preview), so fall back to the
 * Referer's origin, then to our own site when the browser marks the request same-origin.
 */
export function requestOrigin(req: FastifyRequest): string | undefined {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin && origin !== 'null') return origin;
  const ref = req.headers.referer;
  if (typeof ref === 'string' && ref) {
    try {
      return new URL(ref).origin;
    } catch {
      // not a URL
    }
  }
  if (req.headers['sec-fetch-site'] === 'same-origin') return config.publicUrl;
  return undefined;
}

/** Where the shown excerpt starts inside a passage's raw text; spacing and punctuation may differ, so words are matched. */
export function excerptOffset(raw: string, excerpt: string): number {
  const w = excerpt.match(/[\p{L}\p{N}]+/gu)?.slice(0, 8) ?? [];
  if (!w.length) return 0;
  const re = new RegExp(w.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\p{L}\\p{N}]+'), 'u');
  return re.exec(raw)?.index ?? 0;
}

/**
 * Resolves the bot for a public request. Browsers use the publishable key, which only works from
 * the bot's allowed domains (checked against Origin). Servers use a secret key plus a bot id.
 */
export async function resolvePublicBot(ctx: AppContext, req: FastifyRequest, botIdHint?: string | null): Promise<PublicBot> {
  const { sql } = ctx;
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer sk_')) {
    const key = auth.slice(7).trim();
    const [k] = await sql<{ id: string; workspace_id: string }[]>`
      SELECT id, workspace_id FROM secret_keys WHERE key_hash = ${sha256Buf(key)} AND revoked_at IS NULL`;
    if (!k) throw new HttpError(401, 'This secret key is not valid.', 'invalid_key');
    if (limits.secretKey.take(`sk:${k.id}`)) throw new HttpError(429, 'Too many requests for this key. Slow down a little.', 'rate_limited');
    await assertServerApi(ctx, k.workspace_id);
    void sql`UPDATE secret_keys SET last_used_at = now() WHERE id = ${k.id} AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`.catch(() => undefined);
    const bots = await sql<BotRow[]>`SELECT * FROM bots WHERE workspace_id = ${k.workspace_id} ORDER BY created_at`;
    const bot = botIdHint ? bots.find((b) => b.id === botIdHint) : bots.length === 1 ? bots[0] : undefined;
    if (!bot) throw new HttpError(400, botIdHint ? 'That bot is not in this workspace.' : 'Pass "botId": this workspace has more than one bot.', 'bot_required');
    return { bot, via: 'sk' };
  }
  const pk = (req.headers['x-sutra-key'] as string | undefined) ?? ((req.query as { key?: string }).key ?? '');
  if (!pk || !pk.startsWith('pk_') || pk.length > 80) throw new HttpError(401, 'Missing publishable key.', 'missing_key');
  let entry = pkCache.get(pk);
  if (!entry || Date.now() - entry.at > 30_000) {
    const [bot] = await sql<BotRow[]>`SELECT * FROM bots WHERE publishable_key = ${pk}`;
    if (!bot) throw new HttpError(401, 'This publishable key is not valid. It may have been rotated.', 'invalid_key');
    entry = { bot, at: Date.now(), sample: null };
    pkCache.set(pk, entry);
  }
  if (billingOn() && entry.sample === null) {
    const [w] = await sql<{ is_sample: boolean }[]>`SELECT is_sample FROM workspaces WHERE id = ${entry.bot.workspace_id}`;
    entry.sample = w?.is_sample ?? false;
  }
  // In billing modes the sample's assistants answer only on our own site (always allowed) and the local demo site,
  // so nobody can use the sample as a free plan on their own website.
  const allowed = billingOn() && entry.sample ? entry.bot.allowed_domains.filter(isLoopbackDomain) : entry.bot.allowed_domains;
  if (!originAllowed(requestOrigin(req), allowed)) {
    throw new HttpError(403, 'This website is not on the allowed list for this assistant. Add it under Install → Allowed websites.', 'origin_not_allowed');
  }
  return { bot: entry.bot, via: 'pk' };
}

async function conversationFor(ctx: AppContext, req: FastifyRequest, botId: string): Promise<string | null> {
  const visitor = req.headers['x-sutra-visitor'];
  if (typeof visitor !== 'string' || visitor.length < 16 || visitor.length > 80) return null;
  const hash = sha256Buf(`${botId}:${visitor}`);
  const page = typeof req.headers.referer === 'string' ? req.headers.referer.slice(0, 300) : null;
  const [found] = await ctx.sql<{ id: string }[]>`
    UPDATE conversations SET last_seen_at = now() WHERE bot_id = ${botId} AND visitor_hash = ${hash} RETURNING id`;
  if (found) return found.id;
  const [row] = await ctx.sql<{ id: string }[]>`
    INSERT INTO conversations (bot_id, visitor_hash, page_url) VALUES (${botId}, ${hash}, ${page}) RETURNING id`;
  return row?.id ?? null;
}

const AskBody = Type.Object({
  question: Type.String({ minLength: 1, maxLength: 500, description: 'The visitor question, typed or spoken.' }),
  botId: Type.Optional(Type.String({ description: 'Required with a secret key when the workspace has several bots.' })),
  categoryId: Type.Optional(Type.Union([Type.String(), Type.Null()], { description: 'Search one category only.' })),
  via: Type.Optional(Type.Union([Type.Literal('text'), Type.Literal('voice'), Type.Literal('button'), Type.Literal('suggestion')])),
  previous: Type.Optional(
    Type.Union([Type.Object({ question: Type.String({ maxLength: 500 }), categoryId: Type.Optional(Type.Union([Type.String(), Type.Null()])) }), Type.Null()]),
  ),
});

const Card = Type.Object({
  id: Type.String(),
  kind: Type.String({ description: 'answer | steps | table | definition | contact | faq' }),
  text: Type.String({ description: 'The 1 to 3 sentences shown, plain text.' }),
  highlight: Type.Union([Type.Tuple([Type.Integer(), Type.Integer()]), Type.Null()]),
  score: Type.Number(),
  source: Type.Object({
    documentId: Type.String(),
    title: Type.String(),
    heading: Type.Union([Type.String(), Type.Null()]),
    page: Type.Union([Type.Integer(), Type.Null()]),
    kind: Type.String(),
    url: Type.Union([Type.String(), Type.Null()]),
    viewerToken: Type.Union([Type.String(), Type.Null()], { description: 'Opens the passage in the source viewer: GET /v1/source/{viewerToken}' }),
    category: Type.Optional(Type.Union([Type.Object({ id: Type.String(), name: Type.String(), swatch: Type.String() }), Type.Null()])),
  }),
  steps: Type.Optional(Type.Array(Type.String(), { description: 'Steps card: the steps in order.' })),
  table: Type.Optional(Type.Unknown({ description: 'Table card: { columns, rows }.' })),
  definition: Type.Optional(Type.Unknown({ description: 'Definition card: { term, meaning }.' })),
  contact: Type.Optional(Type.Unknown({ description: 'Contact card: phones, emails, addresses.' })),
});

const AskReply = Type.Object({
  id: Type.Union([Type.String(), Type.Null()]),
  confidence: Type.String({ description: 'sure | partial | none' }),
  message: Type.String(),
  cards: Type.Array(Card),
  suggestions: Type.Array(Type.String()),
  followUpOf: Type.Union([Type.String(), Type.Null()]),
  didYouMean: Type.Union([Type.String(), Type.Null()]),
  handoff: Type.Boolean(),
  cached: Type.Boolean(),
  ms: Type.Number(),
  availability: Type.Optional(
    Type.Union([Type.Literal('open'), Type.Literal('limited'), Type.Literal('paused')], {
      description: 'Only when the server runs plans: open, limited (taking messages, FAQ answers only) or paused.',
    }),
  ),
  summary: Type.Optional(
    Type.Object(
      {
        text: Type.String({ description: 'A short answer in plain text that cites the cards as [1], [2]…' }),
        citations: Type.Array(Type.Integer(), { description: 'The card numbers it cites (1 is the first card).' }),
        provider: Type.String({ description: 'Host of the AI service that wrote it.' }),
        model: Type.String(),
      },
      { description: 'Only when the server-wide AI plugin is switched on (it is off by default): the cards rewritten into a short answer by an AI model.' },
    ),
  ),
});

export async function v1Routes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { sql } = ctx;

  app.get('/v1/widget/config', { schema: { tags: ['widget'], summary: 'Widget configuration for a publishable key', hide: true } }, async (req, reply) => {
    const { bot } = await resolvePublicBot(ctx, req);
    reply.header('cache-control', 'private, max-age=30');
    const gate = await billingGate(ctx, bot.workspace_id);
    const stt = ctx.models.ready('stt') || ctx.models.statuses().some((s) => s.job === 'stt' && s.state === 'loading');
    return widgetConfig(sql, bot, stt, gate.on ? gate.availability : undefined);
  });

  app.post(
    '/v1/ask',
    {
      schema: {
        tags: ['answers'],
        summary: 'Ask a question',
        description:
          'Answers from the bot\'s own documents and names the source of every answer. Authenticate with a publishable key (`X-Sutra-Key`, browsers on allowed domains) or a secret key (`Authorization: Bearer sk_live_…`, servers).',
        body: AskBody,
        response: { 200: AskReply },
      },
    },
    async (req) => {
      const started = performance.now();
      const body = req.body as AskRequest & { botId?: string };
      const { bot, via } = await resolvePublicBot(ctx, req, body.botId ?? null);
      if (via === 'pk') {
        const wait = limits.askPerKey.take(`pk:${bot.id}`) || limits.askPerIp.take(`ip:${req.ip}`);
        if (wait) throw new HttpError(429, `You are asking very quickly. Try again in ${wait} seconds.`, 'rate_limited');
      }
      // The dashboard's designer preview asks real questions but must not count as visitor traffic. In billing modes
      // the header is not trusted: any widget can send it (data-preview="1"), so it would make answers free.
      const preview = !billingOn() && via === 'pk' && req.headers['x-sutra-channel'] === 'preview';
      const conversationId = via === 'pk' && !preview ? await conversationFor(ctx, req, bot.id) : null;
      const categoryId = body.categoryId && isUuid(body.categoryId) ? body.categoryId : null;
      // Schema coercion can turn a null category into "": keep only real ids.
      const prev = body.previous;
      const previous = prev?.question ? { question: prev.question, categoryId: prev.categoryId && isUuid(prev.categoryId) ? prev.categoryId : null } : null;
      const channel = via === 'pk' ? (req.headers['x-sutra-channel'] === 'share' ? 'share' : 'widget') : 'api';
      const gate = await billingGate(ctx, bot.workspace_id);
      if (gate.on && gate.availability === 'paused') return pausedReply(Math.round(performance.now() - started));
      if (gate.on && gate.availability === 'limited') {
        return leadCaptureReply(ctx, { botId: bot.id, question: body.question, via: body.via ?? 'text', channel, conversationId, log: !preview, started });
      }
      const res = await ask(ctx, {
        botId: bot.id,
        req: { ...body, categoryId, previous, trace: false },
        channel,
        conversationId,
        log: !preview,
        meter: gate.on ? answerMeter(ctx, gate) : undefined,
      });
      return gate.on ? { ...res, availability: 'open' as const } : res;
    },
  );

  app.post('/v1/feedback', { schema: { hide: true, body: Type.Object({ questionId: Type.String({ maxLength: 20 }), value: Type.Union([Type.Literal(1), Type.Literal(-1), Type.Literal(0)]) }) } }, async (req) => {
    const { bot, via } = await resolvePublicBot(ctx, req);
    const { questionId, value } = req.body as { questionId: string; value: 1 | -1 | 0 };
    if (!/^\d+$/.test(questionId)) throw new HttpError(400, 'Bad question id.');
    if (billingOn()) {
      // "Not helpful" can take an answer off the month, so votes are rate-limited and checked (§1.1 rule 5).
      const wait = limits.feedbackPerIp.take(`ip:${req.ip}`) || limits.feedbackPerBot.take(`bot:${bot.id}`);
      if (wait) throw new HttpError(429, `You are sending feedback very quickly. Try again in ${wait} seconds.`, 'rate_limited');
      const header = req.headers['x-sutra-visitor'];
      const visitor = typeof header === 'string' && header.length >= 16 && header.length <= 80 ? header : null;
      await adjustForFeedback(sql, { questionId: Number(questionId), botId: bot.id, value }, { viaSecretKey: via === 'sk', visitor }, new Date());
      return { ok: true };
    }
    await sql`UPDATE questions SET feedback = ${value === 0 ? null : value}, feedback_at = now() WHERE id = ${Number(questionId)} AND bot_id = ${bot.id}`;
    return { ok: true };
  });

  /** Type-ahead: up to 5 known questions (FAQs, and questions answered well that are not follow-ups), typo-tolerant, plus "Did you mean …?". */
  app.get('/v1/suggest', { schema: { hide: true } }, async (req) => {
    const { bot } = await resolvePublicBot(ctx, req);
    if (limits.suggest.take(`ip:${req.ip}`)) return { items: [], didYouMean: null };
    const q = normalizeQuestion(String((req.query as { q?: string }).q ?? '')).slice(0, 120);
    if (q.length < 3) return { items: [], didYouMean: null };
    const gate = await billingGate(ctx, bot.workspace_id);
    if (gate.on && gate.availability === 'paused') return { items: [], didYouMean: null };
    // While taking messages only FAQ questions are answered, so only they are suggested.
    const faqsOnly = gate.on && gate.availability === 'limited';
    const rows = faqsOnly
      ? await sql<{ q: string; s: number }[]>`
          SELECT q, max(s) AS s FROM (
            SELECT question AS q, greatest(word_similarity(${q}, question_norm), CASE WHEN question_norm LIKE ${q + '%'} THEN 1 ELSE 0 END) AS s
            FROM faqs WHERE bot_id = ${bot.id} AND deleted_at IS NULL AND origin <> 'learned'
          ) x WHERE s >= 0.45 GROUP BY q ORDER BY s DESC, length(q) LIMIT 5`
      : await sql<{ q: string; s: number }[]>`
      SELECT q, max(s) AS s FROM (
        SELECT question AS q, greatest(word_similarity(${q}, question_norm), CASE WHEN question_norm LIKE ${q + '%'} THEN 1 ELSE 0 END) AS s
        FROM faqs WHERE bot_id = ${bot.id} AND deleted_at IS NULL AND origin <> 'learned'
        UNION ALL
        SELECT text AS q, greatest(word_similarity(${q}, norm), CASE WHEN norm LIKE ${q + '%'} THEN 1 ELSE 0 END) * 0.9 AS s
        FROM (SELECT DISTINCT ON (norm) text, norm FROM questions
              WHERE bot_id = ${bot.id} AND outcome IN ('sure', 'faq') AND created_at > now() - interval '90 days' AND answer->>'fu' IS NULL
              ORDER BY norm, created_at DESC LIMIT 500) recent
      ) x WHERE s >= 0.45 GROUP BY q ORDER BY s DESC, length(q) LIMIT 5`;
    // Did you mean: correct words against the bot's own vocabulary.
    let didYouMean: string | null = null;
    const loaded = await loadScope(sql, bot.id);
    if (loaded && loaded.scope.fileIds.length) {
      const words = q.split(' ').filter((w) => /^\p{L}{4,}$/u.test(w));
      if (words.length) {
        const known = new Set(
          (await sql<{ term: string }[]>`SELECT DISTINCT term FROM file_terms WHERE file_id = ANY(${loaded.scope.fileIds}::uuid[]) AND term = ANY(${words}::text[])`).map((r) => r.term),
        );
        const fixes = new Map<string, string>();
        for (const w of words.filter((x) => !known.has(x)).slice(0, 3)) {
          const [best] = await sql<{ term: string; s: number }[]>`
            SELECT term, similarity(term, ${w}) AS s FROM file_terms
            WHERE file_id = ANY(${loaded.scope.fileIds}::uuid[]) AND term % ${w}
            GROUP BY term ORDER BY s DESC, sum(freq) DESC LIMIT 1`;
          if (best && best.s >= 0.45) fixes.set(w, best.term);
        }
        if (fixes.size) didYouMean = q.split(' ').map((w) => fixes.get(w) ?? w).join(' ');
      }
    }
    return { items: rows.map((r) => r.q), didYouMean };
  });

  // ---------------------------------------------------------------------------------------
  // Source viewer: a signed, short-lived link from an answer card to its passage.

  interface ViewerToken {
    b: string;
    d: string;
    c: number;
    r: [number, number] | null;
    t: string;
    h: string | null;
  }

  async function viewerData(token: string) {
    const v = verify<ViewerToken>(token);
    if (!v) throw new HttpError(410, 'This link has expired. Ask the question again to get a fresh link.', 'expired');
    const [doc] = await sql<{ id: string; title: string; file_id: string; kind: string; page_count: number | null; storage_key: string | null; url: string | null; meta: { pages?: { url: string; title: string }[] } }[]>`
      SELECT d.id, d.title, d.file_id, f.kind, f.page_count, f.storage_key, coalesce(d.source_url, f.source_url) AS url, f.meta
      FROM documents d JOIN files f ON f.id = d.file_id
      WHERE d.id = ${v.d} AND d.bot_id = ${v.b} AND d.deleted_at IS NULL`;
    if (!doc) throw new HttpError(404, 'This document is no longer available.', 'gone');
    return { v, doc };
  }

  app.get('/v1/source/:token', { schema: { hide: true } }, async (req) => {
    const { v, doc } = await viewerData((req.params as { token: string }).token);
    const [target] = await sql<{ id: number; ord: number; heading: string | null; page_start: number | null; page_end: number | null; page_offsets: number[] | null; text: string }[]>`
      SELECT id, ord, heading, page_start, page_end, page_offsets, text FROM chunks WHERE id = ${v.c} AND file_id = ${doc.file_id}`;
    if (!target) throw new HttpError(404, 'This passage changed since the answer was given. Ask again for a fresh link.', 'gone');
    const around = await sql<{ id: number; ord: number; heading: string | null; page_start: number | null; text: string }[]>`
      SELECT id, ord, heading, page_start, text FROM chunks
      WHERE file_id = ${doc.file_id} AND ord BETWEEN ${target.ord - 2} AND ${target.ord + 2} ORDER BY ord`;
    // The heading and page where the shown excerpt starts (a passage can cross a heading or a page break).
    const at = excerptOffset(target.text, v.t);
    const page = target.page_start === null ? null : target.page_start + (target.page_offsets ?? []).filter((o) => at >= o).length;
    const heading = headingAt(target.text, at + 1, target.heading);
    const pageUrl = doc.kind === 'url' && page && doc.meta.pages ? (doc.meta.pages[page - 1]?.url ?? doc.url) : doc.url;
    return {
      document: { id: doc.id, title: doc.title, kind: doc.kind, pageCount: doc.page_count, hasOriginal: !!doc.storage_key && doc.kind === 'pdf', url: pageUrl },
      target: { chunkId: String(target.id), page, pageEnd: target.page_end, heading, excerpt: v.t, highlight: v.h },
      sections: around.map((c) => ({ chunkId: String(c.id), heading: c.heading, page: c.page_start, text: cleanDisplay(c.text), target: c.id === target.id })),
    };
  });

  /** The original PDF, with HTTP Range support so pdf.js fetches only the pages it shows. */
  app.get('/v1/source/:token/file', { schema: { hide: true } }, async (req, reply) => {
    const { doc } = await viewerData((req.params as { token: string }).token);
    if (!doc.storage_key || doc.kind !== 'pdf') throw new HttpError(404, 'The original file is not kept for this document.', 'no_original');
    return streamOriginal(ctx, req, reply, doc.storage_key, false, 'application/pdf');
  });
}

/** Streams a stored object, honouring a single byte range. */
export async function streamOriginal(ctx: AppContext, req: FastifyRequest, reply: FastifyReply, key: string, gzipped: boolean, contentType: string): Promise<FastifyReply> {
  const head = await ctx.store.head(key);
  if (!head) throw new HttpError(404, 'The original file is missing.', 'missing');
  reply.header('content-type', contentType);
  reply.header('cache-control', 'private, max-age=3600');
  if (gzipped) {
    const { body } = await ctx.store.get(key);
    return reply.send((body as Readable).pipe(createGunzip()));
  }
  reply.header('accept-ranges', 'bytes');
  const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ''));
  if (range) {
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), head.size - 1) : head.size - 1;
    if (start >= head.size || start > end) {
      reply.code(416).header('content-range', `bytes */${head.size}`);
      return reply.send();
    }
    const { body } = await ctx.store.get(key, { start, end });
    reply.code(206).header('content-range', `bytes ${start}-${end}/${head.size}`).header('content-length', String(end - start + 1));
    return reply.send(body);
  }
  const { body } = await ctx.store.get(key);
  reply.header('content-length', String(head.size));
  return reply.send(body);
}

export type { BotSettings };
