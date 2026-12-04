/**
 * How close the HNSW vector search comes to an exact scan, for the eval questions over the built-in library.
 * The index is shared by every workspace and filtered to one assistant's files, so its recall falls as other
 * workspaces grow; this measures the top 50 the engine uses against an exact scan, per setting.
 *
 *   cd apps/api && node ../../node_modules/tsx/dist/cli.mjs src/cli/vector-recall.ts
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toVector } from '@sutra/db';
import { REPO_ROOT } from '../config';
import { createContext } from '../context';

const ctx = await createContext({ role: 'cli', models: ['embed'], threads: 2, poolSize: 2 });
for (let i = 0; i < 150 && !ctx.models.ready('embed'); i++) await new Promise((r) => setTimeout(r, 200));
const { sql } = ctx;
const files = (await sql<{ id: string }[]>`SELECT id FROM files WHERE workspace_id IS NULL`).map((r) => r.id);
const [{ all = 0, mine = 0 } = {}] = await sql<{ all: number; mine: number }[]>`
  SELECT count(*)::int AS all, count(*) FILTER (WHERE file_id = ANY(${files}::uuid[]))::int AS mine FROM chunks WHERE embedding IS NOT NULL`;
const questions = (JSON.parse(readFileSync(join(REPO_ROOT, 'eval/questions.json'), 'utf8')) as { question: string }[]).map((q) => q.question);
const vectors: string[] = [];
for (const q of questions) vectors.push(toVector((await ctx.models.embed([q], 'query'))[0]!));

const top50 = (setup: string[], v: string) =>
  sql.begin(async (tx) => {
    for (const s of setup) await tx.unsafe(s);
    const t = performance.now();
    const rows = await tx<{ id: number }[]>`
      SELECT c.id FROM chunks c WHERE c.file_id = ANY(${files}::uuid[]) AND c.embedding IS NOT NULL
      ORDER BY c.embedding <=> ${v}::halfvec LIMIT 50`;
    return { ids: rows.map((r) => r.id), ms: performance.now() - t };
  });
const pct = (xs: number[], p: number) => xs.sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)]!;

const exact = [];
for (const v of vectors) exact.push(await top50(['SET LOCAL enable_indexscan = off'], v));
console.log(`${questions.length} questions; ${mine} library passages among ${all} vectors in the index`);
console.log(`exact scan: median ${pct(exact.map((e) => e.ms), 50).toFixed(1)} ms, p95 ${pct(exact.map((e) => e.ms), 95).toFixed(1)} ms`);
const settings: [string, string[]][] = [
  ['pgvector defaults (no iterative scan, ef_search 40)', ['SET LOCAL hnsw.iterative_scan = off', 'SET LOCAL hnsw.ef_search = 40']],
  ['iterative strict_order, ef_search 100', ['SET LOCAL hnsw.iterative_scan = strict_order', 'SET LOCAL hnsw.ef_search = 100']],
  ['iterative strict_order, ef_search 200', ['SET LOCAL hnsw.iterative_scan = strict_order', 'SET LOCAL hnsw.ef_search = 200']],
  ['as the app connects (packages/db)', []],
];
for (const [label, setup] of settings) {
  let found = 0;
  let returned = 0;
  const ms: number[] = [];
  for (let i = 0; i < vectors.length; i++) {
    const r = await top50(setup, vectors[i]!);
    const want = new Set(exact[i]!.ids);
    found += r.ids.filter((id) => want.has(id)).length;
    returned += r.ids.length;
    ms.push(r.ms);
  }
  const total = exact.reduce((n, e) => n + e.ids.length, 0);
  console.log(`${label}: ${((found / total) * 100).toFixed(1)}% of the exact top 50 (${(returned / vectors.length).toFixed(1)} rows a question), median ${pct(ms, 50).toFixed(1)} ms, p95 ${pct(ms, 95).toFixed(1)} ms`);
}
await sql.end();
