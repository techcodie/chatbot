import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { cacheSize } from '../services/ask';

const startedAt = Date.now();

/** Liveness and readiness. /readyz names what is degraded in plain words. */
export async function healthRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/healthz', { schema: { hide: true } }, async () => ({ ok: true, uptimeSeconds: Math.round((Date.now() - startedAt) / 1000) }));

  app.get('/readyz', { schema: { hide: true } }, async (_req, reply) => {
    const checks: Record<string, { ok: boolean; ms: number; detail?: string }> = {};
    const time = async (name: string, fn: () => Promise<unknown>) => {
      const t0 = performance.now();
      try {
        await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), 2000))]);
        checks[name] = { ok: true, ms: Math.round(performance.now() - t0) };
      } catch (err) {
        checks[name] = { ok: false, ms: Math.round(performance.now() - t0), detail: (err as Error).message.slice(0, 120) };
      }
    };
    await Promise.all([time('database', () => ctx.sql`SELECT 1`), time('storage', () => ctx.store.ping())]);
    const [jobs] = await ctx.sql<{ queued: number; active: number; failed: number }[]>`
      SELECT count(*) FILTER (WHERE state IN ('created', 'retry'))::int AS queued,
             count(*) FILTER (WHERE state = 'active')::int AS active,
             count(*) FILTER (WHERE state = 'failed' AND completed_on > now() - interval '1 day')::int AS failed
      FROM pgboss.job WHERE name = 'ingest'`.catch(() => [{ queued: -1, active: -1, failed: -1 }]);
    const models = ctx.models.statuses().map((m) => ({ job: m.job, state: m.state, loadMs: m.loadMs }));
    const degraded: string[] = [];
    if (!ctx.models.ready('embed')) degraded.push('Meaning search is off: answers use keyword search only.');
    if (!ctx.models.ready('rerank')) degraded.push('Re-ranking is off: answers may be less precise.');
    const ok = Object.values(checks).every((c) => c.ok);
    reply.code(ok ? 200 : 503);
    return {
      ok,
      degraded,
      checks,
      models,
      jobs,
      answerCacheEntries: cacheSize(),
      memoryMb: Math.round(process.memoryUsage().rss / 1048576),
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    };
  });
}
