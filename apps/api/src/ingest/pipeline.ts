import { createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline as pump } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import type { Readable } from 'node:stream';
import { parseVector, toVector, type Sql, type TxSql } from '@sutra/db';
import { Chunker, DEFAULT_CHUNKING, type ChunkerState, type ChunkOut } from '@sutra/engine/chunker';
import { ExtractError, extractorFor, KIND_LABEL, LIMITS, type ExtractMeta } from '@sutra/engine/extract/index';
import type { ModelHub } from '@sutra/engine/models';
import { canonical, normalizeQuestion, sha256, termFrequencies } from '@sutra/engine/text';
import { pdfThumbnail, textThumbnail } from '@sutra/engine/thumbs';
import type { DocKind, UploadProgressEvent } from '@sutra/shared';
import { thumbKey, type ObjectStore } from '@sutra/storage';
import { config } from '../config';
import type { Logger } from '../log';
import { pagesBudget, pagesExceeded, pagesLimitError, PagesLimitError, type PagesBudget } from '../services/billing/enforce';
import { countOcrPage, ocrOverAllowance } from '../services/billing/meter';

export const BATCH_SIZE = 32;
export const PROGRESS_CHANNEL = 'sutra_progress';
export const CACHE_CHANNEL = 'sutra_cache';

export interface IngestDeps {
  sql: Sql;
  store: ObjectStore;
  models: ModelHub;
  log: Logger;
  /** Optional OCR for scanned PDF pages (Tier B2). Returns text or null. */
  ocr?: (path: string, page: number) => Promise<string | null>;
}

interface FileRow {
  id: string;
  workspace_id: string | null;
  sha256: Buffer;
  kind: DocKind;
  storage_key: string | null;
  gzipped: boolean;
  status: string;
  checkpoint: Checkpoint | null;
  thumb_key: string | null;
  meta: FileMeta;
}

export interface Checkpoint {
  index: number;
  chunker: ChunkerState;
  scanned: number[];
}

export interface FileMeta {
  title?: string;
  pageCount?: number;
  replaces?: string;
  changed?: { changed: number; unchanged: number };
  pages?: { url: string; title: string }[];
  ocrPages?: number;
  [k: string]: unknown;
}

/** Hash that decides "same text, same vector": heading and text, whitespace-normalised. */
export function chunkHash(c: { heading: string | null; text: string }): Buffer {
  return sha256(canonical(c.heading ?? '') + '\n' + canonical(c.text));
}

export function embedInput(c: { heading: string | null; text: string }): string {
  return c.heading ? `${c.heading}\n${c.text}` : c.text;
}

export async function publish(sql: Sql, ev: UploadProgressEvent): Promise<void> {
  await sql.notify(PROGRESS_CHANNEL, JSON.stringify(ev));
}

async function documentIds(sql: Sql, fileId: string): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`SELECT id FROM documents WHERE file_id = ${fileId} AND deleted_at IS NULL`;
  return rows.map((r) => r.id);
}

/** Downloads the stored original into a temp file (gunzipping text formats). */
async function downloadOriginal(store: ObjectStore, file: FileRow, dir: string): Promise<string> {
  if (!file.storage_key) throw new ExtractError('original removed', 'The original file was removed to save space, so it cannot be read again.');
  const path = join(dir, `${file.id}.${file.kind}`);
  const { body } = await store.get(file.storage_key);
  if (file.gzipped) await pump(body as Readable, createGunzip(), createWriteStream(path));
  else await pump(body as Readable, createWriteStream(path));
  return path;
}

/** Reuses vectors for chunk texts that were embedded before (same workspace or the library). */
async function lookupVectors(sql: Sql, workspaceId: string | null, hashes: Buffer[]): Promise<Map<string, Float32Array>> {
  const out = new Map<string, Float32Array>();
  if (!hashes.length) return out;
  const hexes = hashes.map((h) => h.toString('hex'));
  const rows = await sql<{ h: string; emb: string }[]>`
    SELECT DISTINCT ON (c.text_hash) encode(c.text_hash, 'hex') AS h, c.embedding::text AS emb
    FROM chunks c JOIN files f ON f.id = c.file_id
    WHERE c.text_hash IN (SELECT decode(x, 'hex') FROM unnest(${hexes}::text[]) AS x)
      AND c.embedding IS NOT NULL
      AND (f.workspace_id IS NULL OR f.workspace_id = ${workspaceId})`;
  for (const r of rows) out.set(r.h, parseVector(r.emb));
  return out;
}

interface BatchStats {
  embedded: number;
  reused: number;
}

/** Embeds (or reuses) and writes one batch, its vocabulary and the checkpoint, atomically. */
async function writeBatch(
  deps: IngestDeps,
  file: FileRow,
  chunks: ChunkOut[],
  checkpoint: Checkpoint,
  progress: Record<string, unknown>,
): Promise<BatchStats> {
  const { sql, models } = deps;
  const hashes = chunks.map(chunkHash);
  const known = await lookupVectors(sql, file.workspace_id, hashes);
  const missing: number[] = [];
  chunks.forEach((_, i) => {
    if (!known.has(hashes[i]!.toString('hex'))) missing.push(i);
  });
  const vectors = new Map<number, Float32Array>();
  if (missing.length && models.ready('embed')) {
    const embedded = await models.embed(missing.map((i) => embedInput(chunks[i]!)), 'passage');
    missing.forEach((idx, k) => vectors.set(idx, embedded[k]!));
  }
  const rows = chunks.map((c, i) => {
    const v = known.get(hashes[i]!.toString('hex')) ?? vectors.get(i) ?? null;
    return {
      file_id: file.id,
      ord: c.ord,
      heading: c.heading,
      page_start: c.pageStart,
      page_end: c.pageEnd,
      char_start: c.charStart,
      char_end: c.charEnd,
      page_offsets: c.pageOffsets,
      kind: c.kind,
      text: c.text,
      text_hash: hashes[i]!,
      word_count: c.wordCount,
      embedding: v ? toVector(v) : null,
    };
  });
  const terms = new Map<string, number>();
  for (const c of chunks) termFrequencies(c.text, terms);
  const termRows = [...terms].map(([term, freq]) => ({ file_id: file.id, term, freq }));
  await sql.begin(async (tx: TxSql) => {
    if (rows.length) {
      await tx`INSERT INTO chunks ${tx(rows, 'file_id', 'ord', 'heading', 'page_start', 'page_end', 'char_start', 'char_end', 'page_offsets', 'kind', 'text', 'text_hash', 'word_count', 'embedding')}
        ON CONFLICT (file_id, ord) DO NOTHING`;
    }
    for (let i = 0; i < termRows.length; i += 4000) {
      const part = termRows.slice(i, i + 4000);
      await tx`INSERT INTO file_terms ${tx(part, 'file_id', 'term', 'freq')}
        ON CONFLICT (file_id, term) DO UPDATE SET freq = file_terms.freq + EXCLUDED.freq`;
    }
    await tx`UPDATE files SET checkpoint = ${tx.json(checkpoint as never)}, progress = ${tx.json(progress as never)}, updated_at = now() WHERE id = ${file.id}`;
  });
  return { embedded: vectors.size, reused: chunks.length - missing.length };
}

async function makeThumbnail(deps: IngestDeps, file: FileRow, path: string, title: string, opening: string): Promise<void> {
  try {
    const img = file.kind === 'pdf' ? await pdfThumbnail(path) : await textThumbnail(title, opening, KIND_LABEL[file.kind]);
    const key = thumbKey(file.workspace_id, file.sha256.toString('hex'));
    await deps.store.putBuffer(key, img, { contentType: 'image/webp' });
    await deps.sql`UPDATE files SET thumb_key = ${key}, thumb_bytes = ${img.length} WHERE id = ${file.id}`;
    file.thumb_key = key;
  } catch (err) {
    deps.log.warn({ fileId: file.id, err: (err as Error).message }, 'thumbnail failed');
  }
}

/** Sizes for the storage meter: real column sizes, measured once when a file is finished. */
export async function measureFile(sql: Sql, fileId: string): Promise<{ textBytes: number; searchBytes: number; chunks: number; textChars: number }> {
  const [c] = await sql<{ text_bytes: number; search_bytes: number; n: number; text_chars: number }[]>`
    SELECT coalesce(sum(pg_column_size(text) + coalesce(pg_column_size(heading), 0)), 0)::bigint AS text_bytes,
           coalesce(sum(pg_column_size(tsv) + coalesce(pg_column_size(embedding), 0)), 0)::bigint AS search_bytes,
           count(*)::int AS n,
           coalesce(sum(length(text)), 0)::bigint AS text_chars
    FROM chunks WHERE file_id = ${fileId}`;
  const [t] = await sql<{ b: number }[]>`SELECT coalesce(sum(pg_column_size(term) + 8), 0)::bigint AS b FROM file_terms WHERE file_id = ${fileId}`;
  return { textBytes: c?.text_bytes ?? 0, searchBytes: (c?.search_bytes ?? 0) + (t?.b ?? 0), chunks: c?.n ?? 0, textChars: c?.text_chars ?? 0 };
}

/** Marks every bot that uses this file as changed, so answer caches are dropped. */
export async function bumpBotsForFile(sql: Sql, fileId: string): Promise<void> {
  const bots = await sql<{ id: string }[]>`
    UPDATE bots SET cache_generation = cache_generation + 1
    WHERE id IN (SELECT bot_id FROM documents WHERE file_id = ${fileId})
    RETURNING id`;
  if (bots.length) await sql.notify(CACHE_CHANNEL, JSON.stringify({ bots: bots.map((b) => b.id) }));
}

async function importFaqs(sql: Sql, fileId: string, faqs: { question: string; answer: string }[], models: ModelHub): Promise<number> {
  const docs = await sql<{ id: string; bot_id: string; workspace_id: string; category_id: string | null }[]>`
    SELECT id, bot_id, workspace_id, category_id FROM documents WHERE file_id = ${fileId} AND deleted_at IS NULL`;
  const clean = faqs.filter((f) => f.question.length <= 500 && f.answer.length <= 5000).slice(0, 2000);
  let n = 0;
  for (let i = 0; i < clean.length; i += BATCH_SIZE) {
    const part = clean.slice(i, i + BATCH_SIZE);
    const vecs = models.ready('embed') ? await models.embed(part.map((f) => f.question), 'query') : [];
    for (const d of docs) {
      const rows = part.map((f, k) => ({
        workspace_id: d.workspace_id,
        bot_id: d.bot_id,
        category_id: d.category_id,
        question: f.question,
        answer: f.answer,
        origin: 'import',
        question_norm: normalizeQuestion(f.question),
        embedding: vecs[k] ? toVector(vecs[k]!) : null,
        source_document_id: d.id,
      }));
      await sql`DELETE FROM faqs WHERE source_document_id = ${d.id} AND question = ANY(${part.map((f) => f.question)})`;
      await sql`INSERT INTO faqs ${sql(rows, 'workspace_id', 'bot_id', 'category_id', 'question', 'answer', 'origin', 'question_norm', 'embedding', 'source_document_id')}`;
      n += rows.length;
    }
  }
  return n;
}

/**
 * Reads one stored file into chunks. Resumable: a restart continues after the last checkpoint.
 * Visitors come first: this runs in the low-priority worker process, 1-2 files at a time.
 */
/** Characters already stored for a file, so a resumed read keeps counting its text pages from where it was. */
async function fileChars(sql: Sql, fileId: string): Promise<number> {
  const [r] = await sql<{ n: number }[]>`SELECT coalesce(sum(length(text)), 0)::bigint AS n FROM chunks WHERE file_id = ${fileId}`;
  return r?.n ?? 0;
}

const OCR_SLOW_MESSAGE = "Reading scanned pages more slowly: this month's OCR pages are used up.";

/** 'deferred': OCR past the month's number; the worker queues the file again for later (plans and billing). */
export async function ingestFile(deps: IngestDeps, fileId: string, signal: AbortSignal): Promise<'done' | 'skipped' | 'deferred'> {
  const { sql, log } = deps;
  const [file] = await sql<FileRow[]>`
    SELECT id, workspace_id, sha256, kind, storage_key, gzipped, status, checkpoint, thumb_key, meta
    FROM files WHERE id = ${fileId}`;
  if (!file || file.status === 'ready') return 'skipped';
  // One reader per file, even if a job is delivered twice. Session locks need one fixed connection.
  const lockConn = await sql.reserve();
  const [lock] = await lockConn<{ ok: boolean }[]>`SELECT pg_try_advisory_lock(hashtext(${fileId})) AS ok`;
  if (!lock?.ok) {
    lockConn.release();
    return 'skipped';
  }
  const dir = join(config.tmpDir, 'ingest');
  await mkdir(dir, { recursive: true });
  let localPath: string | null = null;
  const docIds = await documentIds(sql, fileId);
  const titleRow = await sql<{ title: string }[]>`SELECT title FROM documents WHERE file_id = ${fileId} ORDER BY created_at LIMIT 1`;
  const title = file.meta.title ?? titleRow[0]?.title ?? 'Document';
  // Billing modes: the plan's text pages (null when off, for the sample and for library files).
  let budget: PagesBudget | null = null;
  let chars = 0;
  const countChars = (batch: ChunkOut[]): void => {
    if (!budget) return;
    for (const c of batch) chars += c.text.length;
    if (pagesExceeded(budget, chars)) throw pagesLimitError(budget.limit);
  };
  let slowPages = 0;
  try {
    budget = await pagesBudget(sql, file.workspace_id, fileId);
    if (budget) chars = await fileChars(sql, fileId);
    await sql`UPDATE files SET status = 'processing', stage = 'reading', error = NULL, updated_at = now() WHERE id = ${fileId}`;
    await publish(sql, { fileId, documentIds: docIds, status: 'processing', stage: 'reading', page: null, totalPages: null, message: 'Opening the file…' });
    localPath = await downloadOriginal(deps.store, file, dir);
    const size = (await stat(localPath)).size;
    if (size > LIMITS.maxFileBytes) throw new ExtractError('file too large', 'This file is larger than 200 MB.');

    const cp: Checkpoint = file.checkpoint ?? { index: -1, chunker: new Chunker().state(), scanned: [] };
    const chunker = new Chunker(DEFAULT_CHUNKING, cp.chunker);
    const meta: ExtractMeta = {};
    let pending: ChunkOut[] = [];
    let lastIndex = cp.index;
    let lastNotify = 0;
    let opening = '';
    let totalPages: number | null = file.meta.pageCount ?? null;
    let embedded = 0;
    let reused = 0;
    const scanned = new Set(cp.scanned);
    const startedAt = Date.now();
    const timeLimitMs = 2 * 60 * 60 * 1000;

    if (!file.thumb_key && file.kind === 'pdf') await makeThumbnail(deps, file, localPath, title, '');

    const extractor = extractorFor(file.kind);
    for await (const page of extractor(localPath, {
      startIndex: cp.index + 1,
      maxPages: LIMITS.maxPages,
      signal,
      onMeta: (m) => Object.assign(meta, m),
    })) {
      if (Date.now() - startedAt > timeLimitMs) throw new ExtractError('time limit', 'Reading this file took longer than the 2-hour limit.');
      if (page.total) totalPages = page.total;
      let blocks = page.blocks;
      if (page.scanned && page.page) {
        if (deps.ocr) {
          // Past the month's OCR pages reading slows down, never stops: after a batch of pages this run saves its
          // place and gives its reader slot back, and the worker queues it again for later. Nothing sleeps here.
          if ((await ocrOverAllowance(sql, file.workspace_id, new Date())) && ++slowPages > config.billing.ocrBatch) {
            const progress = { stage: 'ocr', page: page.page, totalPages, message: OCR_SLOW_MESSAGE };
            countChars(pending);
            await writeBatch(deps, file, pending, { index: lastIndex, chunker: chunker.state(), scanned: [...scanned] }, progress);
            pending = [];
            await publish(sql, { fileId, documentIds: docIds, status: 'processing', stage: 'ocr', page: page.page, totalPages, message: OCR_SLOW_MESSAGE });
            return 'deferred';
          }
          await sql`UPDATE files SET stage = 'ocr' WHERE id = ${fileId}`;
          await publish(sql, { fileId, documentIds: docIds, status: 'processing', stage: 'ocr', page: page.page, totalPages, message: `Reading scanned page ${page.page} of ${totalPages ?? '?'}` });
          const text = await deps.ocr(localPath, page.page);
          if (text && text.trim()) {
            await countOcrPage(sql, file.workspace_id, new Date());
            blocks = text
              .split(/\n{2,}/)
              .map((t) => t.replace(/\s+/g, ' ').trim())
              .filter(Boolean)
              .map((t) => ({ type: 'para' as const, text: t, page: page.page }));
          }
        }
        scanned.add(page.page);
      }
      if (!opening) opening = blocks.filter((b) => b.type === 'para').map((b) => b.text).join(' ').slice(0, 600);
      if (!file.thumb_key && file.kind !== 'pdf' && opening) await makeThumbnail(deps, file, localPath, title, opening);
      for (const b of blocks) pending.push(...chunker.push(b));
      lastIndex = page.index;
      const message =
        page.progress.unit === 'page'
          ? `Reading page ${page.progress.done} of ${page.progress.total}`
          : page.progress.unit === 'row'
            ? `Reading row ${page.progress.done.toLocaleString('en-IN')}`
            : `Reading… ${page.progress.done}%`;
      const progress = { stage: 'reading', page: page.page, totalPages, message, done: page.progress.done, total: page.progress.total, unit: page.progress.unit };
      if (pending.length >= BATCH_SIZE) {
        countChars(pending);
        const s = await writeBatch(deps, file, pending, { index: lastIndex, chunker: chunker.state(), scanned: [...scanned] }, progress);
        embedded += s.embedded;
        reused += s.reused;
        pending = [];
      }
      if (Date.now() - lastNotify > 400) {
        lastNotify = Date.now();
        await publish(sql, { fileId, documentIds: docIds, status: 'processing', stage: 'reading', page: page.page, totalPages, message });
      }
    }
    pending.push(...chunker.finish());
    if (pending.length) {
      countChars(pending);
      const s = await writeBatch(deps, file, pending, { index: lastIndex, chunker: chunker.state(), scanned: [...scanned] }, { stage: 'finishing', message: 'Finishing…' });
      embedded += s.embedded;
      reused += s.reused;
    }

    // FAQs from a two-column Q/A sheet.
    let faqCount = 0;
    if (meta.faqs?.length) faqCount = await importFaqs(sql, fileId, meta.faqs, deps.models);

    // "12 sections changed, 230 unchanged" when this file replaced an earlier version.
    let changed: { changed: number; unchanged: number } | null = null;
    if (file.meta.replaces) {
      const [r] = await sql<{ changed: number; unchanged: number }[]>`
        SELECT count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM chunks o WHERE o.file_id = ${file.meta.replaces} AND o.text_hash = n.text_hash))::int AS changed,
               count(*) FILTER (WHERE EXISTS (SELECT 1 FROM chunks o WHERE o.file_id = ${file.meta.replaces} AND o.text_hash = n.text_hash))::int AS unchanged
        FROM chunks n WHERE n.file_id = ${fileId}`;
      if (r) changed = r;
    }

    const sizes = await measureFile(sql, fileId);
    const newMeta: FileMeta = {
      ...file.meta,
      ...(meta.title && !file.meta.title ? { title: meta.title } : {}),
      ...(totalPages ? { pageCount: totalPages } : {}),
      ...(changed ? { changed } : {}),
      ...(scanned.size ? { ocrPages: scanned.size } : {}),
      ...(faqCount ? { faqs: faqCount } : {}),
    };
    await sql`
      UPDATE files SET status = 'ready', stage = NULL, checkpoint = NULL, error = NULL,
        page_count = ${totalPages}, text_bytes = ${sizes.textBytes}, search_bytes = ${sizes.searchBytes},
        chunk_count = ${sizes.chunks}, text_chars = ${sizes.textChars}, meta = ${sql.json(newMeta as never)}, processed_at = now(), updated_at = now(),
        progress = ${sql.json({ stage: 'ready', message: 'Ready' } as never)}
      WHERE id = ${fileId}`;
    await bumpBotsForFile(sql, fileId);
    const n = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
    const msg = changed
      ? `${n(changed.changed, 'section')} changed, ${changed.unchanged} unchanged`
      : faqCount
        ? `Added ${n(faqCount, 'FAQ')}`
        : `Ready: ${n(sizes.chunks, 'passage')}`;
    await publish(sql, { fileId, documentIds: docIds, status: 'ready', stage: null, page: totalPages, totalPages, message: msg, chunks: sizes.chunks, changed });
    log.info({ fileId, chunks: sizes.chunks, embedded, reused, pages: totalPages, ms: Date.now() - startedAt }, 'file ready');
    return 'done';
  } catch (err) {
    if (signal.aborted) throw err;
    const friendly = err instanceof ExtractError ? err.friendly : 'Something went wrong while reading this file. Please try again.';
    log.error({ fileId, err: (err as Error).message }, 'ingest failed');
    if (err instanceof PagesLimitError) {
      await stopForPages(sql, fileId, friendly);
      await publish(sql, { fileId, documentIds: docIds, status: 'failed', stage: null, page: null, totalPages: null, message: friendly });
      // Passages written before the stop may have been in answers.
      await bumpBotsForFile(sql, fileId);
      return 'done';
    }
    if (err instanceof ExtractError) {
      await sql`UPDATE files SET status = 'failed', stage = NULL, error = ${friendly}, updated_at = now() WHERE id = ${fileId}`;
      await publish(sql, { fileId, documentIds: docIds, status: 'failed', stage: null, page: null, totalPages: null, message: friendly });
      return 'done';
    }
    throw err;
  } finally {
    if (localPath) await rm(localPath, { force: true });
    await lockConn`SELECT pg_advisory_unlock(hashtext(${fileId}))`.catch(() => undefined);
    lockConn.release();
  }
}

/**
 * A read that would pass the plan's text pages: its passages, vocabulary and checkpoint go, so uploading the file
 * again reads it from the start (a resumed read would add file_terms frequencies twice). Existing documents keep
 * answering.
 */
async function stopForPages(sql: Sql, fileId: string, friendly: string): Promise<void> {
  await sql.begin(async (tx: TxSql) => {
    await tx`DELETE FROM chunks WHERE file_id = ${fileId}`;
    await tx`DELETE FROM file_terms WHERE file_id = ${fileId}`;
    await tx`
      UPDATE files SET status = 'failed', stage = NULL, error = ${friendly}, checkpoint = NULL, progress = '{}'::jsonb, text_chars = 0,
        chunk_count = 0, text_bytes = 0, search_bytes = 0, meta = meta || '{"pagesLimit": true}'::jsonb, updated_at = now()
      WHERE id = ${fileId}`;
  });
}

/** Marks a file failed for good (after the job ran out of retries). */
export async function markFailed(sql: Sql, fileId: string, message: string): Promise<void> {
  await sql`UPDATE files SET status = 'failed', stage = NULL, error = ${message}, updated_at = now() WHERE id = ${fileId} AND status <> 'ready'`;
  const docIds = await documentIds(sql, fileId);
  await publish(sql, { fileId, documentIds: docIds, status: 'failed', stage: null, page: null, totalPages: null, message });
}
