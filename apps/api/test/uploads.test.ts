/**
 * Resumable uploads (browser -> object storage in parts) and "Save space" (keep the text only),
 * through buildApp + inject. Parts are PUT with fetch to the same presigned URLs a browser gets,
 * so this talks to the real MinIO. No real models: a fake embedder stands in, and ingest jobs are
 * recorded instead of queued. Every account and workspace is "__test__…" and removed afterwards.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { storageConfigFromEnv } from '@sutra/storage';
import { buildApp } from '../src/app';
import { createContext, type AppContext } from '../src/context';
import { EventHub } from '../src/events';
import { ingestFile } from '../src/ingest/pipeline';
import { sign } from '../src/lib/security';
import { dropStale, dropUsers, dropWorkspace, multipart, nextIp, prose, RUN, StubModels, stubBoss } from './helpers';

let ctx: AppContext | null = null;
let app: FastifyInstance;
let models: StubModels;
const queue = stubBoss();
const workspaces: string[] = [];
const emails: string[] = [];
const MiB = 1024 * 1024;

function db(): AppContext {
  if (!ctx) throw new Error('no database connection');
  return ctx;
}

beforeAll(async () => {
  ctx = await createContext({ role: 'api', models: [], threads: 1, poolSize: 8 });
  models = new StubModels();
  ctx.models = models;
  await dropStale(ctx.sql, ctx.store);
  app = await buildApp({ ctx, boss: queue.boss, hub: new EventHub(ctx.sql, ctx.log) });
  await app.ready();
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) {
    for (const ws of workspaces) {
      // Staged parts live under uploads/<workspace>/ until an upload is finished or cancelled.
      for (const mp of await ctx.store.listMultipartUploads(`uploads/${ws}/`)) await ctx.store.abortMultipart(mp.key, mp.uploadId);
      for await (const o of ctx.store.list(`uploads/${ws}/`)) await ctx.store.delete(o.key);
      await dropWorkspace(ctx.sql, ctx.store, ws);
    }
    await dropUsers(ctx.sql, emails);
    await ctx.sql.end();
  }
});

// ------------------------------------------------------------------------------------- helpers

interface Account {
  cookie: string;
  workspaceId: string;
  ip: string;
}

interface UploadOut {
  uploadId: string;
  partSize: number;
  partCount: number;
  size: number;
  status: string;
}

interface CompleteOut {
  uploadId: string;
  documentId: string;
  fileId: string;
  kind: string;
  status: string;
  reusedFile: boolean;
  duplicate: boolean;
  restoredOriginal: boolean;
  replaced: string | null;
  repeated: boolean;
}

interface DocOut {
  id: string;
  fileId: string;
  status: string;
  chunks: number;
  hasOriginal: boolean;
  storedBytes: number;
  sizeBytes: number;
}

interface SaveSpaceOut {
  documentId: string;
  freedBytes: number;
  hasOriginal: boolean;
  blocked: { code: string; message: string } | null;
  shared: { id: string; title: string; botName: string; inTrash: boolean }[];
  usage: { total: number; quota: number };
}

const CSRF = { 'x-sutra-csrf': '1' };

function json<T>(res: LightMyRequestResponse): T {
  return res.json<T>();
}

function call(who: Account, method: InjectOptions['method'], url: string, payload?: InjectOptions['payload'], csrf = true): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url,
    ...(payload !== undefined ? { payload } : {}),
    headers: csrf ? CSRF : {},
    cookies: { sutra_session: who.cookie },
    remoteAddress: who.ip,
  });
}

async function signup(label: string): Promise<Account> {
  const email = `__test__up-${label}-${RUN}@example.test`;
  const ip = nextIp();
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: { email, password: 'correct horse battery staple', name: `Uploader ${label}`, workspace: `__test__ up-${label} ${RUN}` },
    headers: CSRF,
    remoteAddress: ip,
  });
  expect(res.statusCode, res.body).toBe(200);
  const out = json<{ workspace: { id: string } }>(res);
  workspaces.push(out.workspace.id);
  emails.push(email);
  const cookie = res.cookies.find((c) => c.name === 'sutra_session')?.value;
  if (!cookie) throw new Error('no session cookie');
  return { cookie, workspaceId: out.workspace.id, ip };
}

async function newBot(who: Account, name: string): Promise<string> {
  const res = await call(who, 'POST', '/api/bots', { name });
  expect(res.statusCode, res.body).toBe(200);
  return json<{ id: string }>(res).id;
}

/**
 * A small real PDF: one page of Helvetica text, padded to `padTo` bytes with an unused stream of
 * random bytes, so it is big enough to need several parts and is unique to this run.
 */
function makePdf(paragraphs: string[], padTo = 0): Buffer {
  const esc = (s: string) => s.replace(/([\\()])/g, '\\$1');
  const lines: string[] = [];
  for (const p of paragraphs) {
    let cur = '';
    for (const w of p.split(' ')) {
      if (cur && `${cur} ${w}`.length > 95) {
        lines.push(cur);
        cur = w;
      } else cur = cur ? `${cur} ${w}` : w;
    }
    if (cur) lines.push(cur);
    lines.push('');
  }
  const content = `BT /F1 9 Tf 40 800 Td 11 TL\n${lines.map((l) => `(${esc(l)}) '`).join('\n')}\nET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ].map((o) => Buffer.from(o, 'latin1'));
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets: number[] = [];
  let pos = parts[0]!.length;
  const push = (b: Buffer) => {
    parts.push(b);
    pos += b.length;
  };
  objects.forEach((o, i) => {
    offsets.push(pos);
    push(Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from('\nendobj\n')]));
  });
  const padding = padTo - pos - 400;
  if (padding > 0) {
    offsets.push(pos);
    push(Buffer.concat([Buffer.from(`${offsets.length} 0 obj\n<< /Length ${padding} >>\nstream\n`), randomBytes(padding), Buffer.from('\nendstream\nendobj\n')]));
  }
  const xref = pos;
  const n = offsets.length + 1;
  push(Buffer.from(`xref\n0 ${n}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${n} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return Buffer.concat(parts);
}

function start(who: Account, botId: string, filename: string, size: number, extra: Record<string, unknown> = {}): Promise<LightMyRequestResponse> {
  return call(who, 'POST', `/api/bots/${botId}/uploads`, { filename, size, lastModified: 1_733_000_000_000, ...extra });
}

async function presign(who: Account, uploadId: string, partNumbers: number[]): Promise<Map<number, string>> {
  const res = await call(who, 'POST', `/api/uploads/${uploadId}/parts`, { partNumbers });
  expect(res.statusCode, res.body).toBe(200);
  return new Map(json<{ urls: { partNumber: number; url: string }[] }>(res).urls.map((u) => [u.partNumber, u.url]));
}

function slice(content: Buffer, up: UploadOut, n: number): Buffer {
  return content.subarray((n - 1) * up.partSize, Math.min(content.length, n * up.partSize));
}

/** PUTs parts straight to object storage, exactly as the browser does. */
async function putParts(who: Account, up: UploadOut, content: Buffer, partNumbers: number[]): Promise<void> {
  const urls = await presign(who, up.uploadId, partNumbers);
  for (const n of partNumbers) {
    const res = await fetch(urls.get(n)!, { method: 'PUT', body: slice(content, up, n) });
    expect(res.status, `part ${n}`).toBe(200);
  }
}

/** The whole resumable path: start, every part, complete. */
async function uploadInParts(who: Account, botId: string, filename: string, content: Buffer, extra: Record<string, unknown> = {}): Promise<CompleteOut> {
  const s = await start(who, botId, filename, content.length, extra);
  expect(s.statusCode, s.body).toBe(200);
  const up = json<UploadOut>(s);
  await putParts(who, up, content, Array.from({ length: up.partCount }, (_, i) => i + 1));
  const done = await call(who, 'POST', `/api/uploads/${up.uploadId}/complete`, {});
  expect(done.statusCode, done.body).toBe(200);
  return json<CompleteOut>(done);
}

async function read(fileId: string): Promise<void> {
  const { sql, store, log } = db();
  expect(await ingestFile({ sql, store, models, log }, fileId, new AbortController().signal)).toBe('done');
}

async function docs(who: Account, botId: string): Promise<DocOut[]> {
  return json<DocOut[]>(await call(who, 'GET', `/api/bots/${botId}/documents`));
}

// ------------------------------------------------------------------------------------- uploads

describe('resumable uploads', () => {
  it('sends a large file straight to storage in parts, resumes from the parts already there, and finishes it into a queued document', async () => {
    const a = await signup('parts');
    const botId = await newBot(a, 'Parts bot');
    const pdf = makePdf(prose(31, 8), 11 * MiB);

    const s = await start(a, botId, 'Costume catalogue.pdf', pdf.length);
    expect(s.statusCode, s.body).toBe(200);
    const up = json<UploadOut>(s);
    expect(up).toMatchObject({ partSize: 5 * MiB, partCount: 3, size: pdf.length, status: 'uploading' });

    // Part URLs point at the storage address browsers can reach, and carry the part's size in their signature.
    const urls = await presign(a, up.uploadId, [1, 2, 3]);
    expect(new URL(urls.get(1)!).origin).toBe(new URL(storageConfigFromEnv().publicEndpoint ?? '').origin);
    expect(new URL(urls.get(1)!).searchParams.get('X-Amz-SignedHeaders')).toContain('content-length');
    const tooBig = await fetch(urls.get(2)!, { method: 'PUT', body: Buffer.alloc(up.partSize + 1024, 1) });
    expect(tooBig.status).toBe(403);

    // The connection drops after parts 1 and 3: storage keeps them, and the server says which arrived.
    await putParts(a, up, pdf, [1, 3]);
    const status = await call(a, 'GET', `/api/uploads/${up.uploadId}`);
    expect(status.statusCode).toBe(200);
    const st = json<{ parts: { partNumber: number; size: number }[]; uploadedBytes: number; assembled: boolean }>(status);
    expect(st.parts.map((p) => p.partNumber)).toEqual([1, 3]);
    expect(st.uploadedBytes).toBe(up.partSize + (pdf.length - 2 * up.partSize));
    expect(st.assembled).toBe(false);
    // The open upload is listed for the assistant, with what a browser needs to match the file again.
    const open = json<{ uploadId: string; filename: string; size: number; lastModified: number }[]>(await call(a, 'GET', `/api/bots/${botId}/uploads`));
    expect(open).toEqual([expect.objectContaining({ uploadId: up.uploadId, filename: 'Costume catalogue.pdf', size: pdf.length, lastModified: 1_733_000_000_000 })]);

    // Finishing too early names the missing part instead of storing a broken file.
    const early = await call(a, 'POST', `/api/uploads/${up.uploadId}/complete`, {});
    expect(early.statusCode).toBe(409);
    expect(json<{ error: { code: string }; missing: number[] }>(early)).toMatchObject({ error: { code: 'missing_parts' }, missing: [2] });

    // Resume: only the missing part is sent.
    await putParts(a, up, pdf, [2]);
    const done = await call(a, 'POST', `/api/uploads/${up.uploadId}/complete`, {});
    expect(done.statusCode, done.body).toBe(200);
    const out = json<CompleteOut>(done);
    expect(out).toMatchObject({ kind: 'pdf', status: 'queued', reusedFile: false, duplicate: false, repeated: false });
    expect(queue.sent).toContain(out.fileId);

    // The document row exists in this bot, and the file is content-addressed by the SHA-256 of the whole upload.
    const { sql, store } = db();
    const sha = createHash('sha256').update(pdf).digest('hex');
    const [row] = await sql<{ bot_id: string; title: string; storage_key: string; size_bytes: number; stored_bytes: number; gzipped: boolean }[]>`
      SELECT d.bot_id, d.title, f.storage_key, f.size_bytes, f.stored_bytes, f.gzipped FROM documents d JOIN files f ON f.id = d.file_id WHERE d.id = ${out.documentId}`;
    expect(row).toMatchObject({ bot_id: botId, title: 'Costume catalogue', storage_key: `ws/${a.workspaceId}/${sha}`, size_bytes: pdf.length, stored_bytes: pdf.length, gzipped: false });
    expect((await store.head(row!.storage_key))?.size).toBe(pdf.length);
    // The staged copy is gone once the file is in the content-addressed store.
    expect(await store.head(`uploads/${a.workspaceId}/${up.uploadId}`)).toBeNull();
    expect((await docs(a, botId)).map((d) => d.id)).toEqual([out.documentId]);

    // A "complete" repeated after a dropped connection returns the same document.
    const again = await call(a, 'POST', `/api/uploads/${up.uploadId}/complete`, {});
    expect(again.statusCode).toBe(200);
    expect(json<CompleteOut>(again)).toMatchObject({ documentId: out.documentId, repeated: true });
    expect(json<unknown[]>(await call(a, 'GET', `/api/bots/${botId}/uploads`))).toEqual([]);

    // The same bytes in another assistant of the workspace are stored once.
    const otherBot = await newBot(a, 'Second bot');
    const twin = await uploadInParts(a, otherBot, 'catalogue-copy.pdf', pdf);
    expect(twin).toMatchObject({ fileId: out.fileId, reusedFile: true, duplicate: false });
  });

  it('gzips text sent in parts, like any text upload', async () => {
    const a = await signup('text');
    const botId = await newBot(a, 'Text bot');
    const words = prose(32, 40).join('\n\n');
    const text = Buffer.from(words.repeat(Math.ceil((6 * MiB) / Buffer.byteLength(words))));
    const out = await uploadInParts(a, botId, 'long-notes.txt', text);
    expect(out.kind).toBe('txt');
    const [f] = await db().sql<{ stored_bytes: number; gzipped: boolean }[]>`SELECT stored_bytes, gzipped FROM files WHERE id = ${out.fileId}`;
    expect(f?.gzipped).toBe(true);
    expect(f?.stored_bytes).toBeLessThan(text.length / 3);
  });

  it('checks size and type when an upload starts, and the real type by its first bytes when it finishes', async () => {
    const a = await signup('types');
    const botId = await newBot(a, 'Types bot');
    expect((await start(a, botId, 'holiday.mp4', 20 * MiB)).statusCode).toBe(400);
    expect((await start(a, botId, 'huge.pdf', 201 * MiB)).statusCode).toBe(413);
    expect((await start(a, botId, 'empty.pdf', 0)).statusCode).toBe(400);
    // Dashboard writes need the CSRF header.
    expect((await call(a, 'POST', `/api/bots/${botId}/uploads`, { filename: 'a.pdf', size: 10 }, false)).statusCode).toBe(403);

    // A PNG renamed to .pdf passes the name check but not the magic-byte check.
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), randomBytes(6 * MiB)]);
    const s = await start(a, botId, 'scan.pdf', png.length);
    const up = json<UploadOut>(s);
    await putParts(a, up, png, [1, 2]);
    const done = await call(a, 'POST', `/api/uploads/${up.uploadId}/complete`, {});
    expect(done.statusCode).toBe(400);
    expect(json<{ error: { code: string } }>(done).error.code).toBe('unreadable');
    const st = json<{ status: string; error: string }>(await call(a, 'GET', `/api/uploads/${up.uploadId}`));
    expect(st.status).toBe('failed');
    expect(st.error).toMatch(/not supported/);
    expect(await db().store.head(`uploads/${a.workspaceId}/${up.uploadId}`)).toBeNull();
    expect(await docs(a, botId)).toEqual([]);
  });

  it('cancels an upload and forgets its parts', async () => {
    const a = await signup('cancel');
    const botId = await newBot(a, 'Cancel bot');
    const content = makePdf(prose(33, 2), 6 * MiB);
    const up = json<UploadOut>(await start(a, botId, 'draft.pdf', content.length));
    await putParts(a, up, content, [1]);
    const del = await call(a, 'DELETE', `/api/uploads/${up.uploadId}`);
    expect(json<{ ok: boolean; status: string }>(del)).toEqual({ ok: true, status: 'aborted' });
    expect(json<{ status: string }>(await call(a, 'GET', `/api/uploads/${up.uploadId}`)).status).toBe('aborted');
    expect((await call(a, 'POST', `/api/uploads/${up.uploadId}/parts`, { partNumbers: [2] })).statusCode).toBe(410);
    expect((await call(a, 'POST', `/api/uploads/${up.uploadId}/complete`, {})).statusCode).toBe(410);
    expect(await db().store.listMultipartUploads(`uploads/${a.workspaceId}/${up.uploadId}`)).toEqual([]);
  });

  it('finishes more uploads at once than the database pool has connections', async () => {
    const a = await signup('many');
    const botId = await newBot(a, 'Many at once');
    // The test pool has 8 connections; each finish holds one for its lock while it works with the others.
    // Ten is also the most unfinished uploads a workspace may have.
    const ups: UploadOut[] = [];
    for (let i = 0; i < 10; i++) {
      const content = makePdf(prose(400 + i, 1));
      const s = await start(a, botId, `batch-${i}.pdf`, content.length);
      expect(s.statusCode, s.body).toBe(200);
      const up = json<UploadOut>(s);
      await putParts(a, up, content, [1]);
      ups.push(up);
    }
    const done = await Promise.all(ups.map((up) => call(a, 'POST', `/api/uploads/${up.uploadId}/complete`, {})));
    expect(done.map((r) => r.statusCode)).toEqual(ups.map(() => 200));
    expect((await docs(a, botId)).length).toBe(10);
  }, 30_000);

  it('sends a new version of a document in parts: it keeps the title and category, the old version goes to the trash, and reading knows what it replaces', async () => {
    const a = await signup('replace');
    const botId = await newBot(a, 'Replace bot');
    const otherBot = await newBot(a, 'Other bot');
    const cat = json<{ id: string }>(await call(a, 'POST', `/api/bots/${botId}/categories`, { name: 'Hire' })).id;
    const v1 = await uploadInParts(a, botId, 'hire-terms.pdf', makePdf(prose(34, 4), 6 * MiB), { categoryId: cat });
    await read(v1.fileId);
    expect((await call(a, 'PATCH', `/api/documents/${v1.documentId}`, { title: 'Hire terms 2026' })).statusCode).toBe(200);

    // Only a document of the same assistant can be replaced.
    expect((await start(a, otherBot, 'hire-terms-v2.pdf', 6 * MiB, { replaceDocumentId: v1.documentId })).statusCode).toBe(400);

    const v2 = await uploadInParts(a, botId, 'hire-terms-v2.pdf', makePdf(prose(34, 5), 6 * MiB), { replaceDocumentId: v1.documentId });
    expect(v2.replaced).toBe(v1.documentId);
    expect(v2.documentId).not.toBe(v1.documentId);
    expect(queue.sent).toContain(v2.fileId);
    const list = json<{ id: string; title: string; categoryId: string | null }[]>(await call(a, 'GET', `/api/bots/${botId}/documents`));
    expect(list.map((d) => ({ id: d.id, title: d.title, categoryId: d.categoryId }))).toEqual([{ id: v2.documentId, title: 'Hire terms 2026', categoryId: cat }]);
    const [f] = await db().sql<{ replaces: string | null }[]>`SELECT meta->>'replaces' AS replaces FROM files WHERE id = ${v2.fileId}`;
    expect(f?.replaces).toBe(v1.fileId);
    const [old] = await db().sql<{ trashed: boolean }[]>`SELECT deleted_at IS NOT NULL AS trashed FROM documents WHERE id = ${v1.documentId}`;
    expect(old?.trashed).toBe(true);
  });

  it("keeps an upload private to its workspace: another workspace cannot list, sign, finish or cancel it", async () => {
    const a = await signup('iso-a');
    const b = await signup('iso-b');
    const aBot = await newBot(a, 'A bot');
    const bBot = await newBot(b, 'B bot');
    const content = makePdf(prose(34, 2), 6 * MiB);
    const up = json<UploadOut>(await start(a, aBot, 'private.pdf', content.length));
    await putParts(a, up, content, [1, 2]);

    const attempts: [InjectOptions['method'], string, InjectOptions['payload']][] = [
      ['GET', `/api/uploads/${up.uploadId}`, undefined],
      ['GET', `/api/bots/${aBot}/uploads`, undefined],
      ['POST', `/api/uploads/${up.uploadId}/parts`, { partNumbers: [1] }],
      ['POST', `/api/uploads/${up.uploadId}/complete`, {}],
      ['DELETE', `/api/uploads/${up.uploadId}`, undefined],
      ['POST', `/api/bots/${aBot}/uploads`, { filename: 'planted.pdf', size: 6 * MiB }],
    ];
    for (const [method, url, payload] of attempts) {
      const res = await call(b, method, url, payload);
      expect(res.statusCode, `B ${method} ${url}`).toBe(404);
      expect(res.body).not.toContain('private.pdf');
    }
    expect(json<unknown[]>(await call(b, 'GET', `/api/bots/${bBot}/uploads`))).toEqual([]);

    // Untouched by B's attempts, A can still finish it.
    const done = await call(a, 'POST', `/api/uploads/${up.uploadId}/complete`, {});
    expect(done.statusCode, done.body).toBe(200);
    expect((await docs(a, aBot)).map((d) => d.id)).toEqual([json<CompleteOut>(done).documentId]);
    expect(await docs(b, bBot)).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------- save space

describe('save space', () => {
  it('shows what it frees, deletes the original, keeps the text, and the source viewer shows the text', async () => {
    const a = await signup('save');
    const botId = await newBot(a, 'Save bot');
    const pdf = makePdf(prose(41, 6), 7 * MiB);
    const out = await uploadInParts(a, botId, 'Dye book.pdf', pdf);
    await read(out.fileId);
    const before = (await docs(a, botId))[0]!;
    expect(before).toMatchObject({ status: 'ready', hasOriginal: true, storedBytes: pdf.length });
    expect(before.chunks).toBeGreaterThan(0);

    const preview = json<SaveSpaceOut>(await call(a, 'GET', `/api/documents/${out.documentId}/save-space`));
    expect(preview).toMatchObject({ documentId: out.documentId, freedBytes: pdf.length, hasOriginal: true, blocked: null, shared: [] });
    expect(preview.usage.total).toBeGreaterThan(0);

    const { sql, store } = db();
    const [chunk] = await sql<{ id: number; text: string }[]>`SELECT id, text FROM chunks WHERE file_id = ${out.fileId} ORDER BY ord LIMIT 1`;
    const token = sign({ b: botId, d: out.documentId, c: chunk!.id, r: null, t: chunk!.text.slice(0, 200), h: null }, 600);
    expect(json<{ document: { hasOriginal: boolean } }>(await app.inject({ method: 'GET', url: `/v1/source/${token}` })).document.hasOriginal).toBe(true);
    const key = `ws/${a.workspaceId}/${createHash('sha256').update(pdf).digest('hex')}`;
    const filesBefore = json<{ files: number }>(await call(a, 'GET', '/api/storage')).files;

    expect((await call(a, 'POST', `/api/documents/${out.documentId}/save-space`, {}, false)).statusCode).toBe(403);
    const saved = await call(a, 'POST', `/api/documents/${out.documentId}/save-space`, {});
    expect(saved.statusCode, saved.body).toBe(200);
    expect(json<{ freedBytes: number; documentIds: string[] }>(saved)).toMatchObject({ freedBytes: pdf.length, documentIds: [out.documentId] });

    // The original is gone from storage and from the meter; the text, passages and thumbnail stay.
    expect(await store.head(key)).toBeNull();
    expect(filesBefore - json<{ files: number }>(await call(a, 'GET', '/api/storage')).files).toBe(pdf.length);
    const after = (await docs(a, botId))[0]!;
    expect(after).toMatchObject({ status: 'ready', hasOriginal: false, storedBytes: 0, chunks: before.chunks, sizeBytes: pdf.length });

    // The source viewer falls back to the text view, with the passage; the PDF itself is no longer served.
    const view = json<{ document: { hasOriginal: boolean }; sections: { text: string; target: boolean }[] }>(await app.inject({ method: 'GET', url: `/v1/source/${token}` }));
    expect(view.document.hasOriginal).toBe(false);
    expect(view.sections.some((s) => s.target && s.text.includes('ref41n0'))).toBe(true);
    expect((await app.inject({ method: 'GET', url: `/v1/source/${token}/file` })).statusCode).toBe(404);

    // Twice is refused, and re-reading is impossible without the original.
    expect((await call(a, 'POST', `/api/documents/${out.documentId}/save-space`, {})).statusCode).toBe(409);

    // Uploading the same file again brings the original back, without reading anything twice.
    const back = await uploadInParts(a, botId, 'Dye book.pdf', pdf);
    expect(back).toMatchObject({ fileId: out.fileId, duplicate: true, restoredOriginal: true });
    expect((await store.head(key))?.size).toBe(pdf.length);
    expect((await docs(a, botId))[0]).toMatchObject({ hasOriginal: true, storedBytes: pdf.length });
  });

  it('frees a file shared by two documents once, makes both text only, and refuses library books', async () => {
    const a = await signup('shared');
    const first = await newBot(a, 'Front desk');
    const second = await newBot(a, 'Workroom');
    const text = prose(42, 10).join('\n\n');
    const up = (botId: string) => {
      const mp = multipart({}, { name: 'care.txt', content: text, type: 'text/plain' });
      return app.inject({ method: 'POST', url: `/api/bots/${botId}/documents`, payload: mp.payload, headers: { ...CSRF, ...mp.headers }, cookies: { sutra_session: a.cookie }, remoteAddress: a.ip });
    };
    const d1 = json<{ document: DocOut }>(await up(first)).document;
    const d2 = json<{ document: DocOut }>(await up(second)).document;
    expect(d2.fileId).toBe(d1.fileId);
    await read(d1.fileId);

    const preview = json<SaveSpaceOut>(await call(a, 'GET', `/api/documents/${d1.id}/save-space`));
    expect(preview.shared).toEqual([{ id: d2.id, title: 'care', botName: 'Workroom', inTrash: false }]);
    const [f] = await db().sql<{ stored_bytes: number }[]>`SELECT stored_bytes FROM files WHERE id = ${d1.fileId}`;
    expect(preview.freedBytes).toBe(f!.stored_bytes);

    const saved = json<{ freedBytes: number; documentIds: string[] }>(await call(a, 'POST', `/api/documents/${d1.id}/save-space`, {}));
    expect(saved.freedBytes).toBe(f!.stored_bytes);
    expect(saved.documentIds.sort()).toEqual([d1.id, d2.id].sort());
    expect((await docs(a, first))[0]?.hasOriginal).toBe(false);
    expect((await docs(a, second))[0]?.hasOriginal).toBe(false);

    // Library books are stored once for everyone: refused.
    expect((await call(a, 'POST', `/api/bots/${first}/library`, {})).statusCode).toBe(200);
    const book = json<(DocOut & { isLibrary: boolean })[]>(await call(a, 'GET', `/api/bots/${first}/documents`)).find((d) => d.isLibrary)!;
    const libPreview = json<SaveSpaceOut>(await call(a, 'GET', `/api/documents/${book.id}/save-space`));
    expect(libPreview.blocked?.code).toBe('library');
    const refused = await call(a, 'POST', `/api/documents/${book.id}/save-space`, {});
    expect(refused.statusCode).toBe(403);
    expect(json<{ error: { code: string } }>(refused).error.code).toBe('library');
    const [lib] = await db().sql<{ storage_key: string | null }[]>`SELECT storage_key FROM files WHERE id = ${book.fileId}`;
    expect(lib?.storage_key).not.toBeNull();

    // Another workspace can neither see nor use it.
    const b = await signup('shared-b');
    expect((await call(b, 'GET', `/api/documents/${d1.id}/save-space`)).statusCode).toBe(404);
    expect((await call(b, 'POST', `/api/documents/${book.id}/save-space`, {})).statusCode).toBe(404);
  });
});
