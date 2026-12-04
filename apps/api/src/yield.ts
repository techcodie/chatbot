import { execFile } from 'node:child_process';
import type { Sql } from '@sutra/db';
import type { Logger } from './log';

/**
 * Reading yields to answers. While the API is answering visitors it says so on a Postgres channel (at most every
 * 5 s). On macOS the reader then moves itself to background priority, which keeps it on the efficiency cores, and
 * returns to full speed 10 s after the last signal: a book read while nobody asks goes at full speed. Elsewhere
 * the reader's nice 19 does the same job (and `cpu_shares` in docker-compose.prod.yml between containers).
 * Measured in RUN-REPORT, Tier B2 item 9. SUTRA_WORKER_BACKGROUND=0 turns the macOS switch off.
 */
export const ANSWERING_CHANNEL = 'sutra_answering';
const SIGNAL_EVERY_MS = 5_000;
const QUIET_AFTER_MS = 10_000;

let lastSignal = 0;

/** API side: called when an answer starts. Cheap: one NOTIFY per 5 s at most, errors ignored. */
export function signalAnswering(sql: Sql): void {
  const now = Date.now();
  if (now - lastSignal < SIGNAL_EVERY_MS) return;
  lastSignal = now;
  sql.notify(ANSWERING_CHANNEL, '1').catch(() => undefined);
}

/** Reader side: listens for the signal and switches the process between background and normal priority. */
export async function yieldToAnswers(sql: Sql, log: Logger): Promise<void> {
  if (process.platform !== 'darwin' || process.env.SUTRA_WORKER_BACKGROUND === '0') return;
  let background = false;
  let until = 0;
  const set = (on: boolean) => {
    background = on;
    execFile('taskpolicy', [on ? '-b' : '-B', '-p', String(process.pid)], (err) => {
      if (err) log.warn({ err: err.message }, 'could not change the reader priority');
    });
  };
  await sql.listen(ANSWERING_CHANNEL, () => {
    until = Date.now() + QUIET_AFTER_MS;
    if (!background) set(true);
  });
  setInterval(() => {
    if (background && Date.now() > until) set(false);
  }, 1000).unref();
}
