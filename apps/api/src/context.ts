import { createDb, migrate, type Sql } from '@sutra/db';
import { ModelHub, type ModelJob } from '@sutra/engine/models';
import { createS3Store, storageConfigFromEnv, type ObjectStore } from '@sutra/storage';
import { config } from './config';
import { createLogger, type Logger } from './log';

export interface AppContext {
  sql: Sql;
  store: ObjectStore;
  models: ModelHub;
  log: Logger;
}

export interface ContextOptions {
  role: 'api' | 'worker' | 'cli';
  models: ModelJob[];
  threads: number;
  poolSize?: number;
}

/** Connects to Postgres and object storage, runs migrations, and loads the requested models. */
export async function createContext(opts: ContextOptions): Promise<AppContext> {
  const log = createLogger(`sutra-${opts.role}`);
  const sql = createDb(config.databaseUrl, { max: opts.poolSize ?? 10, appName: `sutra-${opts.role}` });
  await migrate(sql, (m) => log.info(m));
  const store = createS3Store(storageConfigFromEnv());
  await store.ensureBucket();
  const models = new ModelHub({
    cacheDir: config.modelsDir,
    threads: opts.threads,
    onEvent: (kind, detail) => {
      log.warn({ kind, detail }, 'model event');
      // Recorded so the dashboard and /readyz can say that answers run on keywords only.
      void sql`INSERT INTO system_events (kind, detail) VALUES (${kind}, ${detail})`.catch(() => undefined);
    },
  });
  if (opts.models.length) await models.load(opts.models);
  return { sql, store, models, log };
}
