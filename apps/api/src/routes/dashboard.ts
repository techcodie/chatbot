import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import type PgBoss from 'pg-boss';
import { toVector } from '@sutra/db';
import { cleanDisplay, normalizeQuestion, splitSentences } from '@sutra/engine';
import { crawlSite, ExtractError, LIMITS } from '@sutra/engine/extract/index';
import { isThemePresetId, SWATCH_IDS, type AskRequest, type QuickButton, type VoiceLang } from '@sutra/shared';
import { config } from '../config';
import type { AppContext } from '../context';
import type { EventHub } from '../events';
import { enqueueIngest } from '../jobs';
import { newSecretKey, normalizeDomain, randomToken, sha256Buf } from '../lib/security';
import { ask } from '../services/ask';
import { createBot, readSettings, styleFields, type BotSettings } from '../services/bots';
import { addDocumentFromPath, bumpBot, restoreDocument, softDeleteDocument, workspaceUsage } from '../services/files';
import { addLibraryToBot } from '../services/library';
import { assertCanAddAssistant, assertNotPaused, assertPlaygroundRoom, assertRestoreRoom, assertTrialWebsites } from '../services/billing/enforce';
import { billingOn } from '../services/billing/mode';
import { planStorage } from '../services/billing/view';
import { forgetPublishableKey } from './v1';
import { HttpError, isUuid, ownedBot, requireCsrf, requireUser } from './util';

interface DocRow {
  id: string;
  title: string;
  category_id: string | null;
  original_name: string | null;
  source_url: string | null;
  is_library: boolean;
  created_at: Date;
  file_id: string;
  kind: string;
  status: string;
  stage: string | null;
  progress: Record<string, unknown>;
  error: string | null;
  size_bytes: number;
  stored_bytes: number;
  page_count: number | null;
  chunk_count: number;
  text_bytes: number;
  search_bytes: number;
  thumb_bytes: number;
  has_thumb: boolean;
  has_original: boolean;
  gzipped: boolean;
  meta: Record<string, unknown>;
  shared_count: number;
}

function docOut(d: DocRow) {
  return {
    id: d.id,
    title: d.title,
    categoryId: d.category_id,
    originalName: d.original_name,
    sourceUrl: d.source_url,
    isLibrary: d.is_library,
    createdAt: d.created_at,
    fileId: d.file_id,
    kind: d.kind,
    status: d.status,
    stage: d.stage,
    progress: d.progress,
    error: d.error,
    sizeBytes: d.size_bytes,
    storedBytes: d.stored_bytes,
    pageCount: d.page_count,
    chunks: d.chunk_count,
    textBytes: d.text_bytes,
    searchBytes: d.search_bytes,
    thumbBytes: d.thumb_bytes,
    hasThumb: d.has_thumb,
    hasOriginal: d.has_original,
    gzipped: d.gzipped,
    changed: (d.meta.changed as { changed: number; unchanged: number } | undefined) ?? null,
    ocrPages: (d.meta.ocrPages as number | undefined) ?? 0,
    sharedWith: Math.max(0, d.shared_count - 1),
  };
}

const DOC_SELECT = `
  SELECT d.id, d.title, d.category_id, d.original_name, d.source_url, d.is_library, d.created_at, d.file_id,
         f.kind, f.status, f.stage, f.progress, f.error, f.size_bytes, f.stored_bytes, f.page_count, f.chunk_count,
         f.text_bytes, f.search_bytes, f.thumb_bytes, f.thumb_key IS NOT NULL AS has_thumb, f.storage_key IS NOT NULL AS has_original,
         f.gzipped, f.meta,
         (SELECT count(*) FROM documents d2 WHERE d2.file_id = d.file_id AND d2.deleted_at IS NULL)::int AS shared_count
  FROM documents d JOIN files f ON f.id = d.file_id`;

function cleanStr(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function hexColor(v: unknown, fallback: string): string {
  return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : fallback;
}

/** Validates a settings patch against the current settings. */
function mergeSettings(cur: BotSettings, patch: Partial<BotSettings>): BotSettings {
  const next: BotSettings = structuredClone(cur);
  if (patch.appearance) {
    const a = patch.appearance;
    if (a.preset !== undefined && isThemePresetId(a.preset)) next.appearance.preset = a.preset;
    if (a.accent !== undefined) next.appearance.accent = hexColor(a.accent, next.appearance.accent);
    if (a.mode === 'dark' || a.mode === 'light') next.appearance.mode = a.mode;
    if (a.botName !== undefined) next.appearance.botName = cleanStr(a.botName, 40) || next.appearance.botName;
    if (a.welcome !== undefined) next.appearance.welcome = cleanStr(a.welcome, 160);
    if (a.logoUrl !== undefined) {
      const u = cleanStr(a.logoUrl ?? '', 500);
      next.appearance.logoUrl = /^https:\/\/|^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(u) && u.length < 200_000 ? u : null;
    }
    if (a.position === 'left' || a.position === 'right') next.appearance.position = a.position;
    Object.assign(next.appearance, styleFields(a, next.appearance));
  }
  if (patch.voice) {
    const v = patch.voice;
    if (v.lang && (['en-IN', 'en-US', 'en-GB'] as VoiceLang[]).includes(v.lang)) next.voice.lang = v.lang;
    if (typeof v.handsFree === 'boolean') next.voice.handsFree = v.handsFree;
    if (typeof v.enabled === 'boolean') next.voice.enabled = v.enabled;
    if (v.engine === 'auto' || v.engine === 'server') next.voice.engine = v.engine;
  }
  if (patch.contact) {
    const c = patch.contact;
    if (typeof c.enabled === 'boolean') next.contact.enabled = c.enabled;
    if (c.prompt !== undefined) next.contact.prompt = cleanStr(c.prompt, 200);
    if (c.notifyEmail !== undefined) {
      const e = cleanStr(c.notifyEmail, 200);
      next.contact.notifyEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e : '';
    }
  }
  if (Array.isArray(patch.quickButtons)) {
    next.quickButtons = patch.quickButtons
      .slice(0, 6)
      .map((b: QuickButton) => ({
        id: cleanStr(b.id, 40) || randomToken(6),
        label: cleanStr(b.label, 32),
        action: (['answer', 'link', 'handoff'] as const).includes(b.action) ? b.action : 'answer',
        value: cleanStr(b.value, 300),
      }))
      .filter((b) => b.label && (b.action === 'handoff' || b.value) && (b.action !== 'link' || /^https?:\/\//.test(b.value)));
  }
  if (Array.isArray(patch.suggestions)) next.suggestions = patch.suggestions.map((s) => cleanStr(s, 120)).filter(Boolean).slice(0, 8);
  if (typeof patch.synonyms === 'string') next.synonyms = patch.synonyms.slice(0, 5000);
  return next;
}

export async function dashboardRoutes(app: FastifyInstance, ctx: AppContext, boss: PgBoss, hub: EventHub): Promise<void> {
  const { sql, store, models } = ctx;

  // ------------------------------------------------------------------ bots
  app.get('/api/bots', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const bots = await sql<{ id: string; name: string; slug: string; publishable_key: string; allowed_domains: string[]; settings: unknown; created_at: Date }[]>`
      SELECT id, name, slug, publishable_key, allowed_domains, settings, created_at FROM bots WHERE workspace_id = ${user.workspaceId} ORDER BY created_at`;
    return bots.map((b) => ({ id: b.id, name: b.name, slug: b.slug, publishableKey: b.publishable_key, allowedDomains: b.allowed_domains, settings: readSettings(b.name, b.settings), createdAt: b.created_at }));
  });

  app.post('/api/bots', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const body = req.body as { name?: string; includeLibrary?: boolean; allowedDomains?: string[] };
    const name = cleanStr(body.name, 60) || 'My assistant';
    const domains = (body.allowedDomains ?? []).map(normalizeDomain).filter((d) => /^[a-z0-9*.-]+(:\d+)?$/.test(d)).slice(0, 20);
    await assertTrialWebsites(sql, user.workspaceId, domains);
    // In billing modes the count and the insert share one transaction under the assistants lock, so two requests
    // at once cannot both pass the plan's limit.
    const bot = billingOn()
      ? await sql.begin(async (tx) => {
          await assertCanAddAssistant(tx, user.workspaceId);
          return createBot(tx, user.workspaceId, name, domains);
        })
      : await createBot(sql, user.workspaceId, name, domains);
    if (body.includeLibrary) {
      const lib = await addLibraryToBot(sql, store, bot.id);
      for (const id of lib.toRead) await enqueueIngest(boss, id);
    }
    return bot;
  });

  app.get('/api/bots/:id', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    return { id: bot.id, name: bot.name, slug: bot.slug, publishableKey: bot.publishable_key, allowedDomains: bot.allowed_domains, settings: readSettings(bot.name, bot.settings), createdAt: bot.created_at };
  });

  app.patch('/api/bots/:id', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    const body = req.body as { name?: string; settings?: Partial<BotSettings>; allowedDomains?: string[] };
    const name = body.name !== undefined ? cleanStr(body.name, 60) || bot.name : bot.name;
    const cur = readSettings(bot.name, bot.settings);
    const next = body.settings ? mergeSettings(cur, body.settings) : cur;
    let domains = bot.allowed_domains;
    if (Array.isArray(body.allowedDomains)) {
      domains = [...new Set(body.allowedDomains.map(normalizeDomain).filter((d) => /^(\*\.)?[a-z0-9.-]+(:\d+)?$/.test(d)))].slice(0, 20);
      // Only the hosts being added are checked, so a trial keeps the websites it already has.
      await assertTrialWebsites(sql, user.workspaceId, domains.filter((d) => !bot.allowed_domains.includes(d)));
    }
    await sql`UPDATE bots SET name = ${name}, settings = ${sql.json(next as never)}, allowed_domains = ${domains}, updated_at = now() WHERE id = ${bot.id}`;
    forgetPublishableKey(bot.publishable_key);
    if (next.synonyms !== cur.synonyms) await bumpBot(sql, bot.id);
    return { ok: true, settings: next, allowedDomains: domains, name };
  });

  app.post('/api/bots/:id/rotate-key', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    const { newPublishableKey } = await import('../lib/security');
    const pk = newPublishableKey();
    await sql`UPDATE bots SET publishable_key = ${pk}, updated_at = now() WHERE id = ${bot.id}`;
    forgetPublishableKey(bot.publishable_key);
    return { publishableKey: pk };
  });

  app.post('/api/bots/:id/library', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    await assertNotPaused(ctx, user.workspaceId);
    const lib = await addLibraryToBot(sql, store, bot.id);
    for (const id of lib.toRead) await enqueueIngest(boss, id);
    return lib;
  });

  // ------------------------------------------------------------------ live events (SSE)
  app.get('/api/bots/:id/events', { schema: { hide: true } }, async (req, reply) => {
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    hub.stream(req, reply, 'bot', bot.id, { type: 'cache', data: { hello: true } });
  });

  // ------------------------------------------------------------------ documents
  app.get('/api/bots/:id/documents', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    const rows = await sql.unsafe<DocRow[]>(`${DOC_SELECT} WHERE d.bot_id = $1 AND d.deleted_at IS NULL ORDER BY d.created_at DESC`, [bot.id]);
    return rows.map(docOut);
  });

  app.post('/api/bots/:id/documents', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    await assertNotPaused(ctx, user.workspaceId);
    const part = await req.file({ limits: { fileSize: LIMITS.maxFileBytes, files: 1 } });
    if (!part) throw new HttpError(400, 'Choose a file to upload.');
    const fields = part.fields as Record<string, { value?: unknown } | undefined>;
    const categoryId = typeof fields.categoryId?.value === 'string' && isUuid(fields.categoryId.value) ? fields.categoryId.value : null;
    if (categoryId) {
      const [c] = await sql`SELECT 1 FROM categories WHERE id = ${categoryId} AND bot_id = ${bot.id}`;
      if (!c) throw new HttpError(400, 'That category does not belong to this assistant.');
    }
    const dir = join(config.tmpDir, 'uploads');
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, randomToken(12));
    try {
      await pipeline(part.file, createWriteStream(tmp));
      if (part.file.truncated) throw new HttpError(413, 'This file is larger than 200 MB, the limit per file.');
      const filename = part.filename || 'document';
      const title = cleanStr(fields.title?.value, 200) || filename.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim() || 'Document';
      const res = await addDocumentFromPath(sql, store, { workspaceId: user.workspaceId, botId: bot.id, categoryId, localPath: tmp, filename, title });
      if (res.requeued || (res.status !== 'ready' && !res.duplicate)) await enqueueIngest(boss, res.fileId);
      const rows = await sql.unsafe<DocRow[]>(`${DOC_SELECT} WHERE d.id = $1`, [res.documentId]);
      return { document: rows[0] ? docOut(rows[0]) : null, reusedFile: res.reusedFile, duplicate: res.duplicate };
    } finally {
      await rm(tmp, { force: true });
    }
  });

  app.post('/api/bots/:id/documents/url', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    await assertNotPaused(ctx, user.workspaceId);
    const body = req.body as { url?: string; categoryId?: string | null; maxPages?: number };
    const url = cleanStr(body.url, 500);
    const categoryId = body.categoryId && isUuid(body.categoryId) ? body.categoryId : null;
    const dir = join(config.tmpDir, 'crawl');
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, `${randomToken(12)}.jsonl`);
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 90_000);
      let result;
      try {
        result = await crawlSite(url, tmp, {
          maxPages: Math.min(Math.max(1, Number(body.maxPages) || 25), LIMITS.crawlMaxPages),
          allowPrivate: config.allowPrivateCrawl,
          signal: ctrl.signal,
          onPage: (n, u) => hub.emitBot(bot.id, { type: 'progress', data: { fileId: 'crawl', documentIds: [], status: 'processing', stage: 'crawl', page: n, totalPages: null, message: `Fetched page ${n}: ${u.slice(0, 80)}` } }),
        });
      } finally {
        clearTimeout(timer);
      }
      const res = await addDocumentFromPath(sql, store, {
        workspaceId: user.workspaceId,
        botId: bot.id,
        categoryId,
        localPath: tmp,
        filename: new URL(url).hostname,
        title: result.title.slice(0, 120),
        sourceUrl: url,
        kind: 'url',
        meta: { pages: result.pageList, title: result.title },
      });
      if (res.requeued || (res.status !== 'ready' && !res.duplicate)) await enqueueIngest(boss, res.fileId);
      return { documentId: res.documentId, pages: result.pages };
    } finally {
      await rm(tmp, { force: true });
    }
  });

  app.patch('/api/documents/:id', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    if (!isUuid(id)) throw new HttpError(404, 'Document not found.');
    const body = req.body as { title?: string; categoryId?: string | null };
    const [doc] = await sql<{ bot_id: string }[]>`SELECT bot_id FROM documents WHERE id = ${id} AND workspace_id = ${user.workspaceId} AND deleted_at IS NULL`;
    if (!doc) throw new HttpError(404, 'Document not found.');
    if (body.categoryId !== undefined) {
      const cat = body.categoryId && isUuid(body.categoryId) ? body.categoryId : null;
      if (cat) {
        const [c] = await sql`SELECT 1 FROM categories WHERE id = ${cat} AND bot_id = ${doc.bot_id} AND deleted_at IS NULL`;
        if (!c) throw new HttpError(400, 'That category does not belong to this assistant.');
      }
      await sql`UPDATE documents SET category_id = ${cat}, updated_at = now() WHERE id = ${id}`;
      await bumpBot(sql, doc.bot_id);
    }
    if (body.title !== undefined) {
      const t = cleanStr(body.title, 200);
      if (t) await sql`UPDATE documents SET title = ${t}, updated_at = now() WHERE id = ${id}`;
      await bumpBot(sql, doc.bot_id);
    }
    return { ok: true };
  });

  app.delete('/api/documents/:id', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    if (!isUuid(id) || !(await softDeleteDocument(sql, user.workspaceId, id))) throw new HttpError(404, 'Document not found.');
    return { ok: true, undoSeconds: 60 };
  });

  app.post('/api/documents/:id/restore', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    if (isUuid(id)) {
      await assertNotPaused(ctx, user.workspaceId);
      await assertRestoreRoom(sql, user.workspaceId, id);
    }
    if (!isUuid(id) || !(await restoreDocument(sql, user.workspaceId, id))) throw new HttpError(410, 'This document can no longer be restored.');
    return { ok: true };
  });

  app.get('/api/documents/:id/thumb', { schema: { hide: true } }, async (req, reply) => {
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    if (!isUuid(id)) throw new HttpError(404, 'Not found.');
    const [f] = await sql<{ thumb_key: string | null }[]>`
      SELECT f.thumb_key FROM documents d JOIN files f ON f.id = d.file_id WHERE d.id = ${id} AND d.workspace_id = ${user.workspaceId}`;
    if (!f?.thumb_key) throw new HttpError(404, 'No thumbnail yet.');
    const { body } = await store.get(f.thumb_key);
    reply.header('content-type', 'image/webp').header('cache-control', 'private, max-age=86400');
    return reply.send(body);
  });

  // ------------------------------------------------------------------ categories
  app.get('/api/bots/:id/categories', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    const rows = await sql<{ id: string; name: string; description: string; swatch: string; position: number; docs: number }[]>`
      SELECT c.id, c.name, c.description, c.swatch, c.position,
             (SELECT count(*) FROM documents d WHERE d.category_id = c.id AND d.deleted_at IS NULL)::int AS docs
      FROM categories c WHERE c.bot_id = ${bot.id} AND c.deleted_at IS NULL ORDER BY c.position, c.created_at`;
    return rows;
  });

  app.post('/api/bots/:id/categories', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    const body = req.body as { name?: string; description?: string; swatch?: string };
    const name = cleanStr(body.name, 50);
    if (!name) throw new HttpError(400, 'Give the category a name.');
    const swatch = body.swatch && SWATCH_IDS.includes(body.swatch) ? body.swatch : SWATCH_IDS[Math.floor(Math.random() * SWATCH_IDS.length)]!;
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO categories (workspace_id, bot_id, name, description, swatch, position)
      VALUES (${user.workspaceId}, ${bot.id}, ${name}, ${cleanStr(body.description, 200)}, ${swatch},
              (SELECT coalesce(max(position), -1) + 1 FROM categories WHERE bot_id = ${bot.id}))
      RETURNING id`;
    return { id: row!.id, name, swatch, description: cleanStr(body.description, 200), docs: 0 };
  });

  app.patch('/api/categories/:id', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    const body = req.body as { name?: string; description?: string; swatch?: string; position?: number };
    if (!isUuid(id)) throw new HttpError(404, 'Category not found.');
    const [c] = await sql<{ bot_id: string; name: string; description: string; swatch: string; position: number }[]>`
      SELECT bot_id, name, description, swatch, position FROM categories WHERE id = ${id} AND workspace_id = ${user.workspaceId}`;
    if (!c) throw new HttpError(404, 'Category not found.');
    await sql`
      UPDATE categories SET name = ${cleanStr(body.name, 50) || c.name},
        description = ${body.description !== undefined ? cleanStr(body.description, 200) : c.description},
        swatch = ${body.swatch && SWATCH_IDS.includes(body.swatch) ? body.swatch : c.swatch},
        position = ${Number.isInteger(body.position) ? Number(body.position) : c.position}
      WHERE id = ${id}`;
    await bumpBot(sql, c.bot_id);
    return { ok: true };
  });

  app.delete('/api/categories/:id', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    if (!isUuid(id)) throw new HttpError(404, 'Category not found.');
    const rows = await sql<{ bot_id: string }[]>`UPDATE categories SET deleted_at = now() WHERE id = ${id} AND workspace_id = ${user.workspaceId} AND deleted_at IS NULL RETURNING bot_id`;
    if (!rows[0]) throw new HttpError(404, 'Category not found.');
    // Its documents stay, without a category, until the category is restored.
    await bumpBot(sql, rows[0].bot_id);
    return { ok: true };
  });

  app.post('/api/categories/:id/restore', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    if (!isUuid(id)) throw new HttpError(404, 'Category not found.');
    const rows = await sql<{ bot_id: string }[]>`UPDATE categories SET deleted_at = NULL WHERE id = ${id} AND workspace_id = ${user.workspaceId} RETURNING bot_id`;
    if (rows[0]) await bumpBot(sql, rows[0].bot_id);
    return { ok: !!rows[0] };
  });

  // ------------------------------------------------------------------ FAQs
  /** A category id from the request, accepted only when it belongs to this bot. */
  async function botCategory(botId: string, v: unknown): Promise<string | null> {
    if (!v || typeof v !== 'string' || !isUuid(v)) return null;
    const [c] = await sql`SELECT 1 FROM categories WHERE id = ${v} AND bot_id = ${botId} AND deleted_at IS NULL`;
    if (!c) throw new HttpError(400, 'That category does not belong to this assistant.');
    return v;
  }

  async function embedQuestion(q: string): Promise<string | null> {
    if (!models.ready('embed')) return null;
    const [v] = await models.embed([q], 'query');
    return v ? toVector(v) : null;
  }

  app.get('/api/bots/:id/faqs', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    return sql<{ id: string; question: string; answer: string; category_id: string | null; origin: string; updated_at: Date }[]>`
      SELECT id, question, answer, category_id, origin, updated_at FROM faqs WHERE bot_id = ${bot.id} AND deleted_at IS NULL ORDER BY created_at DESC`;
  });

  app.post('/api/bots/:id/faqs', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    const body = req.body as { question?: string; answer?: string; categoryId?: string | null; origin?: string };
    const question = cleanStr(body.question, 300);
    const answer = cleanStr(body.answer, 4000);
    if (!question || !answer) throw new HttpError(400, 'Write both the question and the answer.');
    const cat = await botCategory(bot.id, body.categoryId);
    const origin = body.origin === 'gap' ? 'gap' : 'manual';
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO faqs (workspace_id, bot_id, category_id, question, answer, origin, question_norm, embedding)
      VALUES (${user.workspaceId}, ${bot.id}, ${cat}, ${question}, ${answer}, ${origin}, ${normalizeQuestion(question)}, ${await embedQuestion(question)})
      RETURNING id`;
    await bumpBot(sql, bot.id);
    return { id: row!.id, question, answer, category_id: cat, origin };
  });

  app.patch('/api/faqs/:id', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    if (!isUuid(id)) throw new HttpError(404, 'FAQ not found.');
    const body = req.body as { question?: string; answer?: string; categoryId?: string | null };
    const [f] = await sql<{ bot_id: string; question: string; answer: string; category_id: string | null }[]>`
      SELECT bot_id, question, answer, category_id FROM faqs WHERE id = ${id} AND workspace_id = ${user.workspaceId} AND deleted_at IS NULL`;
    if (!f) throw new HttpError(404, 'FAQ not found.');
    const question = cleanStr(body.question, 300) || f.question;
    const answer = cleanStr(body.answer, 4000) || f.answer;
    const cat = body.categoryId === undefined ? f.category_id : await botCategory(f.bot_id, body.categoryId);
    const emb = question !== f.question ? await embedQuestion(question) : undefined;
    if (emb !== undefined) {
      await sql`UPDATE faqs SET question = ${question}, answer = ${answer}, category_id = ${cat}, question_norm = ${normalizeQuestion(question)}, embedding = ${emb}, updated_at = now() WHERE id = ${id}`;
    } else {
      await sql`UPDATE faqs SET answer = ${answer}, category_id = ${cat}, updated_at = now() WHERE id = ${id}`;
    }
    await bumpBot(sql, f.bot_id);
    return { ok: true };
  });

  app.delete('/api/faqs/:id', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    if (!isUuid(id)) throw new HttpError(404, 'FAQ not found.');
    const rows = await sql<{ bot_id: string }[]>`UPDATE faqs SET deleted_at = now() WHERE id = ${id} AND workspace_id = ${user.workspaceId} AND deleted_at IS NULL RETURNING bot_id`;
    if (!rows[0]) throw new HttpError(404, 'FAQ not found.');
    await bumpBot(sql, rows[0].bot_id);
    return { ok: true };
  });

  app.post('/api/faqs/:id/restore', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    if (!isUuid(id)) throw new HttpError(404, 'FAQ not found.');
    const rows = await sql<{ bot_id: string }[]>`UPDATE faqs SET deleted_at = NULL WHERE id = ${id} AND workspace_id = ${user.workspaceId} RETURNING bot_id`;
    if (rows[0]) await bumpBot(sql, rows[0].bot_id);
    return { ok: !!rows[0] };
  });

  // ------------------------------------------------------------------ questions
  app.get('/api/bots/:id/questions', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    const filter = (req.query as { filter?: string }).filter ?? 'unanswered';
    const rows = await sql<{ id: number; text: string; outcome: string; confidence: number | null; via: string; feedback: number | null; resolved_at: Date | null; created_at: Date; answer: unknown; times: number }[]>`
      SELECT DISTINCT ON (q.norm) q.id, q.text, q.outcome, q.confidence, q.via, q.feedback, q.resolved_at, q.created_at, q.answer,
             count(*) OVER (PARTITION BY q.norm)::int AS times
      FROM questions q
      WHERE q.bot_id = ${bot.id} AND q.channel <> 'playground'
        AND (${filter} = 'all'
          OR (${filter} = 'unanswered' AND q.outcome = 'none' AND q.resolved_at IS NULL)
          OR (${filter} = 'disliked' AND q.feedback = -1 AND q.resolved_at IS NULL))
      ORDER BY q.norm, q.created_at DESC
      LIMIT 300`;
    return rows.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
  });

  app.post('/api/questions/:id/resolve', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const rows = await sql<{ bot_id: string }[]>`
      UPDATE questions q SET resolved_at = CASE WHEN resolved_at IS NULL THEN now() ELSE NULL END FROM bots b
      WHERE q.id = ${id} AND q.bot_id = b.id AND b.workspace_id = ${user.workspaceId}
      RETURNING q.bot_id`;
    return { ok: !!rows[0] };
  });

  /** Candidate passages for a disliked or unanswered question, so the owner can pick the right one. */
  app.get('/api/questions/:id/passages', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const [q] = await sql<{ text: string; bot_id: string }[]>`
      SELECT q.text, q.bot_id FROM questions q JOIN bots b ON b.id = q.bot_id WHERE q.id = ${id} AND b.workspace_id = ${user.workspaceId}`;
    if (!q) throw new HttpError(404, 'Question not found.');
    const res = await ask(ctx, { botId: q.bot_id, req: { question: q.text, trace: true }, channel: 'playground', conversationId: null, log: false });
    return { question: q.text, passages: res.trace?.passages ?? [] };
  });

  /** "Teach": the owner picks the right passage or writes the answer once; similar questions use it from then on. */
  app.post('/api/questions/:id/teach', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const body = req.body as { chunkId?: string; answer?: string };
    const [q] = await sql<{ text: string; bot_id: string }[]>`
      SELECT q.text, q.bot_id FROM questions q JOIN bots b ON b.id = q.bot_id WHERE q.id = ${id} AND b.workspace_id = ${user.workspaceId}`;
    if (!q) throw new HttpError(404, 'Question not found.');
    let answer = cleanStr(body.answer, 4000);
    let chunkId: number | null = null;
    if (!answer && body.chunkId && /^\d+$/.test(body.chunkId)) {
      const [c] = await sql<{ id: number; text: string }[]>`
        SELECT c.id, c.text FROM chunks c JOIN documents d ON d.file_id = c.file_id
        WHERE c.id = ${Number(body.chunkId)} AND d.bot_id = ${q.bot_id} AND d.deleted_at IS NULL LIMIT 1`;
      if (!c) throw new HttpError(400, 'That passage is not in this assistant’s documents.');
      chunkId = c.id;
      answer = splitSentences(cleanDisplay(c.text)).slice(0, 4).join(' ');
    }
    if (!answer) throw new HttpError(400, 'Pick a passage or write the answer.');
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO faqs (workspace_id, bot_id, question, answer, origin, chunk_id, question_norm, embedding)
      VALUES (${user.workspaceId}, ${q.bot_id}, ${q.text}, ${answer}, 'learned', ${chunkId}, ${normalizeQuestion(q.text)}, ${await embedQuestion(q.text)})
      RETURNING id`;
    await sql`UPDATE questions SET resolved_at = now() WHERE bot_id = ${q.bot_id} AND norm = ${normalizeQuestion(q.text)}`;
    await bumpBot(sql, q.bot_id);
    return { ok: true, faqId: row!.id };
  });

  // ------------------------------------------------------------------ playground ("Why this answer?")
  app.post('/api/bots/:id/ask', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    await assertNotPaused(ctx, user.workspaceId);
    await assertPlaygroundRoom(ctx, user.workspaceId, new Date());
    const body = req.body as AskRequest;
    const question = cleanStr(body.question, 500);
    if (!question) throw new HttpError(400, 'Type a question.');
    return ask(ctx, {
      botId: bot.id,
      req: { ...body, question, trace: true, categoryId: body.categoryId && isUuid(body.categoryId) ? body.categoryId : null },
      channel: 'playground',
      conversationId: null,
      log: true,
    });
  });

  // ------------------------------------------------------------------ overview
  app.get('/api/bots/:id/overview', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    const days = Math.min(90, Math.max(7, Number((req.query as { days?: string }).days) || 30));
    const series = await sql<{ day: string; total: number; answered: number }[]>`
      SELECT to_char(d.day, 'YYYY-MM-DD') AS day, coalesce(x.total, 0)::int AS total, coalesce(x.answered, 0)::int AS answered
      FROM generate_series((now() AT TIME ZONE 'Asia/Kolkata')::date - ${days - 1}::int, (now() AT TIME ZONE 'Asia/Kolkata')::date, interval '1 day') AS d(day)
      LEFT JOIN (
        SELECT (created_at AT TIME ZONE 'Asia/Kolkata')::date AS day, count(*) AS total,
               count(*) FILTER (WHERE outcome IN ('sure', 'partial', 'faq')) AS answered
        FROM questions WHERE bot_id = ${bot.id} AND channel <> 'playground' AND created_at > now() - make_interval(days => ${days + 1})
        GROUP BY 1
      ) x ON x.day = d.day::date
      ORDER BY d.day`;
    const [totals] = await sql<{ total: number; answered: number; sure: number; partial: number; none: number; faq: number; voice: number; liked: number; disliked: number }[]>`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE outcome IN ('sure', 'partial', 'faq'))::int AS answered,
             count(*) FILTER (WHERE outcome = 'sure')::int AS sure,
             count(*) FILTER (WHERE outcome = 'partial')::int AS partial,
             count(*) FILTER (WHERE outcome = 'none')::int AS none,
             count(*) FILTER (WHERE outcome = 'faq')::int AS faq,
             count(*) FILTER (WHERE via = 'voice')::int AS voice,
             count(*) FILTER (WHERE feedback = 1)::int AS liked,
             count(*) FILTER (WHERE feedback = -1)::int AS disliked
      FROM questions WHERE bot_id = ${bot.id} AND channel <> 'playground' AND created_at > now() - make_interval(days => ${days})`;
    const top = await sql<{ text: string; n: number; outcome: string }[]>`
      SELECT min(text) AS text, count(*)::int AS n, mode() WITHIN GROUP (ORDER BY outcome) AS outcome
      FROM questions WHERE bot_id = ${bot.id} AND channel <> 'playground' AND created_at > now() - make_interval(days => ${days})
      GROUP BY norm ORDER BY n DESC, max(created_at) DESC LIMIT 8`;
    const [docs] = await sql<{ n: number; processing: number }[]>`
      SELECT count(*)::int AS n, count(*) FILTER (WHERE f.status IN ('queued', 'processing'))::int AS processing
      FROM documents d JOIN files f ON f.id = d.file_id WHERE d.bot_id = ${bot.id} AND d.deleted_at IS NULL`;
    const [leads] = await sql<{ open: number }[]>`SELECT count(*) FILTER (WHERE status = 'open')::int AS open FROM leads WHERE bot_id = ${bot.id}`;
    return { days, series, totals, top, documents: docs, leads, storage: await workspaceUsage(sql, user.workspaceId) };
  });

  app.get('/api/storage', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const base = await workspaceUsage(sql, user.workspaceId);
    const plan = billingOn() ? await planStorage(sql, user.workspaceId, new Date()) : null;
    return plan ? { ...base, plan } : base;
  });

  // ------------------------------------------------------------------ header search
  app.get('/api/search', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const q = cleanStr((req.query as { q?: string }).q, 100);
    if (q.length < 2) return { documents: [], faqs: [], questions: [] };
    const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    const norm = normalizeQuestion(q);
    const [documents, faqs, questions] = await Promise.all([
      sql<{ id: string; title: string; bot_id: string; kind: string }[]>`
        SELECT d.id, d.title, d.bot_id, f.kind FROM documents d JOIN files f ON f.id = d.file_id
        WHERE d.workspace_id = ${user.workspaceId} AND d.deleted_at IS NULL AND (d.title ILIKE ${like} OR d.original_name ILIKE ${like})
        ORDER BY d.created_at DESC LIMIT 6`,
      sql<{ id: string; question: string; bot_id: string }[]>`
        SELECT id, question, bot_id FROM faqs WHERE workspace_id = ${user.workspaceId} AND deleted_at IS NULL
          AND (question ILIKE ${like} OR answer ILIKE ${like} OR question_norm % ${norm})
        ORDER BY similarity(question_norm, ${norm}) DESC LIMIT 6`,
      sql<{ id: number; text: string; bot_id: string; outcome: string }[]>`
        SELECT DISTINCT ON (q.norm) q.id, q.text, q.bot_id, q.outcome FROM questions q JOIN bots b ON b.id = q.bot_id
        WHERE b.workspace_id = ${user.workspaceId} AND (q.norm ILIKE ${like} OR q.norm % ${norm})
        ORDER BY q.norm, q.created_at DESC LIMIT 6`,
    ]);
    return { documents, faqs, questions };
  });

  // ------------------------------------------------------------------ secret keys
  app.get('/api/keys', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    return sql<{ id: string; name: string; prefix: string; created_at: Date; last_used_at: Date | null }[]>`
      SELECT id, name, prefix, created_at, last_used_at FROM secret_keys WHERE workspace_id = ${user.workspaceId} AND revoked_at IS NULL ORDER BY created_at DESC`;
  });

  app.post('/api/keys', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const name = cleanStr((req.body as { name?: string }).name, 60) || 'Server key';
    const [{ n } = { n: 0 }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM secret_keys WHERE workspace_id = ${user.workspaceId} AND revoked_at IS NULL`;
    if (n >= 10) throw new HttpError(400, 'You already have 10 active keys. Revoke one first.');
    const key = newSecretKey();
    const prefix = key.slice(0, 12);
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO secret_keys (workspace_id, name, prefix, key_hash) VALUES (${user.workspaceId}, ${name}, ${prefix}, ${sha256Buf(key)}) RETURNING id`;
    // The full key is returned exactly once and never stored.
    return { id: row!.id, name, prefix, key };
  });

  app.delete('/api/keys/:id', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    if (!isUuid(id)) throw new HttpError(404, 'Key not found.');
    await sql`UPDATE secret_keys SET revoked_at = now() WHERE id = ${id} AND workspace_id = ${user.workspaceId}`;
    return { ok: true };
  });

  // ------------------------------------------------------------------ workspace settings
  app.patch('/api/workspace', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const body = req.body as { name?: string; retentionDays?: number };
    const name = cleanStr(body.name, 80);
    const days = Number(body.retentionDays);
    if (name) await sql`UPDATE workspaces SET name = ${name} WHERE id = ${user.workspaceId}`;
    if (Number.isInteger(days) && days >= 1 && days <= 3650) await sql`UPDATE workspaces SET retention_days = ${days} WHERE id = ${user.workspaceId}`;
    return { ok: true };
  });

  app.get('/api/system', { schema: { hide: true } }, async (req) => {
    requireUser(req);
    const events = await sql<{ kind: string; detail: string; created_at: Date }[]>`SELECT kind, detail, created_at FROM system_events ORDER BY id DESC LIMIT 5`;
    return { models: models.statuses().map((m) => ({ job: m.job, state: m.state })), events };
  });

  void ExtractError;
}
