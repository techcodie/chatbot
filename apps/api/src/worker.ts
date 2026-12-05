/**
 * The document reader. Runs as its own process at the lowest OS priority (and, on macOS, at background priority
 * while visitors are being answered), with at most two files at a time and fewer model threads, so answers stay
 * fast while a big book is being read.
 */
import { setPriority } from 'node:os';
import type PgBoss from 'pg-boss';
import { config } from './config';
import { createContext } from './context';
import { ingestFile, markFailed } from './ingest/pipeline';
import { enqueueIngest, Q_BILLING, Q_HOUSEKEEPING, Q_INGEST, requeueDeferred, startBoss, type IngestJob } from './jobs';
import { billingOn, recordMode } from './services/billing/mode';
import { runBillingTick } from './services/billing/tick';
import { purgeDeleted } from './services/files';
import { runHousekeeping } from './services/housekeeping';
import { createOcr } from './services/ocr';
import { yieldToAnswers } from './yield';

try {
  setPriority(19);
} catch {
  // Not permitted on some systems; the job limit still protects answers.
}

const ctx = await createContext({ role: 'worker', models: ['embed'], threads: config.workerThreads, poolSize: 6 });
const { sql, log } = ctx;
// While visitors are being answered, the reader steps back further (src/yield.ts).
await yieldToAnswers(sql, log);
const boss = await startBoss('worker', log);
const ocr = createOcr(log);

/** Jobs that were mid-file when the previous worker stopped are handed back for retry; they resume from their checkpoint. */
async function recoverInterrupted(b: PgBoss): Promise<void> {
  const active = await sql<{ id: string; file_id: string | null; last_try: boolean }[]>`
    SELECT id, data->>'fileId' AS file_id, retry_count >= retry_limit AS last_try FROM pgboss.job WHERE name = ${Q_INGEST} AND state = 'active'`;
  if (active.length) {
    // A file that was on its last try when the reader stopped is not read again: it may be what stopped it (too big
    // for the memory limit, or a crash in a parser), and the orphan check below would give it fresh tries for ever.
    for (const r of active) {
      if (r.last_try && r.file_id) {
        await markFailed(sql, r.file_id, 'Reading this file was cut short several times. It may be damaged or too large to read: try a smaller copy.');
        log.warn({ fileId: r.file_id }, 'stopped retrying a file that was being read whenever the reader stopped');
      }
    }
    await b.fail(Q_INGEST, active.map((r) => r.id));
    log.info({ jobs: active.length }, 'returned interrupted ingest jobs to the queue');
  }
  // Files left "queued/processing" without any live job (e.g. the queue was cleared): enqueue again.
  const orphans = await sql<{ id: string }[]>`
    SELECT f.id FROM files f
    WHERE f.status IN ('queued', 'processing')
      AND NOT EXISTS (SELECT 1 FROM pgboss.job j WHERE j.name = ${Q_INGEST} AND j.state IN ('created', 'retry', 'active') AND j.data->>'fileId' = f.id::text)`;
  for (const o of orphans) await enqueueIngest(b, o.id);
  if (orphans.length) log.info({ files: orphans.length }, 're-queued files without a job');
}

await recoverInterrupted(boss);

const controllers = new Set<AbortController>();
for (let i = 0; i < config.ingestConcurrency; i++) {
  await boss.work<IngestJob>(Q_INGEST, { batchSize: 1, pollingIntervalSeconds: 1, includeMetadata: true }, async ([job]) => {
    if (!job) return;
    const ctrl = new AbortController();
    controllers.add(ctrl);
    try {
      const result = await ingestFile({ ...ctx, ocr }, job.data.fileId, ctrl.signal);
      // OCR past the month's number: queued again for later, and this job completes so the slot is free.
      if (result === 'deferred') await requeueDeferred(boss, job.data.fileId);
    } catch (err) {
      if (job.retryCount >= job.retryLimit) {
        await markFailed(sql, job.data.fileId, 'Something went wrong while reading this file. Please upload it again.');
        return;
      }
      throw err;
    } finally {
      controllers.delete(ctrl);
    }
  });
}

await boss.work(Q_HOUSEKEEPING, { batchSize: 1, pollingIntervalSeconds: 30 }, async () => {
  await runHousekeeping(ctx);
});
await boss.schedule(Q_HOUSEKEEPING, '17 * * * *');

// Plans and billing: record the mode in every mode (a switch-on moves the trials). Only with billing on is the tick
// scheduled and polled; pg-boss keeps schedules in its schema, so switching off must remove it.
await recordMode(sql, new Date());
if (billingOn()) {
  await boss.work(Q_BILLING, { batchSize: 1, pollingIntervalSeconds: 30 }, async () => {
    await runBillingTick(ctx);
  });
  await boss.schedule(Q_BILLING, '*/15 * * * *', {}, { tz: 'Asia/Kolkata' });
} else {
  await boss.unschedule(Q_BILLING);
}

// Deleted documents are purged once their undo window has passed.
const purgeTimer = setInterval(() => {
  purgeDeleted(sql, ctx.store, 60).catch((err: Error) => log.error({ err: err.message }, 'purge failed'));
}, 20_000);

log.info({ concurrency: config.ingestConcurrency, threads: config.workerThreads }, 'worker ready');

async function shutdown(signal: string): Promise<void> {
  log.info({ signal }, 'worker stopping');
  clearInterval(purgeTimer);
  for (const c of controllers) c.abort();
  await boss.stop({ graceful: true, timeout: 5000 }).catch(() => undefined);
  await sql.end({ timeout: 2 }).catch(() => undefined);
  await ocr.close();
  await ctx.models.dispose();
  // The event loop drains on its own (process.exit() makes onnxruntime abort on macOS).
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
