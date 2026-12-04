import postgres from 'postgres';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Sql = postgres.Sql<Record<string, never>>;
export type TxSql = postgres.TransactionSql<Record<string, never>>;
export type AnySql = Sql | TxSql;

export interface DbOptions {
  max?: number;
  appName?: string;
}

/** Creates a pooled connection. Numeric types that fit come back as JS numbers. */
export function createDb(url: string, opts: DbOptions = {}): Sql {
  return postgres(url, {
    max: opts.max ?? 10,
    idle_timeout: 30,
    connect_timeout: 10,
    prepare: true,
    onnotice: () => undefined,
    connection: {
      application_name: opts.appName ?? 'sutra',
      // Vector search uses one HNSW index shared by every workspace, filtered to one assistant's files. By default
      // the index hands back its 40 nearest rows and only then is the filter applied, so similar passages in other
      // workspaces could leave an assistant with few vector results: the merged-stage eval fell from 76.3% to
      // 61.3% with 3,169 load-test passages in another workspace. Iterative scans keep reading until LIMIT rows
      // pass the filter; with a candidate list of 400 the top 50 matched an exact scan for all 80 eval questions
      // (100 matched 85%), at a median of 1.0 ms (DECISIONS → Engine).
      'hnsw.iterative_scan': 'strict_order',
      'hnsw.ef_search': '400',
    },
    types: {
      bigint: {
        to: 20,
        from: [20],
        serialize: (v: number | bigint | string) => String(v),
        parse: (v: string) => {
          const n = Number(v);
          return Number.isSafeInteger(n) ? n : Number(v);
        },
      },
    },
  }) as unknown as Sql;
}

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

/** Applies every migration in order, each in its own transaction. Safe to run repeatedly. */
export async function migrate(sql: Sql, log: (msg: string) => void = () => undefined): Promise<string[]> {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(727274)`;
    await tx`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
  });
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const applied: string[] = [];
  for (const f of files) {
    const text = readFileSync(join(MIGRATIONS_DIR, f), 'utf8');
    // Transaction-scoped lock: the API and the worker may start at the same moment.
    const did = await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(727274)`;
      const seen = await tx`SELECT 1 FROM schema_migrations WHERE name = ${f}`;
      if (seen.length) return false;
      await tx.unsafe(text);
      await tx`INSERT INTO schema_migrations (name) VALUES (${f})`;
      return true;
    });
    if (did) {
      log(`migration applied: ${f}`);
      applied.push(f);
    }
  }
  return applied;
}

/** pgvector literal for a Float32Array / number[] embedding. */
export function toVector(v: ArrayLike<number>): string {
  let s = '[';
  for (let i = 0; i < v.length; i++) {
    if (i) s += ',';
    s += (v[i] as number).toFixed(6);
  }
  return s + ']';
}

/** Parses a pgvector text value ("[0.1,0.2]") into a Float32Array. */
export function parseVector(text: string): Float32Array {
  const body = text.trim().replace(/^\[/, '').replace(/\]$/, '');
  if (!body) return new Float32Array();
  const parts = body.split(',');
  const out = new Float32Array(parts.length);
  for (let i = 0; i < parts.length; i++) out[i] = Number(parts[i]);
  return out;
}

export { postgres };
