import PgBoss from 'pg-boss';
import { config } from './config';
import type { Logger } from './log';

export const Q_INGEST = 'ingest';
export const Q_HOUSEKEEPING = 'housekeeping';
/** The billing tick (services/billing/tick.ts): every 15 minutes, only while billing is on. */
export const Q_BILLING = 'billing';

export interface IngestJob {
  fileId: string;
}

/** pg-boss on the same Postgres. Only the worker supervises and runs schedules. */
export async function startBoss(role: 'api' | 'worker' | 'cli', log: Logger): Promise<PgBoss> {
  const boss = new PgBoss({
    connectionString: config.databaseUrl,
    schema: 'pgboss',
    max: role === 'worker' ? 4 : 2,
    application_name: `sutra-${role}-jobs`,
    supervise: role === 'worker',
    schedule: role === 'worker',
  });
  boss.on('error', (err: Error) => log.error({ err: err.message }, 'job queue error'));
  await boss.start();
  await boss.createQueue(Q_INGEST, {
    name: Q_INGEST,
    retryLimit: 5,
    retryDelay: 5,
    retryBackoff: true,
    // Job time limit: a file must be read within two hours.
    expireInSeconds: 2 * 60 * 60,
  });
  await boss.createQueue(Q_HOUSEKEEPING, { name: Q_HOUSEKEEPING, retryLimit: 1, expireInSeconds: 30 * 60 });
  await boss.createQueue(Q_BILLING, { name: Q_BILLING, policy: 'singleton', retryLimit: 0, expireInSeconds: 10 * 60 });
  return boss;
}

/** `startAfterSeconds` and `priority` put a read off (pg-boss fetches by priority desc, then creation time). */
export async function enqueueIngest(boss: PgBoss, fileId: string, opts: { startAfterSeconds?: number; priority?: number } = {}): Promise<void> {
  await boss.send(Q_INGEST, { fileId } satisfies IngestJob, {
    retryLimit: 5,
    retryDelay: 5,
    retryBackoff: true,
    ...(opts.startAfterSeconds !== undefined ? { startAfter: opts.startAfterSeconds } : {}),
    ...(opts.priority !== undefined ? { priority: opts.priority } : {}),
  });
}

/** An OCR read past the month's number gave its reader slot back (§1.9): it starts again about a minute later, at
 *  background priority, so files waiting by then are read first. */
export async function requeueDeferred(boss: PgBoss, fileId: string): Promise<void> {
  await enqueueIngest(boss, fileId, { startAfterSeconds: Math.round((config.billing.ocrBatch * config.billing.ocrSlowMs) / 1000), priority: -1 });
}
