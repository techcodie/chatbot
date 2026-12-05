import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type PgBoss from 'pg-boss';
import type { Sql } from '@sutra/db';
import { ExtractError, LIMITS } from '@sutra/engine/extract/index';
import { downloadWithSha256 } from '@sutra/storage';
import { config } from '../config';
import type { AppContext } from '../context';
import { enqueueIngest } from '../jobs';
import type { SessionUser } from '../lib/auth';
import { randomToken } from '../lib/security';
import { assertNotPaused, maxFileBytesFor, tooLargeError } from '../services/billing/enforce';
import { billingOn } from '../services/billing/mode';
import { addDocumentFromPath, assertRoom, saveSpace, saveSpaceInfo, softDeleteDocument, workspaceUsage } from '../services/files';
import { HttpError, isUuid, ownedBot, requireCsrf, requireUser } from './util';

/**
 * Resumable uploads: the browser sends large files straight to object storage in parts (S3
 * multipart with presigned URLs), then asks us to finish. Finishing hashes the assembled object,
 * checks its type by its first bytes and hands it to the same code as a normal upload
 * (services/files.ts), which stores it once per workspace and creates the document.
 *
 * Also "Save space": keep a document's text and delete its original file.
 */

/** S3's smallest part: a dropped connection costs at most a few megabytes of re-sending. */
const MIN_PART = 5 * 1024 * 1024;
/** Unfinished uploads one workspace may have at a time (they are cleaned up after 24 hours). */
const MAX_OPEN = 10;
/** Presigned part URLs live this long; the browser asks for fresh ones when a pause outlasts them. */
const URL_TTL_SECONDS = 3600;
const MAX_URLS_PER_CALL = 50;
/** Extensions the readers understand; a file without an extension is judged by its first bytes. */
const KNOWN_EXT = new Set(['pdf', 'docx', 'xlsx', 'txt', 'text', 'md', 'markdown', 'csv', 'tsv', 'html', 'htm']);

interface UploadRow {
  id: string;
  workspace_id: string;
  bot_id: string;
  category_id: string | null;
  replace_document_id: string | null;
  filename: string;
  size_bytes: number;
  part_size: number;
  s3_upload_id: string | null;
  tmp_key: string;
  status: string;
  last_modified: number | null;
  document_id: string | null;
  error: string | null;
  created_at: Date;
  updated_at: Date;
}

const partCount = (u: Pick<UploadRow, 'size_bytes' | 'part_size'>) => Math.max(1, Math.ceil(u.size_bytes / u.part_size));
const partBytes = (u: Pick<UploadRow, 'size_bytes' | 'part_size'>, n: number) => (n < partCount(u) ? u.part_size : u.size_bytes - (partCount(u) - 1) * u.part_size);

function uploadOut(u: UploadRow) {
  return {
    uploadId: u.id,
    botId: u.bot_id,
    filename: u.filename,
    size: u.size_bytes,
    lastModified: u.last_modified,
    partSize: u.part_size,
    partCount: partCount(u),
    status: u.status,
    documentId: u.document_id,
    error: u.error,
    createdAt: u.created_at,
    updatedAt: u.updated_at,
  };
}

function typeAllowed(filename: string): boolean {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  const dot = base.lastIndexOf('.');
  return dot <= 0 || KNOWN_EXT.has(base.slice(dot + 1).toLowerCase());
}

function titleFrom(filename: string): string {
  return filename.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim().slice(0, 200) || 'Document';
}

function isNoSuchUpload(err: unknown): boolean {
  const e = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } } | null;
  return !!e && (e.name === 'NoSuchUpload' || e.Code === 'NoSuchUpload' || e.$metadata?.httpStatusCode === 404);
}

/** Loads an upload only if it belongs to the signed-in workspace. */
async function ownedUpload(sql: Sql, user: SessionUser, id: string): Promise<UploadRow> {
  if (!isUuid(id)) throw new HttpError(404, 'That upload was not found.', 'not_found');
  const [u] = await sql<UploadRow[]>`SELECT * FROM uploads WHERE id = ${id} AND workspace_id = ${user.workspaceId}`;
  if (!u) throw new HttpError(404, 'That upload was not found.', 'not_found');
  return u;
}

/** The error for an upload that can no longer take parts or be finished. */
function closed(u: UploadRow): HttpError {
  if (u.status === 'failed') return new HttpError(409, u.error ?? 'This file could not be used.', 'failed');
  if (u.status === 'done') return new HttpError(409, 'This upload is finished already.', 'done');
  return new HttpError(410, 'This upload was cancelled or has expired. Choose the file again to start over.', 'expired');
}

export async function uploadRoutes(app: FastifyInstance, ctx: AppContext, boss: PgBoss): Promise<void> {
  const { sql, store, log } = ctx;

  /**
   * Each lock keeps one connection while fn() works with the rest of the pool, so locks may hold at most a third
   * of it: with every connection held by a lock, no fn() could ever run. Further finishes wait their turn here.
   */
  const lockSlots = (() => {
    let free = Math.max(1, Math.floor(sql.options.max / 3));
    const waiting: (() => void)[] = [];
    return {
      take: (): Promise<void> => {
        if (free > 0) {
          free--;
          return Promise.resolve();
        }
        return new Promise<void>((resolve) => waiting.push(resolve));
      },
      give: (): void => {
        const next = waiting.shift();
        if (next) next();
        else free++;
      },
    };
  })();

  /**
   * One request at a time may finish or cancel an upload. A session advisory lock is released by
   * Postgres if this process dies mid-way, so the upload stays "uploading" and can be finished again
   * (or is cleaned up by housekeeping after 24 hours).
   */
  async function withUploadLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    await lockSlots.take();
    try {
      const conn = await sql.reserve();
      try {
        const [l] = await conn<{ ok: boolean }[]>`SELECT pg_try_advisory_lock(hashtext(${`upload:${id}`})) AS ok`;
        if (!l?.ok) throw new HttpError(409, 'This upload is being finished. Try again in a moment.', 'busy');
        try {
          return await fn();
        } finally {
          await conn`SELECT pg_advisory_unlock(hashtext(${`upload:${id}`}))`;
        }
      } finally {
        conn.release();
      }
    } finally {
      lockSlots.give();
    }
  }

  /** The parts already in storage that have the size we expect (others are sent again). */
  async function finishedParts(u: UploadRow): Promise<{ partNumber: number; size: number; etag: string }[]> {
    if (!u.s3_upload_id) return Array.from({ length: partCount(u) }, (_, i) => ({ partNumber: i + 1, size: partBytes(u, i + 1), etag: '' }));
    try {
      const parts = await store.listParts(u.tmp_key, u.s3_upload_id);
      return parts.filter((p) => p.partNumber >= 1 && p.partNumber <= partCount(u) && p.size === partBytes(u, p.partNumber));
    } catch (err) {
      if (!isNoSuchUpload(err)) throw err;
      // Storage no longer knows this upload (cleaned up, or storage was reset).
      await sql`UPDATE uploads SET status = 'expired', updated_at = now() WHERE id = ${u.id} AND status = 'uploading'`;
      throw closed({ ...u, status: 'expired' });
    }
  }

  // ------------------------------------------------------------------ start
  app.post('/api/bots/:id/uploads', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    await assertNotPaused(ctx, user.workspaceId);
    const body = (req.body ?? {}) as { filename?: unknown; size?: unknown; lastModified?: unknown; categoryId?: unknown; replaceDocumentId?: unknown };
    const filename = typeof body.filename === 'string' ? body.filename.trim().slice(0, 255) : '';
    if (!filename) throw new HttpError(400, 'The file needs a name.', 'invalid');
    const size = Number(body.size);
    if (!Number.isSafeInteger(size) || size <= 0) throw new HttpError(400, 'This file is empty.', 'empty');
    if (size > LIMITS.maxFileBytes) throw new HttpError(413, 'This file is larger than 200 MB, the limit per file.', 'too_large');
    if (billingOn()) {
      const max = await maxFileBytesFor(sql, user.workspaceId);
      if (size > max) throw tooLargeError(size, max);
    }
    if (!typeAllowed(filename)) throw new HttpError(400, 'This file type is not supported. Upload a PDF, Word, Excel, CSV, text or Markdown file.', 'unsupported');
    const lastModified = Number.isSafeInteger(Number(body.lastModified)) && Number(body.lastModified) > 0 ? Number(body.lastModified) : null;

    const categoryId = typeof body.categoryId === 'string' && isUuid(body.categoryId) ? body.categoryId : null;
    if (categoryId) {
      const [c] = await sql`SELECT 1 FROM categories WHERE id = ${categoryId} AND bot_id = ${bot.id} AND deleted_at IS NULL`;
      if (!c) throw new HttpError(400, 'That category does not belong to this assistant.', 'invalid');
    }
    const replaceId = typeof body.replaceDocumentId === 'string' && isUuid(body.replaceDocumentId) ? body.replaceDocumentId : null;
    if (replaceId) {
      const [d] = await sql`SELECT 1 FROM documents WHERE id = ${replaceId} AND bot_id = ${bot.id} AND workspace_id = ${user.workspaceId} AND deleted_at IS NULL AND NOT is_library`;
      if (!d) throw new HttpError(400, 'The document to replace was not found in this assistant.', 'invalid');
    }
    const [open] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM uploads WHERE workspace_id = ${user.workspaceId} AND status = 'uploading' AND updated_at > now() - interval '24 hours'`;
    if ((open?.n ?? 0) >= MAX_OPEN) throw new HttpError(429, `You have ${MAX_OPEN} unfinished uploads. Finish or discard some of them first.`, 'too_many_uploads');
    await assertRoom(sql, user.workspaceId, size);

    const partSize = Math.max(MIN_PART, Math.ceil(size / 10_000));
    const id = randomUUID();
    const tmpKey = `uploads/${user.workspaceId}/${id}`;
    const s3UploadId = await store.createMultipart(tmpKey, 'application/octet-stream');
    try {
      const [row] = await sql<UploadRow[]>`
        INSERT INTO uploads (id, workspace_id, bot_id, category_id, replace_document_id, filename, size_bytes, part_size, s3_upload_id, tmp_key, last_modified)
        VALUES (${id}, ${user.workspaceId}, ${bot.id}, ${categoryId}, ${replaceId}, ${filename}, ${size}, ${partSize}, ${s3UploadId}, ${tmpKey}, ${lastModified})
        RETURNING *`;
      return uploadOut(row!);
    } catch (err) {
      await store.abortMultipart(tmpKey, s3UploadId).catch(() => undefined);
      throw err;
    }
  });

  // ------------------------------------------------------------------ unfinished uploads of a bot
  app.get('/api/bots/:id/uploads', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    const rows = await sql<UploadRow[]>`
      SELECT * FROM uploads
      WHERE bot_id = ${bot.id} AND workspace_id = ${user.workspaceId} AND status = 'uploading' AND updated_at > now() - interval '24 hours'
      ORDER BY created_at DESC LIMIT ${MAX_OPEN}`;
    // With how much of each is stored already; uploads storage no longer knows are left out.
    const out = await Promise.all(
      rows.map(async (u) => {
        const parts = await finishedParts(u).catch((err: unknown) => {
          if (err instanceof HttpError) return null;
          throw err;
        });
        return parts ? { ...uploadOut(u), uploadedBytes: parts.reduce((n, p) => n + p.size, 0) } : null;
      }),
    );
    return out.filter((u) => u !== null);
  });

  // ------------------------------------------------------------------ status and finished parts (resume)
  app.get('/api/uploads/:uploadId', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const u = await ownedUpload(sql, user, (req.params as { uploadId: string }).uploadId);
    if (u.status !== 'uploading') return { ...uploadOut(u), parts: [], uploadedBytes: u.status === 'done' ? u.size_bytes : 0, assembled: false };
    const parts = await finishedParts(u);
    return {
      ...uploadOut(u),
      parts: parts.map((p) => ({ partNumber: p.partNumber, size: p.size })),
      uploadedBytes: parts.reduce((n, p) => n + p.size, 0),
      // Every part was put together already; only "complete" is left.
      assembled: !u.s3_upload_id,
    };
  });

  // ------------------------------------------------------------------ presigned part URLs
  app.post('/api/uploads/:uploadId/parts', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const u = await ownedUpload(sql, user, (req.params as { uploadId: string }).uploadId);
    if (u.status !== 'uploading') throw closed(u);
    if (!u.s3_upload_id) throw new HttpError(409, 'Every part has arrived already.', 'assembled');
    const asked = (req.body as { partNumbers?: unknown } | null)?.partNumbers;
    const nums = [...new Set(Array.isArray(asked) ? asked : [])];
    if (!nums.length || nums.length > MAX_URLS_PER_CALL || !nums.every((n) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= partCount(u))) {
      throw new HttpError(400, `Ask for 1 to ${MAX_URLS_PER_CALL} part numbers between 1 and ${partCount(u)}.`, 'invalid');
    }
    const urls = await Promise.all(
      (nums as number[]).map(async (n) => ({ partNumber: n, size: partBytes(u, n), url: await store.presignPart(u.tmp_key, u.s3_upload_id!, n, URL_TTL_SECONDS, partBytes(u, n)) })),
    );
    // An upload that is still moving is never mistaken for an abandoned one.
    await sql`UPDATE uploads SET updated_at = now() WHERE id = ${u.id}`;
    return { urls, expiresIn: URL_TTL_SECONDS };
  });

  // ------------------------------------------------------------------ complete
  app.post('/api/uploads/:uploadId/complete', { schema: { hide: true } }, async (req, reply) => {
    requireCsrf(req);
    const user = requireUser(req);
    const first = await ownedUpload(sql, user, (req.params as { uploadId: string }).uploadId);
    await assertNotPaused(ctx, user.workspaceId);
    const done = (u: UploadRow) => ({ uploadId: u.id, documentId: u.document_id, status: 'done', repeated: true });
    if (first.status === 'done' && first.document_id) return done(first);
    if (first.status !== 'uploading') throw closed(first);

    return withUploadLock(first.id, async () => {
      // Read again under the lock: a request that was cut off may have just finished it.
      const [u] = await sql<UploadRow[]>`SELECT * FROM uploads WHERE id = ${first.id}`;
      if (!u) throw closed({ ...first, status: 'expired' });
      if (u.status === 'done' && u.document_id) return done(u);
      if (u.status !== 'uploading') throw closed(u);
      await sql`UPDATE uploads SET updated_at = now() WHERE id = ${u.id}`;

      // 1. Put the parts together. We list them ourselves rather than trusting ETags from the browser.
      if (u.s3_upload_id) {
        const parts = await finishedParts(u);
        const have = new Set(parts.map((p) => p.partNumber));
        const missing = Array.from({ length: partCount(u) }, (_, i) => i + 1).filter((n) => !have.has(n));
        if (missing.length) {
          return reply.code(409).send({
            error: { code: 'missing_parts', message: `${missing.length} part${missing.length === 1 ? ' has' : 's have'} not arrived yet.` },
            missing,
          });
        }
        await store.completeMultipart(u.tmp_key, u.s3_upload_id, parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })));
        await sql`UPDATE uploads SET s3_upload_id = NULL, updated_at = now() WHERE id = ${u.id}`;
      }

      // 2. Hash it and check its type while streaming it down once, then store and read it like any upload.
      const dir = join(config.tmpDir, 'uploads');
      await mkdir(dir, { recursive: true });
      const tmp = join(dir, randomToken(12));
      try {
        const got = await downloadWithSha256(store, u.tmp_key, tmp);
        if (got.bytes !== u.size_bytes) throw new ExtractError('size mismatch', 'The file that arrived is not the size that was announced. Choose the file again.');
        const old = u.replace_document_id
          ? (
              await sql<{ id: string; file_id: string; title: string; category_id: string | null }[]>`
                SELECT id, file_id, title, category_id FROM documents
                WHERE id = ${u.replace_document_id} AND bot_id = ${u.bot_id} AND workspace_id = ${user.workspaceId} AND deleted_at IS NULL`
            )[0]
          : undefined;
        const res = await addDocumentFromPath(sql, store, {
          workspaceId: user.workspaceId,
          botId: u.bot_id,
          categoryId: old ? old.category_id : u.category_id,
          localPath: tmp,
          filename: u.filename,
          title: old?.title ?? titleFrom(u.filename),
          replacesFileId: old?.file_id ?? null,
          sha256: got.sha256,
          stagedKey: u.tmp_key,
        });
        if (res.requeued || (res.status !== 'ready' && !res.duplicate)) await enqueueIngest(boss, res.fileId);
        // A new version replaces the old document (it goes to the trash, with the usual undo window).
        const replaced = old && old.id !== res.documentId && (await softDeleteDocument(sql, user.workspaceId, old.id)) ? old.id : null;
        await sql`UPDATE uploads SET status = 'done', document_id = ${res.documentId}, error = NULL, updated_at = now() WHERE id = ${u.id}`;
        await store.delete(u.tmp_key).catch((err: Error) => log.warn({ uploadId: u.id, err: err.message }, 'staged upload not deleted; housekeeping will retry'));
        return {
          uploadId: u.id,
          documentId: res.documentId,
          fileId: res.fileId,
          kind: res.kind,
          status: res.status,
          reusedFile: res.reusedFile,
          duplicate: res.duplicate,
          restoredOriginal: res.restoredOriginal,
          replaced,
          repeated: false,
        };
      } catch (err) {
        if (err instanceof ExtractError) {
          // The bytes can never become a document (wrong type, empty, too large): say why and drop them.
          await sql`UPDATE uploads SET status = 'failed', error = ${err.friendly}, updated_at = now() WHERE id = ${u.id}`;
          await store.delete(u.tmp_key).catch(() => undefined);
        }
        // Anything else (storage hiccup, quota) leaves the assembled upload in place, so "complete" can be tried again.
        throw err;
      } finally {
        await rm(tmp, { force: true });
      }
    });
  });

  // ------------------------------------------------------------------ cancel
  app.delete('/api/uploads/:uploadId', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const u = await ownedUpload(sql, user, (req.params as { uploadId: string }).uploadId);
    if (u.status !== 'uploading') return { ok: true, status: u.status };
    return withUploadLock(u.id, async () => {
      const [cur] = await sql<UploadRow[]>`UPDATE uploads SET status = 'aborted', updated_at = now() WHERE id = ${u.id} AND status = 'uploading' RETURNING *`;
      if (cur) {
        if (cur.s3_upload_id) await store.abortMultipart(cur.tmp_key, cur.s3_upload_id).catch(() => undefined);
        await store.delete(cur.tmp_key).catch(() => undefined);
      }
      return { ok: true, status: 'aborted' };
    });
  });

  // ------------------------------------------------------------------ Save space: keep the text, delete the original
  app.get('/api/documents/:id/save-space', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    const info = isUuid(id) ? await saveSpaceInfo(sql, user.workspaceId, id) : null;
    if (!info) throw new HttpError(404, 'Document not found.', 'not_found');
    const usage = await workspaceUsage(sql, user.workspaceId);
    return { ...info, usage: { total: usage.total, quota: usage.quota } };
  });

  app.post('/api/documents/:id/save-space', { schema: { hide: true } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    const res = isUuid(id) ? await saveSpace(sql, store, user.workspaceId, id) : null;
    if (!res) throw new HttpError(404, 'Document not found.', 'not_found');
    if (!res.ok) throw new HttpError(res.blocked.code === 'library' ? 403 : 409, res.blocked.message, res.blocked.code);
    const usage = await workspaceUsage(sql, user.workspaceId);
    log.info({ fileId: res.fileId, freedBytes: res.freedBytes, documents: res.documentIds.length }, 'original removed to save space');
    return { freedBytes: res.freedBytes, documentIds: res.documentIds, usage: { total: usage.total, quota: usage.quota } };
  });
}
