import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Type } from '@sinclair/typebox';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type PgBoss from 'pg-boss';
import { toVector } from '@sutra/db';
import { normalizeQuestion } from '@sutra/engine';
import { LIMITS } from '@sutra/engine/extract/index';
import { SWATCH_IDS } from '@sutra/shared';
import { config } from '../config';
import type { AppContext } from '../context';
import { enqueueIngest } from '../jobs';
import { limits } from '../lib/ratelimit';
import { randomToken, sha256Buf } from '../lib/security';
import { addDocumentFromPath, bumpBot, softDeleteDocument } from '../services/files';
import { assertNotPaused, assertServerApi } from '../services/billing/enforce';
import { HttpError, isUuid } from './util';

/** Server-to-server API: everything here needs a secret key and is scoped to that key's workspace. */
async function secretWorkspace(ctx: AppContext, req: FastifyRequest): Promise<string> {
  const auth = req.headers.authorization ?? '';
  if (!auth.startsWith('Bearer sk_')) throw new HttpError(401, 'Send a secret key: "Authorization: Bearer sk_live_…".', 'missing_key');
  const [k] = await ctx.sql<{ id: string; workspace_id: string }[]>`
    SELECT id, workspace_id FROM secret_keys WHERE key_hash = ${sha256Buf(auth.slice(7).trim())} AND revoked_at IS NULL`;
  if (!k) throw new HttpError(401, 'This secret key is not valid.', 'invalid_key');
  if (limits.secretKey.take(`sk:${k.id}`)) throw new HttpError(429, 'Too many requests for this key. Slow down a little.', 'rate_limited');
  void ctx.sql`UPDATE secret_keys SET last_used_at = now() WHERE id = ${k.id} AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`.catch(() => undefined);
  await assertServerApi(ctx, k.workspace_id);
  return k.workspace_id;
}

async function botIn(ctx: AppContext, workspaceId: string, botId: unknown): Promise<string> {
  if (typeof botId !== 'string' || !isUuid(botId)) throw new HttpError(400, 'Pass "botId".', 'bot_required');
  const [b] = await ctx.sql<{ id: string }[]>`SELECT id FROM bots WHERE id = ${botId} AND workspace_id = ${workspaceId}`;
  if (!b) throw new HttpError(404, 'That bot is not in this workspace.', 'not_found');
  return b.id;
}

const BotQuery = Type.Object({ botId: Type.String({ format: 'uuid' }) });
const IdParam = Type.Object({ id: Type.String({ format: 'uuid' }) });
const secured = [{ secretKey: [] as string[] }];

export async function restRoutes(app: FastifyInstance, ctx: AppContext, boss: PgBoss): Promise<void> {
  const { sql, store } = ctx;

  app.get('/v1/bots', { schema: { tags: ['bots'], summary: 'List the bots in your workspace', security: secured } }, async (req) => {
    const ws = await secretWorkspace(ctx, req);
    return sql`SELECT id, name, slug, publishable_key AS "publishableKey", allowed_domains AS "allowedDomains", created_at AS "createdAt" FROM bots WHERE workspace_id = ${ws} ORDER BY created_at`;
  });

  app.get('/v1/documents', { schema: { tags: ['documents'], summary: 'List a bot’s documents', querystring: BotQuery, security: secured } }, async (req) => {
    const ws = await secretWorkspace(ctx, req);
    const botId = await botIn(ctx, ws, (req.query as { botId: string }).botId);
    return sql`
      SELECT d.id, d.title, d.category_id AS "categoryId", d.original_name AS "originalName", d.source_url AS "sourceUrl", d.is_library AS "isLibrary",
             f.kind, f.status, f.stage, f.page_count AS "pageCount", f.chunk_count AS "chunks", f.size_bytes AS "sizeBytes", f.error, d.created_at AS "createdAt"
      FROM documents d JOIN files f ON f.id = d.file_id
      WHERE d.bot_id = ${botId} AND d.deleted_at IS NULL ORDER BY d.created_at DESC`;
  });

  app.get('/v1/documents/:id', { schema: { tags: ['documents'], summary: 'One document and its reading progress', params: IdParam, security: secured } }, async (req) => {
    const ws = await secretWorkspace(ctx, req);
    const [d] = await sql`
      SELECT d.id, d.title, d.bot_id AS "botId", f.kind, f.status, f.stage, f.progress, f.page_count AS "pageCount", f.chunk_count AS "chunks", f.error
      FROM documents d JOIN files f ON f.id = d.file_id
      WHERE d.id = ${(req.params as { id: string }).id} AND d.workspace_id = ${ws} AND d.deleted_at IS NULL`;
    if (!d) throw new HttpError(404, 'Document not found.', 'not_found');
    return d;
  });

  app.post(
    '/v1/documents',
    {
      schema: {
        tags: ['documents'],
        summary: 'Upload a document (multipart/form-data)',
        description: 'Fields: `botId` (required), `categoryId`, `title`, then `file`. PDF, DOCX, TXT, Markdown, HTML, CSV or XLSX, up to 200 MB. Send the fields before the file.',
        consumes: ['multipart/form-data'],
        security: secured,
      },
    },
    async (req) => {
      const ws = await secretWorkspace(ctx, req);
      await assertNotPaused(ctx, ws);
      const part = await req.file({ limits: { fileSize: LIMITS.maxFileBytes, files: 1 } });
      if (!part) throw new HttpError(400, 'Attach a file in the "file" field.');
      const fields = part.fields as Record<string, { value?: unknown } | undefined>;
      const botId = await botIn(ctx, ws, fields.botId?.value);
      const cat = typeof fields.categoryId?.value === 'string' && isUuid(fields.categoryId.value) ? fields.categoryId.value : null;
      if (cat) {
        const [c] = await sql`SELECT 1 FROM categories WHERE id = ${cat} AND bot_id = ${botId} AND deleted_at IS NULL`;
        if (!c) throw new HttpError(400, 'That category does not belong to this bot.');
      }
      const dir = join(config.tmpDir, 'uploads');
      await mkdir(dir, { recursive: true });
      const tmp = join(dir, randomToken(12));
      try {
        await pipeline(part.file, createWriteStream(tmp));
        if (part.file.truncated) throw new HttpError(413, 'This file is larger than 200 MB, the limit per file.');
        const filename = part.filename || 'document';
        const title = (typeof fields.title?.value === 'string' && fields.title.value.trim().slice(0, 200)) || filename.replace(/\.[a-z0-9]+$/i, '');
        const res = await addDocumentFromPath(sql, store, { workspaceId: ws, botId, categoryId: cat, localPath: tmp, filename, title });
        if (res.requeued || (res.status !== 'ready' && !res.duplicate)) await enqueueIngest(boss, res.fileId);
        return { id: res.documentId, status: res.duplicate ? 'duplicate' : res.status, kind: res.kind, reusedFile: res.reusedFile };
      } finally {
        await rm(tmp, { force: true });
      }
    },
  );

  app.delete('/v1/documents/:id', { schema: { tags: ['documents'], summary: 'Delete a document', params: IdParam, security: secured } }, async (req) => {
    const ws = await secretWorkspace(ctx, req);
    if (!(await softDeleteDocument(sql, ws, (req.params as { id: string }).id))) throw new HttpError(404, 'Document not found.', 'not_found');
    return { ok: true };
  });

  app.get('/v1/categories', { schema: { tags: ['categories'], summary: 'List a bot’s categories', querystring: BotQuery, security: secured } }, async (req) => {
    const ws = await secretWorkspace(ctx, req);
    const botId = await botIn(ctx, ws, (req.query as { botId: string }).botId);
    return sql`SELECT id, name, description, swatch, position FROM categories WHERE bot_id = ${botId} AND deleted_at IS NULL ORDER BY position, created_at`;
  });

  app.post(
    '/v1/categories',
    {
      schema: {
        tags: ['categories'],
        summary: 'Create a category',
        body: Type.Object({ botId: Type.String({ format: 'uuid' }), name: Type.String({ minLength: 1, maxLength: 50 }), description: Type.Optional(Type.String({ maxLength: 200 })), swatch: Type.Optional(Type.String()) }),
        security: secured,
      },
    },
    async (req) => {
      const ws = await secretWorkspace(ctx, req);
      const body = req.body as { botId: string; name: string; description?: string; swatch?: string };
      const botId = await botIn(ctx, ws, body.botId);
      const swatch = body.swatch && SWATCH_IDS.includes(body.swatch) ? body.swatch : SWATCH_IDS[0]!;
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO categories (workspace_id, bot_id, name, description, swatch, position)
        VALUES (${ws}, ${botId}, ${body.name.trim()}, ${body.description?.trim() ?? ''}, ${swatch}, (SELECT coalesce(max(position), -1) + 1 FROM categories WHERE bot_id = ${botId}))
        RETURNING id`;
      return { id: row!.id };
    },
  );

  app.delete('/v1/categories/:id', { schema: { tags: ['categories'], summary: 'Delete a category (its documents stay)', params: IdParam, security: secured } }, async (req) => {
    const ws = await secretWorkspace(ctx, req);
    const rows = await sql<{ bot_id: string }[]>`UPDATE categories SET deleted_at = now() WHERE id = ${(req.params as { id: string }).id} AND workspace_id = ${ws} AND deleted_at IS NULL RETURNING bot_id`;
    if (!rows[0]) throw new HttpError(404, 'Category not found.', 'not_found');
    await bumpBot(sql, rows[0].bot_id);
    return { ok: true };
  });

  app.get('/v1/faqs', { schema: { tags: ['faqs'], summary: 'List a bot’s FAQs', querystring: BotQuery, security: secured } }, async (req) => {
    const ws = await secretWorkspace(ctx, req);
    const botId = await botIn(ctx, ws, (req.query as { botId: string }).botId);
    return sql`SELECT id, question, answer, category_id AS "categoryId", origin FROM faqs WHERE bot_id = ${botId} AND deleted_at IS NULL ORDER BY created_at DESC`;
  });

  app.post(
    '/v1/faqs',
    {
      schema: {
        tags: ['faqs'],
        summary: 'Add an FAQ (used before searching documents)',
        body: Type.Object({ botId: Type.String({ format: 'uuid' }), question: Type.String({ minLength: 3, maxLength: 300 }), answer: Type.String({ minLength: 1, maxLength: 4000 }), categoryId: Type.Optional(Type.String({ format: 'uuid' })) }),
        security: secured,
      },
    },
    async (req) => {
      const ws = await secretWorkspace(ctx, req);
      const body = req.body as { botId: string; question: string; answer: string; categoryId?: string };
      const botId = await botIn(ctx, ws, body.botId);
      if (body.categoryId) {
        const [c] = await sql`SELECT 1 FROM categories WHERE id = ${body.categoryId} AND bot_id = ${botId} AND deleted_at IS NULL`;
        if (!c) throw new HttpError(400, 'That category does not belong to this assistant.', 'bad_category');
      }
      const q = body.question.trim();
      const vec = ctx.models.ready('embed') ? (await ctx.models.embed([q], 'query'))[0] : undefined;
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO faqs (workspace_id, bot_id, category_id, question, answer, origin, question_norm, embedding)
        VALUES (${ws}, ${botId}, ${body.categoryId ?? null}, ${q}, ${body.answer.trim()}, 'api', ${normalizeQuestion(q)}, ${vec ? toVector(vec) : null})
        RETURNING id`;
      await bumpBot(sql, botId);
      return { id: row!.id };
    },
  );

  app.delete('/v1/faqs/:id', { schema: { tags: ['faqs'], summary: 'Delete an FAQ', params: IdParam, security: secured } }, async (req) => {
    const ws = await secretWorkspace(ctx, req);
    const rows = await sql<{ bot_id: string }[]>`UPDATE faqs SET deleted_at = now() WHERE id = ${(req.params as { id: string }).id} AND workspace_id = ${ws} AND deleted_at IS NULL RETURNING bot_id`;
    if (!rows[0]) throw new HttpError(404, 'FAQ not found.', 'not_found');
    await bumpBot(sql, rows[0].bot_id);
    return { ok: true };
  });
}
