/** Plans and billing, stage 1: the public mode and the signed-in workspace's billing state. */
import type { FastifyInstance } from 'fastify';
import type { PublicBillingConfig } from '@sutra/shared';
import type { AppContext } from '../context';
import { billingMode, billingOn, razorpayReady, recordMode } from '../services/billing/mode';
import { billingState } from '../services/billing/view';
import { noStore, requireUser } from './util';

export async function billingRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  // The first start with billing on records the switch-on and moves the trials (§1.3); off records off.
  await recordMode(ctx.sql, new Date());
  const mode = billingMode();
  if (mode === 'razorpay' && !razorpayReady()) {
    ctx.log.error({ mode }, 'billing is on in razorpay mode but RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET or RAZORPAY_WEBHOOK_SECRET is missing; online payment is off');
  } else if (billingOn()) {
    ctx.log.info({ mode }, 'billing is on');
  }

  /** The web app's server components ask this, so the mode lives in one place: the API that enforces it. */
  app.get('/v1/billing/public', { schema: { hide: true } }, async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=60');
    const out: PublicBillingConfig = { mode: billingMode() };
    return out;
  });

  app.get('/api/billing', { schema: { hide: true } }, async (req, reply) => {
    const user = requireUser(req);
    noStore(reply);
    return billingState(ctx, user);
  });
}
