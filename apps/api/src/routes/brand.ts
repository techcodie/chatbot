/**
 * "Match my website": the dashboard sends the owner's web address and gets back the brand colour, a
 * palette built from it, the font and a logo (packages/engine/src/brand.ts). Six scans a minute per
 * workspace; private addresses only where the crawler may read them too (config.allowPrivateCrawl).
 */
import type { FastifyInstance } from 'fastify';
import { scanBrand } from '@sutra/engine/brand';
import { ExtractError } from '@sutra/engine/extract/index';
import type { BrandScan } from '@sutra/shared';
import { config } from '../config';
import type { AppContext } from '../context';
import { limits } from '../lib/ratelimit';
import { HttpError, ownedBot, requireCsrf, requireUser } from './util';

/** The page, its stylesheets and the icon each have shorter limits of their own; this bounds the whole scan. */
const SCAN_DEADLINE_MS = 30_000;

/** The address to read: http or https only. Anything else is the owner's typing to fix, so a 400. */
function webAddress(v: unknown): URL {
  const typed = typeof v === 'string' ? v.trim().slice(0, 500) : '';
  let url: URL | null = null;
  try {
    url = new URL(typed);
  } catch {
    url = null;
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new HttpError(400, 'Enter the full address of your website, starting with https://', 'invalid');
  }
  return url;
}

export async function brandRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.post('/api/bots/:id/brand-scan', { schema: { hide: true } }, async (req): Promise<BrandScan> => {
    requireCsrf(req);
    const user = requireUser(req);
    await ownedBot(ctx.sql, user, (req.params as { id: string }).id);
    const url = webAddress((req.body as { url?: unknown } | null)?.url);
    const wait = limits.brandScan.take(`ws:${user.workspaceId}`);
    if (wait) throw new HttpError(429, `You have read several websites just now. Try again in ${wait} seconds.`, 'rate_limited');
    const started = Date.now();
    // The host, the time taken and the outcome only: never anything the page says.
    const logOutcome = (outcome: string) => req.log.info({ host: url.host, ms: Date.now() - started, outcome }, 'brand scan');
    try {
      const scan = await scanBrand(url.href, { allowPrivate: config.allowPrivateCrawl, signal: AbortSignal.timeout(SCAN_DEADLINE_MS) });
      logOutcome('ok');
      return scan;
    } catch (err) {
      if (!(err instanceof ExtractError)) throw err;
      logOutcome(err.message);
      throw new HttpError(422, err.friendly, 'scan');
    }
  });
}
