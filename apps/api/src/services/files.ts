import { stat } from 'node:fs/promises';
import type { Sql } from '@sutra/db';
import { detectKind, ExtractError, LIMITS } from '@sutra/engine/extract/index';
import type { DocKind } from '@sutra/shared';
import { originalKey, sha256File, storeOriginalFromFile, type ObjectStore } from '@sutra/storage';
import { bumpBotsForFile, CACHE_CHANNEL } from '../ingest/pipeline';

export class QuotaError extends Error {
  constructor(public readonly friendly: string) {
    super('storage quota exceeded');
  }
}

export interface StorageUsage {
  files: number;
  text: number;
  search: number;
  total: number;
  quota: number;
  documents: number;
  library: { files: number; text: number; search: number };
}

/** The storage meter: originals + thumbnails, text, and search data (vectors, full-text index, vocabulary). */
export async function workspaceUsage(sql: Sql, workspaceId: string): Promise<StorageUsage> {
  const [u] = await sql<{ files: number; text: number; search: number; chunks: number; quota: number }[]>`
    SELECT coalesce(sum(f.stored_bytes + f.thumb_bytes), 0)::bigint AS files,
           coalesce(sum(f.text_bytes), 0)::bigint AS text,
           coalesce(sum(f.search_bytes), 0)::bigint AS search,
           coalesce(sum(f.chunk_count), 0)::bigint AS chunks,
           (SELECT storage_quota_bytes FROM workspaces WHERE id = ${workspaceId}) AS quota
    FROM files f WHERE f.workspace_id = ${workspaceId}`;
  // Each workspace's share of the shared search indexes, in proportion to its passages.
  const [idx] = await sql<{ idx: number; total: number }[]>`
    SELECT (pg_relation_size('chunks_tsv_idx') + pg_relation_size('chunks_embedding_idx') + pg_relation_size('chunks_hash_idx')
            + pg_relation_size('file_terms_trgm_idx'))::bigint AS idx,
           (SELECT count(*) FROM chunks)::bigint AS total`;
  const share = idx && idx.total > 0 ? Math.round((idx.idx * (u?.chunks ?? 0)) / idx.total) : 0;
  const [docs] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM documents WHERE workspace_id = ${workspaceId} AND deleted_at IS NULL`;
  const [lib] = await sql<{ files: number; text: number; search: number }[]>`
    SELECT coalesce(sum(stored_bytes + thumb_bytes), 0)::bigint AS files, coalesce(sum(text_bytes), 0)::bigint AS text,
           coalesce(sum(search_bytes), 0)::bigint AS search
    FROM files WHERE workspace_id IS NULL`;
  const files = u?.files ?? 0;
  const text = u?.text ?? 0;
  const search = (u?.search ?? 0) + share;
  return {
    files,
    text,
    search,
    total: files + text + search,
    quota: u?.quota ?? 0,
    documents: docs?.n ?? 0,
    library: { files: lib?.files ?? 0, text: lib?.text ?? 0, search: lib?.search ?? 0 },
  };
}

function prettyBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

export interface AddResult {
  documentId: string;
  fileId: string;
  /** The bytes were already stored in this workspace, so nothing new was written. */
  reusedFile: boolean;
  /** This bot already had this exact document. */
  duplicate: boolean;
  kind: DocKind;
  status: string;
}

/**
 * Adds a local file as a document of a bot. Content-addressed: the same bytes in one workspace are
 * stored once and every document points at the same file row.
 */
export async function addDocumentFromPath(
  sql: Sql,
  store: ObjectStore,
  args: {
    workspaceId: string;
    botId: string;
    categoryId: string | null;
    localPath: string;
    filename: string;
    title: string;
    sourceUrl?: string | null;
    kind?: DocKind;
    replacesFileId?: string | null;
    meta?: Record<string, unknown>;
  },
): Promise<AddResult> {
  const size = (await stat(args.localPath)).size;
  if (size > LIMITS.maxFileBytes) throw new ExtractError('too large', 'This file is larger than 200 MB, the limit per file.');
  const detected = args.kind ? { kind: args.kind, mime: args.kind === 'url' ? 'application/x-ndjson' : 'application/octet-stream' } : await detectKind(args.localPath, args.filename);
  const sha = await sha256File(args.localPath);
  const hex = sha.toString('hex');

  let [file] = await sql<{ id: string; status: string }[]>`SELECT id, status FROM files WHERE workspace_id = ${args.workspaceId} AND sha256 = ${sha}`;
  let reusedFile = !!file;
  if (file) {
    const [dup] = await sql<{ id: string }[]>`
      SELECT id FROM documents WHERE bot_id = ${args.botId} AND file_id = ${file.id} AND deleted_at IS NULL LIMIT 1`;
    if (dup) return { documentId: dup.id, fileId: file.id, reusedFile: true, duplicate: true, kind: detected.kind, status: file.status };
  } else {
    const usage = await workspaceUsage(sql, args.workspaceId);
    if (usage.quota > 0 && usage.total + size > usage.quota) {
      throw new QuotaError(
        `Your library is full: ${prettyBytes(usage.total)} of ${prettyBytes(usage.quota)} used. Remove a document, or use "Save space" on large PDFs to keep only their text.`,
      );
    }
    const key = originalKey(args.workspaceId, hex);
    const stored = await storeOriginalFromFile(store, key, args.localPath, detected.kind, detected.mime);
    const meta = { ...(args.meta ?? {}), ...(args.replacesFileId ? { replaces: args.replacesFileId } : {}) };
    const inserted = await sql<{ id: string; status: string }[]>`
      INSERT INTO files (workspace_id, sha256, kind, mime, size_bytes, storage_key, stored_bytes, gzipped, source_url, meta)
      VALUES (${args.workspaceId}, ${sha}, ${detected.kind}, ${detected.mime}, ${size}, ${key}, ${stored.storedBytes}, ${stored.gzipped},
              ${args.sourceUrl ?? null}, ${sql.json(meta as never)})
      ON CONFLICT (workspace_id, sha256) DO UPDATE SET updated_at = now()
      RETURNING id, status`;
    file = inserted[0]!;
    reusedFile = false;
  }
  const [doc] = await sql<{ id: string }[]>`
    INSERT INTO documents (workspace_id, bot_id, category_id, file_id, title, original_name, source_url)
    VALUES (${args.workspaceId}, ${args.botId}, ${args.categoryId}, ${file.id}, ${args.title.slice(0, 200)}, ${args.filename.slice(0, 255)}, ${args.sourceUrl ?? null})
    RETURNING id`;
  if (file.status === 'ready') await bumpBotsForFile(sql, file.id);
  return { documentId: doc!.id, fileId: file.id, reusedFile, duplicate: false, kind: detected.kind, status: file.status };
}

/** Removes a stored file and everything derived from it, once no document references it. */
export async function gcFile(sql: Sql, store: ObjectStore, fileId: string): Promise<boolean> {
  const [f] = await sql<{ id: string; workspace_id: string | null; storage_key: string | null; thumb_key: string | null; refs: number }[]>`
    SELECT f.id, f.workspace_id, f.storage_key, f.thumb_key,
           (SELECT count(*) FROM documents d WHERE d.file_id = f.id)::int AS refs
    FROM files f WHERE f.id = ${fileId}`;
  // The built-in library is shared by everyone and never collected.
  if (!f || f.refs > 0 || f.workspace_id === null) return false;
  if (f.storage_key) await store.delete(f.storage_key);
  if (f.thumb_key) await store.delete(f.thumb_key);
  await sql`DELETE FROM files WHERE id = ${fileId} AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.file_id = ${fileId})`;
  return true;
}

/** Soft delete (undo is possible until the purge runs). Hides the document from answers at once. */
export async function softDeleteDocument(sql: Sql, workspaceId: string, documentId: string): Promise<boolean> {
  const rows = await sql<{ bot_id: string }[]>`
    UPDATE documents SET deleted_at = now(), updated_at = now()
    WHERE id = ${documentId} AND workspace_id = ${workspaceId} AND deleted_at IS NULL RETURNING bot_id`;
  if (!rows.length) return false;
  await bumpBot(sql, rows[0]!.bot_id);
  return true;
}

export async function restoreDocument(sql: Sql, workspaceId: string, documentId: string): Promise<boolean> {
  const rows = await sql<{ bot_id: string }[]>`
    UPDATE documents SET deleted_at = NULL, updated_at = now()
    WHERE id = ${documentId} AND workspace_id = ${workspaceId} AND deleted_at IS NOT NULL RETURNING bot_id`;
  if (!rows.length) return false;
  await bumpBot(sql, rows[0]!.bot_id);
  return true;
}

export async function bumpBot(sql: Sql, botId: string): Promise<void> {
  await sql`UPDATE bots SET cache_generation = cache_generation + 1 WHERE id = ${botId}`;
  await sql.notify(CACHE_CHANNEL, JSON.stringify({ bots: [botId] }));
}

/** Hard-deletes one document now: chunks, vectors, thumbnail and stored file go when unreferenced. */
export async function purgeDocument(sql: Sql, store: ObjectStore, documentId: string): Promise<void> {
  const rows = await sql<{ file_id: string; bot_id: string }[]>`DELETE FROM documents WHERE id = ${documentId} RETURNING file_id, bot_id`;
  for (const r of rows) {
    await gcFile(sql, store, r.file_id);
    await bumpBot(sql, r.bot_id);
  }
}

/** Purges documents whose undo window has passed. */
export async function purgeDeleted(sql: Sql, store: ObjectStore, olderThanSeconds = 60): Promise<number> {
  const rows = await sql<{ id: string }[]>`
    SELECT id FROM documents WHERE deleted_at IS NOT NULL AND deleted_at < now() - make_interval(secs => ${olderThanSeconds})`;
  for (const r of rows) await purgeDocument(sql, store, r.id);
  return rows.length;
}
