/**
 * The API process: dashboard API, public widget API, secret-key REST API and live events.
 * Models load in the background, so the API answers (keyword-only) from the first second.
 */
import { buildApp } from './app';
import { config } from './config';
import { createContext } from './context';
import { EventHub } from './events';
import { startBoss } from './jobs';

const ctx = await createContext({ role: 'api', models: [], threads: config.apiThreads, poolSize: 14 });
const { log } = ctx;
const boss = await startBoss('api', log);
const hub = new EventHub(ctx.sql, log);
await hub.start();

const app = await buildApp({ ctx, boss, hub });
await app.listen({ host: '127.0.0.1', port: config.apiPort });
log.info({ port: config.apiPort }, 'api listening');

void (async () => {
  await ctx.models.load(['embed', 'rerank', 'qa']);
  log.info({ models: ctx.models.statuses().map((m) => `${m.job}:${m.state}`) }, 'answer models ready');
  // Speech-to-text (for browsers without built-in recognition) loads last; it is optional.
  if (process.env.SUTRA_STT !== '0') await ctx.models.load(['stt']);
})().catch((err: Error) => log.error({ err: err.message }, 'model loading failed; answers fall back to keyword search'));

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, 'api stopping');
  const hard = setTimeout(() => process.exit(0), 8000);
  hard.unref();
  await app.close().catch(() => undefined);
  await boss.stop({ graceful: false, timeout: 2000 }).catch(() => undefined);
  await ctx.sql.end({ timeout: 2 }).catch(() => undefined);
  // Release model sessions and let the event loop drain: process.exit() makes onnxruntime abort on macOS.
  await ctx.models.dispose();
  process.exitCode = 0;
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
