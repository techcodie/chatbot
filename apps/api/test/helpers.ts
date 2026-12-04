/**
 * Shared helpers for the storage and API tests. They run against the local Postgres and MinIO,
 * inside throwaway workspaces whose names start with "__test__", and never load the real models.
 */
import { createHash, randomBytes } from 'node:crypto';
import type PgBoss from 'pg-boss';
import type { Sql } from '@sutra/db';
import { EMBED_DIM, ModelHub, type ModelJob } from '@sutra/engine/models';
import type { ObjectStore } from '@sutra/storage';
import { config } from '../src/config';

/** Unique per test run, so names, emails and documents never collide with earlier runs. */
export const RUN = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;

export const TEST_PREFIX = '__test__';

/** A deterministic, normalised vector: the same text (ignoring case and punctuation) gives the same vector. */
export function fakeVector(text: string): Float32Array {
  const key = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const v = new Float32Array(EMBED_DIM);
  let block = Buffer.alloc(0);
  for (let i = 0; i < EMBED_DIM; i++) {
    if (i % 32 === 0) block = createHash('sha256').update(`${key}:${i / 32}`).digest();
    v[i] = ((block[i % 32] ?? 0) - 127.5) / 127.5;
  }
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < v.length; i++) v[i] = (v[i] ?? 0) / norm;
  return v;
}

/**
 * A model hub with only a fake embedding model: it counts what it embeds, can be switched off
 * (as when the model failed to download), and can fail on a chosen call to simulate a crash.
 */
export class StubModels extends ModelHub {
  embedOn = true;
  calls = 0;
  inputs: string[] = [];
  failOnCall: number | null = null;

  constructor() {
    super({ cacheDir: config.modelsDir, threads: 1 });
  }

  override ready(job: ModelJob): boolean {
    return job === 'embed' && this.embedOn;
  }

  override async embed(texts: string[]): Promise<Float32Array[]> {
    this.calls++;
    if (this.failOnCall !== null && this.calls === this.failOnCall) throw new Error('simulated crash while embedding');
    this.inputs.push(...texts);
    return texts.map(fakeVector);
  }

  reset(): void {
    this.calls = 0;
    this.inputs = [];
    this.failOnCall = null;
  }
}

/** Stands in for pg-boss: records the files that would have been queued, so tests read them directly. */
export function stubBoss(): { boss: PgBoss; sent: string[] } {
  const sent: string[] = [];
  const fake = {
    send: async (_queue: string, data: { fileId?: string }): Promise<string> => {
      if (data.fileId) sent.push(data.fileId);
      return 'stub-job';
    },
  };
  return { boss: fake as unknown as PgBoss, sent };
}

/** Small deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VOCAB = 'silk velvet linen cotton brocade hem seam needle thread stitch dye wash press fold drape sleeve collar cuff lining pattern tailor bodice skirt doublet gown stage actor scene costume fabric weave loom zari tissue muslin steam brush hanger'.split(' ');

/**
 * Paragraphs of exactly `wordsPer` words in sentences of ten words. The second word of each
 * paragraph is unique ("ref4n17"), so no two paragraphs, and no two passages, are the same.
 */
export function prose(seed: number, paragraphs: number, wordsPer = 50): string[] {
  const r = rng(seed);
  const out: string[] = [];
  for (let p = 0; p < paragraphs; p++) {
    const words = Array.from({ length: wordsPer }, () => VOCAB[Math.floor(r() * VOCAB.length)] ?? 'silk');
    words[1] = `ref${seed}n${p}`;
    const sentences: string[] = [];
    for (let i = 0; i < words.length; i += 10) {
      const s = words.slice(i, i + 10);
      s[0] = (s[0] ?? '').charAt(0).toUpperCase() + (s[0] ?? '').slice(1);
      sentences.push(s.join(' ') + '.');
    }
    out.push(sentences.join(' '));
  }
  return out;
}

/** A multipart/form-data body: the fields first, then the file (the order the upload routes expect). */
export function multipart(fields: Record<string, string>, file: { name: string; content: Buffer | string; type?: string }): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----sutra-test-${randomBytes(8).toString('hex')}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type ?? 'application/octet-stream'}\r\n\r\n`));
  parts.push(typeof file.content === 'string' ? Buffer.from(file.content) : file.content);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

export async function createWorkspace(sql: Sql, label: string): Promise<string> {
  const [w] = await sql<{ id: string }[]>`INSERT INTO workspaces (name) VALUES (${`${TEST_PREFIX} ${label} ${RUN}`}) RETURNING id`;
  if (!w) throw new Error('workspace not created');
  return w.id;
}

async function deletePrefix(store: ObjectStore, prefix: string): Promise<void> {
  const keys: string[] = [];
  for await (const o of store.list(prefix)) keys.push(o.key);
  for (const k of keys) await store.delete(k);
}

/**
 * Removes a test workspace: its stored objects first, then every row (everything cascades from
 * the workspace). Refuses any workspace whose name does not start with "__test__".
 */
export async function dropWorkspace(sql: Sql, store: ObjectStore, workspaceId: string): Promise<void> {
  const [w] = await sql<{ name: string }[]>`SELECT name FROM workspaces WHERE id = ${workspaceId}`;
  if (!w || !w.name.startsWith(TEST_PREFIX)) return;
  const files = await sql<{ storage_key: string | null; thumb_key: string | null }[]>`
    SELECT storage_key, thumb_key FROM files WHERE workspace_id = ${workspaceId}`;
  for (const f of files) {
    if (f.storage_key) await store.delete(f.storage_key);
    if (f.thumb_key) await store.delete(f.thumb_key);
  }
  await deletePrefix(store, `ws/${workspaceId}/`);
  await deletePrefix(store, `thumbs/${workspaceId}/`);
  await sql`DELETE FROM workspaces WHERE id = ${workspaceId} AND starts_with(name, ${TEST_PREFIX})`;
}

/** Deletes test accounts (their sessions and memberships cascade). */
export async function dropUsers(sql: Sql, emails: string[]): Promise<void> {
  const mine = emails.map((e) => e.toLowerCase()).filter((e) => e.startsWith(TEST_PREFIX));
  if (mine.length) await sql`DELETE FROM users WHERE lower(email) = ANY(${mine}::text[])`;
}

/** Workspaces and accounts left behind by an earlier run that crashed (older than an hour). */
export async function dropStale(sql: Sql, store: ObjectStore): Promise<void> {
  const old = await sql<{ id: string }[]>`
    SELECT id FROM workspaces WHERE starts_with(name, ${TEST_PREFIX}) AND created_at < now() - interval '1 hour'`;
  for (const w of old) await dropWorkspace(sql, store, w.id);
  await sql`
    DELETE FROM users WHERE starts_with(email, ${TEST_PREFIX}) AND email LIKE '%@example.test' AND created_at < now() - interval '1 hour'`;
}

/** Distinct client addresses, so per-IP rate limits only bite where a test means them to. */
let ipCounter = 0;
export function nextIp(): string {
  ipCounter++;
  return `10.77.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
}
