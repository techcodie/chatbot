/** Plans and billing, stage 2: online checkout, cancelling, requests, and the Razorpay webhook (spec §4.1). */
import { Type, type Static } from '@sinclair/typebox';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { CheckoutBody, PackCheckoutBody, PlanRequestBody } from '@sutra/shared';
import type { AppContext } from '../context';
import type { SessionUser } from '../lib/auth';
import { limits } from '../lib/ratelimit';
import { assertRazorpayMode, billingOffError, cancelPlan, requireOwner, startPackCheckout, startSubscriptionCheckout } from '../services/billing/checkout';
import { billingMode } from '../services/billing/mode';
import { createPlanRequest } from '../services/billing/requests';
import { handleRazorpayWebhook } from '../services/billing/webhook';
import { HttpError, noStore, requireCsrf, requireUser } from './util';

const PlanT = Type.Union([Type.Literal('starter'), Type.Literal('growth'), Type.Literal('pro'), Type.Literal('business')]);
const PeriodT = Type.Union([Type.Literal('monthly'), Type.Literal('quarterly'), Type.Literal('annual')]);
const AnswerPackT = Type.Union([Type.Literal('answers-1000'), Type.Literal('answers-5000')]);
const StoragePackT = Type.Union([Type.Literal('storage-10gb'), Type.Literal('storage-50gb')]);
const NoteT = Type.Optional(Type.String({ maxLength: 500 }));

const CheckoutT = Type.Object({ plan: PlanT, period: PeriodT }, { additionalProperties: false });
const PackCheckoutT = Type.Object({ pack: AnswerPackT }, { additionalProperties: false });
const RequestT = Type.Union([
  Type.Object({ kind: Type.Literal('plan'), plan: PlanT, period: PeriodT, note: NoteT }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal('pack'), pack: AnswerPackT, note: NoteT }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal('storage'), pack: StoragePackT, note: NoteT }, { additionalProperties: false }),
]);

const TOO_MANY = 'You have tried this several times just now. Please wait a minute.';

/** Session, CSRF, the mode, the owner and the workspace's rate, in that order: the owner check comes before the rate, so
 *  another member's refused requests never use up the owner's tries. */
async function payer(ctx: AppContext, req: FastifyRequest, limiter: 'billingCheckout' | 'billingCancel' | 'billingRequest', checkMode: () => void): Promise<SessionUser> {
  const user = requireUser(req);
  requireCsrf(req);
  checkMode();
  await requireOwner(ctx.sql, user);
  if (limits[limiter].take(`ws:${user.workspaceId}`)) throw new HttpError(429, TOO_MANY, 'rate_limited');
  return user;
}

function anyBillingMode(): void {
  if (billingMode() === 'off') throw billingOffError();
}

export async function billingPayRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.post<{ Body: Static<typeof CheckoutT> }>('/api/billing/checkout', { schema: { hide: true, body: CheckoutT } }, async (req, reply) => {
    const user = await payer(ctx, req, 'billingCheckout', assertRazorpayMode);
    noStore(reply);
    return startSubscriptionCheckout(ctx, user, req.body satisfies CheckoutBody);
  });

  app.post<{ Body: Static<typeof PackCheckoutT> }>('/api/billing/packs/checkout', { schema: { hide: true, body: PackCheckoutT } }, async (req, reply) => {
    const user = await payer(ctx, req, 'billingCheckout', assertRazorpayMode);
    noStore(reply);
    return startPackCheckout(ctx, user, req.body satisfies PackCheckoutBody);
  });

  app.post('/api/billing/cancel', { schema: { hide: true } }, async (req, reply) => {
    const user = await payer(ctx, req, 'billingCancel', anyBillingMode);
    noStore(reply);
    return cancelPlan(ctx, user);
  });

  app.post<{ Body: Static<typeof RequestT> }>('/api/billing/requests', { schema: { hide: true, body: RequestT } }, async (req, reply) => {
    const user = await payer(ctx, req, 'billingRequest', anyBillingMode);
    noStore(reply);
    return createPlanRequest(ctx, user, req.body satisfies PlanRequestBody);
  });

  await app.register(async (child) => {
    // The signature covers the exact bytes, so this route keeps the body as a Buffer. Overriding the default JSON
    // parser is allowed inside a child context (fastify 5 content-type-parser.js existingParser) and stays there.
    child.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    child.post('/v1/billing/razorpay/webhook', { schema: { hide: true } }, async (req, reply) => {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const out = await handleRazorpayWebhook(ctx, raw, req.headers);
      // Never the body: it is the customer's payment.
      if (out.status === 400) req.log.warn({ ip: req.ip }, 'razorpay webhook refused');
      return reply.code(out.status).send(out.body);
    });
  });
}
