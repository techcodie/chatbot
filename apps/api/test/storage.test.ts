/**
 * Storage: content addressing, garbage collection after deletes, resumable reading, re-embedding only what
 * changed, and the hourly housekeeping. Runs against the local Postgres and MinIO in throwaway "__test__" workspaces.
 * Files are read by calling ingestFile directly (never through the queue), with a fake embedder.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { originalKey } from '@sutra/storage';
import { createContext, type AppContext } from '../src/context';
import { ingestFile, type Checkpoint, type FileMeta, type IngestDeps } from '../src/ingest/pipeline';
import { createBot } from '../src/services/bots';
import { addDocumentFromPath, gcFile, purgeDeleted, purgeDocument, restoreDocument, softDeleteDocument } from '../src/services/files';
import { runHousekeeping } from '../src/services/housekeeping';
import { createWorkspace, dropStale, dropWorkspace, prose, RUN, StubModels } from './helpers';

let ctx: AppContext | null = null;
let models: StubModels;
let deps: IngestDeps;
let dir = '';
const workspaces: string[] = [];

function db(): AppContext {
  if (!ctx) throw new Error('no database connection');
  return ctx;
}

beforeAll(async () => {
  ctx = await createContext({ role: 'cli', models: [], threads: 1, poolSize: 6 });
  models = new StubModels();
  deps = { sql: ctx.sql, store: ctx.store, models, log: ctx.log };
  dir = await mkdtemp(join(tmpdir(), 'sutra-storage-test-'));
  await dropStale(ctx.sql, ctx.store);
});

afterAll(async () => {
  if (ctx) {
    for (const ws of workspaces) await dropWorkspace(ctx.sql, ctx.store, ws);
    await ctx.sql.end();
  }
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function workspace(label: string): Promise<string> {
  const id = await createWorkspace(db().sql, label);
  workspaces.push(id);
  return id;
}

async function bot(workspaceId: string, label: string): Promise<string> {
  return (await createBot(db().sql, workspaceId, `__test__ ${label} ${RUN}`)).id;
}

async function local(name: string, text: string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, text);
  return path;
}

function add(workspaceId: string, botId: string, path: string, extra: { title?: string; replacesFileId?: string } = {}) {
  return addDocumentFromPath(db().sql, db().store, {
    workspaceId,
    botId,
    categoryId: null,
    localPath: path,
    filename: path.split('/').pop() ?? 'document.txt',
    title: extra.title ?? 'Test document',
    replacesFileId: extra.replacesFileId ?? null,
  });
}

interface FileState {
  status: string;
  checkpoint: Checkpoint | null;
  chunk_count: number;
  storage_key: string | null;
  thumb_key: string | null;
  sha: string;
  meta: FileMeta;
}

async function fileState(id: string): Promise<FileState | null> {
  const [f] = await db().sql<FileState[]>`
    SELECT status, checkpoint, chunk_count, storage_key, thumb_key, encode(sha256, 'hex') AS sha, meta FROM files WHERE id = ${id}`;
  return f ?? null;
}

async function chunks(fileId: string) {
  return db().sql<{ ord: number; heading: string | null; text: string; char_start: number; char_end: number; has_vector: boolean }[]>`
    SELECT ord, heading, text, char_start, char_end, embedding IS NOT NULL AS has_vector FROM chunks WHERE file_id = ${fileId} ORDER BY ord`;
}

async function stored(key: string | null): Promise<boolean> {
  return key ? (await db().store.head(key)) !== null : false;
}

async function documentExists(id: string): Promise<boolean> {
  const [d] = await db().sql`SELECT 1 FROM documents WHERE id = ${id}`;
  return !!d;
}

async function keysUnder(prefix: string): Promise<string[]> {
  const keys: string[] = [];
  for await (const o of db().store.list(prefix)) keys.push(o.key);
  return keys.sort();
}

const signal = () => new AbortController().signal;

describe('content-addressed storage', () => {
  it('stores the same bytes once per workspace, however many bots and documents use them', async () => {
    const ws = await workspace('dedupe');
    const [botA, botB] = [await bot(ws, 'dedupe a'), await bot(ws, 'dedupe b')];
    const path = await local(`notes-${RUN}.txt`, prose(1, 20).join('\n\n'));

    const first = await add(ws, botA, path);
    expect(first).toMatchObject({ reusedFile: false, duplicate: false, kind: 'txt', status: 'queued' });
    const second = await add(ws, botB, path, { title: 'Same file, other bot' });
    expect(second).toMatchObject({ fileId: first.fileId, reusedFile: true, duplicate: false });
    expect(second.documentId).not.toBe(first.documentId);
    const again = await add(ws, botA, path, { title: 'Uploaded twice' });
    expect(again).toMatchObject({ fileId: first.fileId, documentId: first.documentId, duplicate: true });

    const [{ n } = { n: -1 }] = await db().sql<{ n: number }[]>`SELECT count(*)::int AS n FROM files WHERE workspace_id = ${ws}`;
    expect(n).toBe(1);
    const f = await fileState(first.fileId);
    expect(f?.storage_key).toBe(originalKey(ws, f?.sha ?? ''));
    expect(await keysUnder(`ws/${ws}/`)).toEqual([f?.storage_key]);
  });

  it('keeps workspaces apart: the same bytes in another workspace get their own file', async () => {
    const [ws1, ws2] = [await workspace('apart one'), await workspace('apart two')];
    const path = await local(`shared-${RUN}.txt`, prose(2, 10).join('\n\n'));
    const a = await add(ws1, await bot(ws1, 'apart one'), path);
    const b = await add(ws2, await bot(ws2, 'apart two'), path);
    expect(b.fileId).not.toBe(a.fileId);
    expect(b.reusedFile).toBe(false);
    const [fa, fb] = [await fileState(a.fileId), await fileState(b.fileId)];
    expect(fa?.sha).toBe(fb?.sha);
    expect(fb?.storage_key).toBe(originalKey(ws2, fb?.sha ?? ''));
    expect(await stored(fa?.storage_key ?? null)).toBe(true);
    expect(await stored(fb?.storage_key ?? null)).toBe(true);
  });
});

describe('deleting documents', () => {
  it('keeps the stored file while any document uses it, and removes it with its thumbnail and passages after the last purge', async () => {
    const ws = await workspace('gc');
    const [bot1, bot2] = [await bot(ws, 'gc one'), await bot(ws, 'gc two')];
    const path = await local(`care-${RUN}.txt`, prose(3, 20).join('\n\n'));
    const d1 = await add(ws, bot1, path);
    const d2 = await add(ws, bot2, path);
    expect(d2.fileId).toBe(d1.fileId);
    expect(await ingestFile(deps, d1.fileId, signal())).toBe('done');
    const f = await fileState(d1.fileId);
    expect(f?.status).toBe('ready');
    expect(f?.thumb_key).toBeTruthy();
    expect(await stored(f?.storage_key ?? null)).toBe(true);
    expect(await stored(f?.thumb_key ?? null)).toBe(true);

    // A soft delete can be undone, so nothing is removed yet.
    expect(await softDeleteDocument(db().sql, ws, d1.documentId)).toBe(true);
    expect(await gcFile(db().sql, db().store, d1.fileId)).toBe(false);
    expect(await stored(f?.storage_key ?? null)).toBe(true);

    // Purging one document: the other bot still uses the file.
    await purgeDocument(db().sql, db().store, d1.documentId);
    expect(await documentExists(d1.documentId)).toBe(false);
    expect(await fileState(d1.fileId)).not.toBeNull();
    expect(await stored(f?.storage_key ?? null)).toBe(true);
    expect(await stored(f?.thumb_key ?? null)).toBe(true);

    // Undo works inside the window.
    expect(await softDeleteDocument(db().sql, ws, d2.documentId)).toBe(true);
    expect(await restoreDocument(db().sql, ws, d2.documentId)).toBe(true);
    expect(await documentExists(d2.documentId)).toBe(true);

    // After the undo window, the purge removes the last document, the original, the thumbnail and the passages.
    expect(await softDeleteDocument(db().sql, ws, d2.documentId)).toBe(true);
    await db().sql`UPDATE documents SET deleted_at = now() - interval '5 minutes' WHERE id = ${d2.documentId}`;
    await purgeDeleted(db().sql, db().store, 60);
    expect(await documentExists(d2.documentId)).toBe(false);
    expect(await fileState(d1.fileId)).toBeNull();
    expect(await stored(f?.storage_key ?? null)).toBe(false);
    expect(await stored(f?.thumb_key ?? null)).toBe(false);
    expect(await chunks(d1.fileId)).toHaveLength(0);
  });

  it('does not purge a document deleted moments ago (the undo window)', async () => {
    const ws = await workspace('undo window');
    const b = await bot(ws, 'undo window');
    const d = await add(ws, b, await local(`recent-${RUN}.txt`, prose(4, 5).join('\n\n')));
    expect(await softDeleteDocument(db().sql, ws, d.documentId)).toBe(true);
    await purgeDeleted(db().sql, db().store, 60);
    expect(await documentExists(d.documentId)).toBe(true);
    expect(await stored((await fileState(d.fileId))?.storage_key ?? null)).toBe(true);
  });
});

describe('resumable reading', () => {
  it('continues an interrupted read from its checkpoint: no duplicate passages, same result as an uninterrupted read', async () => {
    const [crashWs, cleanWs] = [await workspace('resume'), await workspace('resume clean')];
    // About 20,000 words: ten virtual pages of 40 paragraphs, so the reader writes several batches.
    const path = await local(`long-handbook-${RUN}.txt`, prose(5, 400).join('\n\n'));
    const crashed = await add(crashWs, await bot(crashWs, 'resume'), path);
    const clean = await add(cleanWs, await bot(cleanWs, 'resume clean'), path);

    // The process "dies" while embedding the second batch: the first batch and its checkpoint are saved.
    models.reset();
    models.failOnCall = 2;
    await expect(ingestFile(deps, crashed.fileId, signal())).rejects.toThrow('simulated crash');
    const mid = await fileState(crashed.fileId);
    expect(mid?.status).toBe('processing');
    expect(mid?.checkpoint?.index).toBeGreaterThanOrEqual(0);
    const written = (await chunks(crashed.fileId)).length;
    expect(written).toBeGreaterThan(0);

    models.reset();
    expect(await ingestFile(deps, crashed.fileId, signal())).toBe('done');
    const resumedEmbeds = models.inputs.length;

    models.reset();
    expect(await ingestFile(deps, clean.fileId, signal())).toBe('done');
    const cleanEmbeds = models.inputs.length;

    const resumed = await chunks(crashed.fileId);
    const reference = await chunks(clean.fileId);
    expect(reference.length).toBeGreaterThan(written);
    expect(resumed.map((c) => c.ord)).toEqual(reference.map((_, i) => i));
    expect(resumed).toEqual(reference);
    expect(resumed.every((c) => c.has_vector)).toBe(true);
    // The second attempt read only what the first had not saved.
    expect(cleanEmbeds).toBe(reference.length);
    expect(resumedEmbeds).toBe(reference.length - written);
    expect(await fileState(crashed.fileId)).toMatchObject({ status: 'ready', checkpoint: null, chunk_count: reference.length });

    // A finished file is not read again.
    expect(await ingestFile(deps, crashed.fileId, signal())).toBe('skipped');
  });
});

describe('replacing a document', () => {
  it('re-embeds only the passages that changed', async () => {
    const ws = await workspace('replace');
    const b = await bot(ws, 'replace');
    const paragraphs = prose(6, 60);
    const v1 = await add(ws, b, await local(`policy-v1-${RUN}.txt`, paragraphs.join('\n\n')), { title: 'Policy' });
    models.reset();
    expect(await ingestFile(deps, v1.fileId, signal())).toBe('done');
    const total = (await chunks(v1.fileId)).length;
    expect(total).toBeGreaterThan(5);
    expect(models.inputs).toHaveLength(total);

    // Version 2: one word changed in one paragraph (same word count, so passage boundaries stay put).
    const edited = [...paragraphs];
    edited[30] = (edited[30] ?? '').replace(/^((?:\S+ ){4})\S+/, '$1altered');
    expect(edited[30]).not.toBe(paragraphs[30]);
    const v2 = await add(ws, b, await local(`policy-v2-${RUN}.txt`, edited.join('\n\n')), { title: 'Policy', replacesFileId: v1.fileId });
    expect(v2.fileId).not.toBe(v1.fileId);
    models.reset();
    expect(await ingestFile(deps, v2.fileId, signal())).toBe('done');

    expect(models.inputs).toHaveLength(1);
    expect(models.inputs[0]).toContain('altered');
    const after = await fileState(v2.fileId);
    expect(after?.meta.changed).toEqual({ changed: 1, unchanged: total - 1 });
    expect(after?.meta.replaces).toBe(v1.fileId);
    expect((await chunks(v2.fileId)).every((c) => c.has_vector)).toBe(true);
  });
});

describe('replacing a document while the old version is in the trash', () => {
  it('keeps the old version until the new one has been read, even past the undo window', async () => {
    const ws = await workspace('replace-trash');
    const b = await bot(ws, 'replace-trash');
    const paragraphs = prose(7, 40);
    const v1 = await add(ws, b, await local(`rules-v1-${RUN}.txt`, paragraphs.join('\n\n')), { title: 'Rules' });
    expect(await ingestFile(deps, v1.fileId, signal())).toBe('done');
    const total = (await chunks(v1.fileId)).length;

    // The new version is queued and the old one goes to the trash, as when an upload completes.
    const edited = [...paragraphs];
    edited[20] = (edited[20] ?? '').replace(/^((?:\S+ ){4})\S+/, '$1revised');
    const v2 = await add(ws, b, await local(`rules-v2-${RUN}.txt`, edited.join('\n\n')), { title: 'Rules', replacesFileId: v1.fileId });
    expect(await softDeleteDocument(db().sql, ws, v1.documentId)).toBe(true);
    await db().sql`UPDATE documents SET deleted_at = now() - interval '5 minutes' WHERE id = ${v1.documentId}`;

    // Reading the new version takes longer than the undo window: the purge leaves the old version alone.
    await purgeDeleted(db().sql, db().store, 60);
    expect(await documentExists(v1.documentId)).toBe(true);
    expect(await chunks(v1.fileId)).toHaveLength(total);

    models.reset();
    expect(await ingestFile(deps, v2.fileId, signal())).toBe('done');
    expect(models.inputs).toHaveLength(1);
    expect((await fileState(v2.fileId))?.meta.changed).toEqual({ changed: 1, unchanged: total - 1 });

    // Once the new version is read, the old one is purged as usual.
    await purgeDeleted(db().sql, db().store, 60);
    expect(await documentExists(v1.documentId)).toBe(false);
    expect(await fileState(v1.fileId)).toBeNull();
  });
});

describe('collecting a stored file', () => {
  it('keeps an object that a file row has taken again by the time the old row is collected', async () => {
    const ws = await workspace('regain');
    const b = await bot(ws, 'regain');
    const { sql, store } = db();
    const gone = await add(ws, b, await local(`regain-old-${RUN}.txt`, prose(41, 4).join('\n\n')));
    const key = (await fileState(gone.fileId))?.storage_key ?? null;
    const other = await add(ws, b, await local(`regain-new-${RUN}.txt`, prose(42, 4).join('\n\n')));
    // Staged: keys are content addresses, so the same bytes uploaded again are stored under the same key by a new row.
    await sql`UPDATE files SET storage_key = ${key} WHERE id = ${other.fileId}`;
    await sql`DELETE FROM documents WHERE id = ${gone.documentId}`;
    expect(await gcFile(sql, store, gone.fileId)).toBe(true);
    expect(await fileState(gone.fileId)).toBeNull();
    expect(await stored(key)).toBe(true);
  });
});

describe('housekeeping', () => {
  it('removes stored files nothing uses, uploads left unfinished for a day, and questions past the retention period', async () => {
    const ws = await workspace('housekeeping');
    const b = await bot(ws, 'housekeeping');
    const { sql, store } = db();

    // A stored file that no document points at any more (made 20 minutes ago).
    const orphan = await add(ws, b, await local(`orphan-${RUN}.txt`, prose(31, 6).join('\n\n')));
    const orphanKey = (await fileState(orphan.fileId))?.storage_key ?? null;
    expect(await stored(orphanKey)).toBe(true);
    await sql`DELETE FROM documents WHERE id = ${orphan.documentId}`;
    await sql`UPDATE files SET created_at = now() - interval '20 minutes' WHERE id = ${orphan.fileId}`;
    // A file still in use, which must stay.
    const kept = await add(ws, b, await local(`kept-${RUN}.txt`, prose(32, 6).join('\n\n')));
    await sql`UPDATE files SET created_at = now() - interval '20 minutes' WHERE id = ${kept.fileId}`;

    // An upload that stalled 25 hours ago, and one still going.
    const tmpKey = `uploads/${ws}/stale-${RUN}`;
    await store.putBuffer(tmpKey, Buffer.from('first part'));
    const [stale] = await sql<{ id: string }[]>`
      INSERT INTO uploads (workspace_id, bot_id, filename, size_bytes, part_size, tmp_key, status, updated_at)
      VALUES (${ws}, ${b}, 'big.pdf', 1000, 1000, ${tmpKey}, 'uploading', now() - interval '25 hours') RETURNING id`;
    const [fresh] = await sql<{ id: string }[]>`
      INSERT INTO uploads (workspace_id, bot_id, filename, size_bytes, part_size, tmp_key, status)
      VALUES (${ws}, ${b}, 'big.pdf', 1000, 1000, ${`uploads/${ws}/fresh-${RUN}`}, 'uploading') RETURNING id`;

    // Questions: this workspace keeps them 30 days.
    await sql`UPDATE workspaces SET retention_days = 30 WHERE id = ${ws}`;
    await sql`INSERT INTO questions (bot_id, text, norm, outcome, created_at) VALUES
      (${b}, 'old question', 'old question', 'none', now() - interval '31 days'),
      (${b}, 'recent question', 'recent question', 'none', now() - interval '29 days')`;

    const report = await runHousekeeping(db());
    expect(report.orphanFiles).toBeGreaterThanOrEqual(1);
    expect(report.staleUploads).toBeGreaterThanOrEqual(1);
    expect(report.oldQuestions).toBeGreaterThanOrEqual(1);

    expect(await fileState(orphan.fileId)).toBeNull();
    expect(await stored(orphanKey)).toBe(false);
    expect(await fileState(kept.fileId)).not.toBeNull();
    const statuses = await sql<{ id: string; status: string }[]>`SELECT id, status FROM uploads WHERE id IN (${stale!.id}, ${fresh!.id})`;
    expect(Object.fromEntries(statuses.map((u) => [u.id, u.status]))).toEqual({ [stale!.id]: 'expired', [fresh!.id]: 'uploading' });
    expect(await stored(tmpKey)).toBe(false);
    const left = await sql<{ text: string }[]>`SELECT text FROM questions WHERE bot_id = ${b} ORDER BY text`;
    expect(left.map((q) => q.text)).toEqual(['recent question']);
  });
});
