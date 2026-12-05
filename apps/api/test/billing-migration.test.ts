/** Migration 004 on a database that already has rows: the defaults old workspaces and questions get, and text pages
 *  backfilled from the chunks. It runs in a throwaway database, never the shared one, and drops it afterwards. */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Sql } from '@sutra/db';
import { config } from '../src/config';
import { RUN } from './helpers';

const DIR = new URL('../../../packages/db/migrations/', import.meta.url);
const NAME = `sutra_migtest_${RUN.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
const DAY = 86_400_000;

let admin: Sql;
let db: Sql | null = null;

beforeAll(async () => {
  admin = createDb(config.databaseUrl, { max: 1 });
  await admin.unsafe(`CREATE DATABASE ${NAME}`);
  const url = new URL(config.databaseUrl);
  url.pathname = `/${NAME}`;
  db = createDb(url.toString(), { max: 1 });
});

afterAll(async () => {
  await db?.end();
  await admin.unsafe(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await admin.end();
});

const run = (sql: Sql, file: string) => sql.unsafe(readFileSync(new URL(file, DIR), 'utf8'));

describe('migration 004 on existing rows', () => {
  it('gives old rows the defaults and backfills text pages from the chunks', async () => {
    const sql = db!;
    for (const f of ['001_init.sql', '002_resumable_uploads.sql', '003_halfvec.sql']) await run(sql, f);
    const startedAt = new Date(Date.now() - 3 * DAY);
    const [w] = await sql<{ id: string }[]>`INSERT INTO workspaces (name, created_at) VALUES ('Old shop', ${startedAt}) RETURNING id`;
    const [b] = await sql<{ id: string }[]>`
      INSERT INTO bots (workspace_id, name, slug, publishable_key) VALUES (${w!.id}, 'Old bot', 'old-bot', 'pk_test_made-up-key') RETURNING id`;
    const [f] = await sql<{ id: string }[]>`
      INSERT INTO files (workspace_id, sha256, kind, mime, size_bytes) VALUES (${w!.id}, ${Buffer.from('ab', 'hex')}, 'text', 'text/plain', 3001) RETURNING id`;
    // Two chunks, 3,001 characters in all: two text pages.
    for (const [ord, text] of [[0, 'a'.repeat(3000)], [1, 'b']] as const) {
      await sql`
        INSERT INTO chunks (file_id, ord, char_start, char_end, text, text_hash, word_count)
        VALUES (${f!.id}, ${ord}, ${ord * 3000}, ${ord * 3000 + text.length}, ${text}, ${Buffer.from([ord])}, 1)`;
    }
    const [q] = await sql<{ id: number }[]>`
      INSERT INTO questions (bot_id, text, norm, outcome) VALUES (${b!.id}, 'Old question', 'old question', 'sure') RETURNING id`;

    await run(sql, '004_billing.sql');

    const [ws] = await sql<{ billing_status: string; plan: string | null; trial_started_at: Date; trial_ends_at: Date }[]>`
      SELECT billing_status, plan, trial_started_at, trial_ends_at FROM workspaces WHERE id = ${w!.id}`;
    expect(ws?.billing_status).toBe('trialing');
    expect(ws?.plan).toBeNull();
    expect(ws!.trial_ends_at.getTime() - ws!.trial_started_at.getTime()).toBe(14 * DAY);
    const [file] = await sql<{ text_chars: number; text_pages: number }[]>`SELECT text_chars, text_pages FROM files WHERE id = ${f!.id}`;
    expect(file).toEqual({ text_chars: 3001, text_pages: 2 });
    const [question] = await sql<{ usage_month_id: number | null; refunded: boolean }[]>`SELECT usage_month_id, refunded FROM questions WHERE id = ${q!.id}`;
    expect(question).toEqual({ usage_month_id: null, refunded: false });
  });
});
