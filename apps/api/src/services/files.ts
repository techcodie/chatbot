import { stat } from 'node:fs/promises';
import type { Sql } from '@sutra/db';
import { detectKind, ExtractError, LIMITS } from '@sutra/engine/extract/index';
import type { DocKind } from '@sutra/shared';
import { GZIP_KINDS, originalKey, sha256File, storeOriginalFromFile, type ObjectStore } from '@sutra/storage';
import { bumpBotsForFile, CACHE_CHANNEL } from '../ingest/pipeline';
import { prettyBytes } from '../lib/bytes';
import { assertPlanRoom, maxFileBytesFor, tooLargeError } from './billing/enforce';
import { billingOn } from './billing/mode';
import { loadBillingRow } from './billing/state';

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

/** Throws the friendly "library is full" error when `bytes` more would go past the workspace quota. In billing modes
 *  the plan decides instead (pages and storage), except for the sample workspace, which keeps today's quota. */
export async function assertRoom(sql: Sql, workspaceId: string, bytes: number, kind?: DocKind | null): Promise<void> {
  if (billingOn()) {
    const row = await loadBillingRow(sql, workspaceId);
    if (row && !row.isSample) return assertPlanRoom(sql, workspaceId, bytes, kind ?? null);
  }
  const usage = await workspaceUsage(sql, workspaceId);
  if (usage.quota > 0 && usage.total + bytes > usage.quota) {
    throw new QuotaError(
      `Your library is full: ${prettyBytes(usage.total)} of ${prettyBytes(usage.quota)} used. Remove a document, or use "Save space" on large PDFs to keep only their text.`,
    );
  }
}

/**
 * Puts an original into the content-addressed store. When the same bytes are already staged in
 * object storage (a resumable upload) and are kept as they are, storage copies them server-side;
 * text formats are gzipped from the local copy.
 */
async function storeOriginal(
  store: ObjectStore,
  key: string,
  localPath: string,
  detected: { kind: DocKind; mime: string },
  size: number,
  stagedKey: string | null | undefined,
): Promise<{ storedBytes: number; gzipped: boolean }> {
  if (stagedKey && !GZIP_KINDS.has(detected.kind)) {
    await store.copy(stagedKey, key, { contentType: detected.mime });
    return { storedBytes: size, gzipped: false };
  }
  return storeOriginalFromFile(store, key, localPath, detected.kind, detected.mime);
}

export interface AddResult {
  documentId: string;
  fileId: string;
  /** The bytes were already stored in this workspace, so nothing new was written. */
  reusedFile: boolean;
  /** This bot already had this exact document. */
  duplicate: boolean;
  /** The file had been made text only ("Save space"); these bytes brought its original back. */
  restoredOriginal: boolean;
  kind: DocKind;
  status: string;
  /** A file the plan's page limit stopped was put back in the queue: the caller must enqueue it. */
  requeued: boolean;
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
    /** SHA-256 already computed while the bytes streamed in, so the file is not read twice. */
    sha256?: Buffer;
    /** The same bytes already sit in object storage under this key (a resumable upload). */
    stagedKey?: string | null;
  },
): Promise<AddResult> {
  const size = (await stat(args.localPath)).size;
  if (size > LIMITS.maxFileBytes) throw new ExtractError('too large', 'This file is larger than 200 MB, the limit per file.');
  if (billingOn()) {
    const max = await maxFileBytesFor(sql, args.workspaceId);
    if (size > max) throw tooLargeError(size, max);
  }
  const detected = args.kind ? { kind: args.kind, mime: args.kind === 'url' ? 'application/x-ndjson' : 'application/octet-stream' } : await detectKind(args.localPath, args.filename);
  const sha = args.sha256 ?? (await sha256File(args.localPath));
  const hex = sha.toString('hex');
  const key = originalKey(args.workspaceId, hex);

  let [file] = await sql<{ id: string; status: string; storage_key: string | null; meta: { pagesLimit?: boolean } | null }[]>`
    SELECT id, status, storage_key, meta FROM files WHERE workspace_id = ${args.workspaceId} AND sha256 = ${sha}`;
  let reusedFile = !!file;
  let restoredOriginal = false;
  let requeued = false;
  if (file) {
    if (!file.storage_key) {
      // Only the text was kept ("Save space") and the owner has given us the same bytes again: keep them.
      await assertRoom(sql, args.workspaceId, size, detected.kind);
      const stored = await storeOriginal(store, key, args.localPath, detected, size, args.stagedKey);
      const back = await sql`
        UPDATE files SET storage_key = ${key}, stored_bytes = ${stored.storedBytes}, gzipped = ${stored.gzipped},
          meta = meta - 'textOnly', updated_at = now()
        WHERE id = ${file.id} AND storage_key IS NULL RETURNING id`;
      restoredOriginal = back.length > 0;
    }
    if (file.status === 'failed' && file.meta?.pagesLimit === true) {
      // The plan's page limit stopped this file's read: read it again from the start, once pages are free (its
      // bytes are already counted, so only the pages are checked).
      await assertRoom(sql, args.workspaceId, 0, detected.kind);
      const back = await sql`
        UPDATE files SET status = 'queued', error = NULL, meta = meta - 'pagesLimit', updated_at = now()
        WHERE id = ${file.id} AND status = 'failed' RETURNING id`;
      if (back.length > 0) {
        requeued = true;
        file = { ...file, status: 'queued' };
      }
    }
    const [dup] = await sql<{ id: string }[]>`
      SELECT id FROM documents WHERE bot_id = ${args.botId} AND file_id = ${file.id} AND deleted_at IS NULL LIMIT 1`;
    if (dup) return { documentId: dup.id, fileId: file.id, reusedFile: true, duplicate: true, restoredOriginal, kind: detected.kind, status: file.status, requeued };
  } else {
    await assertRoom(sql, args.workspaceId, size, detected.kind);
    const stored = await storeOriginal(store, key, args.localPath, detected, size, args.stagedKey);
    const meta = { ...(args.meta ?? {}), ...(args.replacesFileId ? { replaces: args.replacesFileId } : {}) };
    const inserted = await sql<{ id: string; status: string; storage_key: string | null; meta: { pagesLimit?: boolean } | null }[]>`
      INSERT INTO files (workspace_id, sha256, kind, mime, size_bytes, storage_key, stored_bytes, gzipped, source_url, meta)
      VALUES (${args.workspaceId}, ${sha}, ${detected.kind}, ${detected.mime}, ${size}, ${key}, ${stored.storedBytes}, ${stored.gzipped},
              ${args.sourceUrl ?? null}, ${sql.json(meta as never)})
      ON CONFLICT (workspace_id, sha256) DO UPDATE SET updated_at = now()
      RETURNING id, status, storage_key, meta`;
    file = inserted[0]!;
    reusedFile = false;
  }
  const [doc] = await sql<{ id: string }[]>`
    INSERT INTO documents (workspace_id, bot_id, category_id, file_id, title, original_name, source_url)
    VALUES (${args.workspaceId}, ${args.botId}, ${args.categoryId}, ${file.id}, ${args.title.slice(0, 200)}, ${args.filename.slice(0, 255)}, ${args.sourceUrl ?? null})
    RETURNING id`;
  if (file.status === 'ready') await bumpBotsForFile(sql, file.id);
  return { documentId: doc!.id, fileId: file.id, reusedFile, duplicate: false, restoredOriginal, kind: detected.kind, status: file.status, requeued };
}

/** Removes a stored file and everything derived from it, once no document references it. */
export async function gcFile(sql: Sql, store: ObjectStore, fileId: string): Promise<boolean> {
  // The row goes first, and only while no document uses it; its stored objects go after it. A document that takes up
  // the same file before the row goes keeps the row and the original (or fails to save). Keys are content addresses,
  // so the same bytes uploaded again after the row went are stored under the same key: an object that a file row
  // has taken again is kept. (An upload that has stored its copy but not yet saved its row in the milliseconds
  // between that check and the delete can still lose it; see RUN-REPORT.) If deleting an object fails, the hourly
  // housekeeping removes objects that no file knows about. The built-in library (no workspace) is never collected.
  let rows: { storage_key: string | null; thumb_key: string | null }[];
  try {
    rows = await sql<{ storage_key: string | null; thumb_key: string | null }[]>`
      DELETE FROM files f
      WHERE f.id = ${fileId} AND f.workspace_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.file_id = f.id)
      RETURNING f.storage_key, f.thumb_key`;
  } catch (err) {
    if ((err as { code?: string }).code === '23503') return false; // a document took it up in the meantime
    throw err;
  }
  const [f] = rows;
  if (!f) return false;
  for (const key of [f.storage_key, f.thumb_key]) {
    if (!key) continue;
    const [taken] = await sql`SELECT 1 FROM files WHERE storage_key = ${key} OR thumb_key = ${key} LIMIT 1`;
    if (!taken) await store.delete(key);
  }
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
  // An old version waits until the new version that replaces it has been read: its passages are what the new
  // version reuses vectors from and is compared with ("12 sections changed, 230 unchanged").
  const rows = await sql<{ id: string }[]>`
    SELECT d.id FROM documents d
    WHERE d.deleted_at IS NOT NULL AND d.deleted_at < now() - make_interval(secs => ${olderThanSeconds})
      AND NOT EXISTS (
        SELECT 1 FROM files n WHERE n.meta->>'replaces' = d.file_id::text AND n.status IN ('queued', 'processing'))`;
  for (const r of rows) await purgeDocument(sql, store, r.id);
  return rows.length;
}

// ---------------------------------------------------------------------------------------------
// "Save space": keep the text, delete the original file.

export interface SaveSpaceInfo {
  documentId: string;
  fileId: string;
  title: string;
  kind: DocKind;
  /** What deleting the original frees: its stored bytes, counted once however many documents share it. */
  freedBytes: number;
  /** The original's size as uploaded, and the size of the text that stays. */
  sizeBytes: number;
  textBytes: number;
  chunks: number;
  hasOriginal: boolean;
  /** Why the original cannot be removed now, or null when it can. */
  blocked: { code: 'library' | 'text_only' | 'not_ready'; message: string } | null;
  /** Other documents of this workspace that use the same stored file: they become text only too. */
  shared: { id: string; title: string; botName: string; inTrash: boolean }[];
}

/** What "Save space" would do for one document of this workspace (null when it is not found). */
export async function saveSpaceInfo(sql: Sql, workspaceId: string, documentId: string): Promise<SaveSpaceInfo | null> {
  const [d] = await sql<
    {
      id: string;
      title: string;
      is_library: boolean;
      file_id: string;
      file_ws: string | null;
      kind: DocKind;
      status: string;
      storage_key: string | null;
      stored_bytes: number;
      size_bytes: number;
      text_bytes: number;
      chunk_count: number;
    }[]
  >`
    SELECT d.id, d.title, d.is_library, d.file_id, f.workspace_id AS file_ws, f.kind, f.status, f.storage_key, f.stored_bytes,
           f.size_bytes, f.text_bytes, f.chunk_count
    FROM documents d JOIN files f ON f.id = d.file_id
    WHERE d.id = ${documentId} AND d.workspace_id = ${workspaceId} AND d.deleted_at IS NULL`;
  if (!d) return null;
  const library = d.is_library || d.file_ws === null;
  const shared = library
    ? []
    : await sql<{ id: string; title: string; bot_name: string; in_trash: boolean }[]>`
        SELECT o.id, o.title, b.name AS bot_name, o.deleted_at IS NOT NULL AS in_trash
        FROM documents o JOIN bots b ON b.id = o.bot_id
        WHERE o.file_id = ${d.file_id} AND o.workspace_id = ${workspaceId} AND o.id <> ${d.id}
        ORDER BY o.deleted_at NULLS FIRST, o.created_at`;
  const blocked: SaveSpaceInfo['blocked'] = library
    ? { code: 'library', message: 'Library books are stored once for every workspace and do not count towards your storage, so their files stay.' }
    : !d.storage_key
      ? { code: 'text_only', message: 'Only the text of this document is kept already.' }
      : d.status !== 'ready'
        ? { code: 'not_ready', message: 'Wait until this document has been read: its text is not complete yet.' }
        : null;
  return {
    documentId: d.id,
    fileId: d.file_id,
    title: d.title,
    kind: d.kind,
    freedBytes: d.storage_key ? d.stored_bytes : 0,
    sizeBytes: d.size_bytes,
    textBytes: d.text_bytes,
    chunks: d.chunk_count,
    hasOriginal: !!d.storage_key,
    blocked,
    shared: shared.map((s) => ({ id: s.id, title: s.title, botName: s.bot_name, inTrash: s.in_trash })),
  };
}

export type SaveSpaceResult = { ok: true; freedBytes: number; fileId: string; documentIds: string[] } | { ok: false; blocked: NonNullable<SaveSpaceInfo['blocked']> };

/**
 * Deletes a document's original and keeps its text, passages and vectors. Originals are stored
 * once per workspace, so every document using the same file becomes text only and the bytes are
 * freed once. Library books are refused. Answers do not change; the source viewer shows the text.
 * Re-reading needs the original, so a text-only document changes only by uploading it again.
 */
export async function saveSpace(sql: Sql, store: ObjectStore, workspaceId: string, documentId: string): Promise<SaveSpaceResult | null> {
  const info = await saveSpaceInfo(sql, workspaceId, documentId);
  if (!info) return null;
  if (info.blocked) return { ok: false, blocked: info.blocked };
  const [row] = await sql<{ key: string; freed: number }[]>`
    WITH old AS (
      SELECT id, storage_key, stored_bytes FROM files
      WHERE id = ${info.fileId} AND workspace_id = ${workspaceId} AND status = 'ready' AND storage_key IS NOT NULL
      FOR UPDATE
    )
    UPDATE files f SET storage_key = NULL, stored_bytes = 0, updated_at = now(),
      meta = f.meta || jsonb_build_object('textOnly', jsonb_build_object('at', now(), 'freedBytes', old.stored_bytes))
    FROM old WHERE f.id = old.id
    RETURNING old.storage_key AS key, old.stored_bytes AS freed`;
  if (!row) return { ok: false, blocked: { code: 'text_only', message: 'Only the text of this document is kept already.' } };
  // No file row points at the object any more, so if storage is briefly unreachable housekeeping deletes it later.
  await store.delete(row.key).catch(() => undefined);
  return { ok: true, freedBytes: row.freed, fileId: info.fileId, documentIds: [info.documentId, ...info.shared.map((s) => s.id)] };
}
