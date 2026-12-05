/** Stage 2: subscription and pack checkout and cancelling (spec §5.3), against a local mock of Razorpay's API. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { planById } from '@sutra/shared';
import { config } from '../src/config';
import type { SessionUser } from '../src/lib/auth';
import { startSubscriptionCheckout } from '../src/services/billing/checkout';
import { addMonthsIST } from '../src/services/billing/periods';
import { runBillingTick } from '../src/services/billing/tick';
import { mailRecorder, setBillingMode, setWorkspaceBilling, startHarness, type Account, type Harness } from './billing-helpers';
import { RUN } from './helpers';
import { MOCK_KEYS, startRazorpayMock, type RazorpayMock } from './razorpay-mock';

let h: Harness;
let mock: RazorpayMock;
let mail: ReturnType<typeof mailRecorder>;
let savedPlans: Record<string, unknown>[] = [];
const DAY = 86400_000;
const ONLINE = [['starter', 'monthly'], ['starter', 'quarterly'], ['starter', 'annual'], ['growth', 'monthly'], ['growth', 'quarterly'], ['pro', 'monthly'], ['business', 'monthly']] as const;

async function storePlans(): Promise<void> {
  for (const [plan, period] of ONLINE) {
    await h.ctx.sql`
      INSERT INTO provider_plans (account_mode, plan, period, amount_paise, provider_plan_id)
      VALUES ('test', ${plan}, ${period}, ${planById(plan).price[period] * 100}, ${`plan_mock_${plan}_${period}_${RUN}`}) ON CONFLICT DO NOTHING`;
  }
}

beforeAll(async () => {
  mock = await startRazorpayMock();
  setBillingMode('razorpay');
  h = await startHarness();
  mail = mailRecorder();
  savedPlans = await h.ctx.sql`SELECT * FROM provider_plans`;
  await h.ctx.sql`DELETE FROM provider_plans`;
  await storePlans();
});

afterAll(async () => {
  mail.stop();
  await h.ctx.sql`DELETE FROM provider_plans`;
  for (const p of savedPlans) await h.ctx.sql`INSERT INTO provider_plans ${h.ctx.sql(p as Record<string, never>)}`;
  await h.close();
  await mock.close();
  setBillingMode('off');
});

beforeEach(() => {
  setBillingMode('razorpay');
  mock.reset();
});

const checkout = (who: Account | null, body: object, headers?: Record<string, string>) => h.call(who, 'POST', '/api/billing/checkout', body, headers);

async function active(label: string, opts: { periodEnd?: Date; sub?: { status: string } } = {}): Promise<{ account: Account; periodEnd: Date; current: string | null }> {
  const account = await h.signup(label);
  const start = new Date(Math.floor((Date.now() - 5 * DAY) / 1000) * 1000);
  const periodEnd = opts.periodEnd ?? addMonthsIST(start, 1);
  await setWorkspaceBilling(h.ctx.sql, account.workspaceId, { plan: 'starter', billing_period: 'monthly', billing_status: 'active', period_start: start, period_end: periodEnd });
  let current: string | null = null;
  if (opts.sub) {
    current = `sub_${RUN}_${label}`;
    await h.ctx.sql`
      INSERT INTO billing_subscriptions (workspace_id, account_mode, provider_subscription_id, provider_plan_id, plan, period, amount_paise, role, status, current_end)
      VALUES (${account.workspaceId}, 'test', ${current}, ${`plan_mock_starter_monthly_${RUN}`}, 'starter', 'monthly', 99900, 'current', ${opts.sub.status}, ${periodEnd})`;
  }
  return { account, periodEnd, current };
}

async function nextRow(workspaceId: string) {
  const [r] = await h.ctx.sql<{ provider_subscription_id: string; status: string; plan: string; start_at: Date | null }[]>`
    SELECT provider_subscription_id, status, plan, start_at FROM billing_subscriptions WHERE workspace_id = ${workspaceId} AND role = 'next'`;
  return r ?? null;
}

describe('who may pay', () => {
  it('needs a session, the CSRF header and the owner', async () => {
    expect((await checkout(null, { plan: 'starter', period: 'monthly' })).statusCode).toBe(401);
    const t = await h.signup('auth');
    const noCsrf = await checkout(t, { plan: 'starter', period: 'monthly' }, { 'x-sutra-csrf': '' });
    expect(noCsrf.statusCode).toBe(403);
    expect(noCsrf.json().error.code).toBe('csrf');
    await h.ctx.sql`UPDATE memberships SET role = 'member' WHERE workspace_id = ${t.workspaceId}`;
    const member = await checkout(t, { plan: 'starter', period: 'monthly' });
    expect(member.statusCode).toBe(403);
    expect(member.json().error.code).toBe('not_owner');
    // A member's refused tries never use up the owner's: still 403, never 429, and the bucket is untouched.
    for (let i = 0; i < 6; i++) expect((await checkout(t, { plan: 'starter', period: 'monthly' })).statusCode).toBe(403);
    await h.ctx.sql`UPDATE memberships SET role = 'owner' WHERE workspace_id = ${t.workspaceId}`;
    expect((await checkout(t, { plan: 'starter', period: 'monthly' })).statusCode).toBe(200);
  });

  it('validates the body, the mode, the sample, the keys and the provider plans', async () => {
    const t = await h.signup('valid');
    const bad = await checkout(t, { plan: 'platinum', period: 'monthly' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('invalid');
    expect((await checkout(t, { plan: 'starter', period: 'weekly' })).statusCode).toBe(400);

    setBillingMode('off');
    expect((await checkout(t, { plan: 'starter', period: 'monthly' })).statusCode).toBe(404);
    setBillingMode('manual');
    expect((await checkout(t, { plan: 'starter', period: 'monthly' })).json().error.code).toBe('manual_mode');
    setBillingMode('razorpay');

    // A demo session never reaches the route (sample_read_only); the service refuses the sample too.
    const sample = await h.signup('sample');
    await setWorkspaceBilling(h.ctx.sql, sample.workspaceId, { is_sample: true });
    const user: SessionUser = { userId: '00000000-0000-0000-0000-000000000000', workspaceId: sample.workspaceId, email: sample.email, name: 'Sample', isSample: true };
    await expect(startSubscriptionCheckout(h.ctx, user, { plan: 'starter', period: 'monthly' })).rejects.toMatchObject({ status: 409, code: 'sample' });

    const secret = config.billing.razorpayKeySecret;
    config.billing.razorpayKeySecret = '';
    try {
      const res = await checkout(t, { plan: 'starter', period: 'monthly' });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe('not_ready');
    } finally {
      config.billing.razorpayKeySecret = secret;
    }
    await h.ctx.sql`DELETE FROM provider_plans`;
    try {
      const t2 = await h.signup('no-plans');
      expect((await checkout(t2, { plan: 'starter', period: 'monthly' })).statusCode).toBe(503);
    } finally {
      await storePlans();
    }
    expect(mock.callsTo('POST', /^\/subscriptions$/)).toHaveLength(0);
  });

  it('sends plans over the auto-debit limit to a request, without calling Razorpay', async () => {
    const t = await h.signup('over');
    for (const body of [{ plan: 'pro', period: 'quarterly' }, { plan: 'business', period: 'annual' }]) {
      const res = await checkout(t, body);
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('pay_by_request');
    }
    expect(mock.calls).toHaveLength(0);
  });
});

describe('the subscription', () => {
  it('is created for the key mode and price, ten years of renewals, and stored as next', async () => {
    const counts: Record<string, number> = {};
    for (const period of ['monthly', 'quarterly', 'annual'] as const) {
      const t = await h.signup(`sub-${period}`);
      const before = Date.now();
      const res = await checkout(t, { plan: 'starter', period });
      expect(res.statusCode).toBe(200);
      const out = res.json<{ keyId: string; subscriptionId: string; startsAt: string | null }>();
      expect(out.keyId).toBe(MOCK_KEYS.keyId);
      expect(out.startsAt).toBeNull();
      const call = mock.callsTo('POST', /^\/subscriptions$/).at(-1);
      expect(call?.basic).toBe(true);
      expect(call?.body?.plan_id).toBe(`plan_mock_starter_${period}_${RUN}`);
      expect((call?.body?.notes as Record<string, string>).workspace_id).toBe(t.workspaceId);
      expect(Math.abs(Number(call?.body?.expire_by) - (before / 1000 + 2 * 86400))).toBeLessThan(60);
      counts[period] = Number(call?.body?.total_count);
      expect((await nextRow(t.workspaceId))?.provider_subscription_id).toBe(out.subscriptionId);
    }
    expect(counts).toEqual({ monthly: 120, quarterly: 40, annual: 10 });
  });

  it('starts at renewal while a plan runs, and refuses the same plan', async () => {
    const { account, periodEnd } = await active('renewal', { sub: { status: 'active' } });
    const same = await checkout(account, { plan: 'starter', period: 'monthly' });
    expect(same.json().error.code).toBe('same_plan');
    // set-plan --force to growth: the workspace's plan now differs from its subscription's, so growth may be picked.
    await setWorkspaceBilling(h.ctx.sql, account.workspaceId, { plan: 'growth' });
    const res = await checkout(account, { plan: 'growth', period: 'monthly' });
    expect(res.statusCode).toBe(200);
    expect(res.json().startsAt).toBe(periodEnd.toISOString());
    expect(mock.callsTo('POST', /^\/subscriptions$/)[0]?.body?.start_at).toBe(periodEnd.getTime() / 1000);
  });

  it('replaces a next subscription never authorised, and refuses while one is authorised', async () => {
    const { account } = await active('replace', { sub: { status: 'active' } });
    const first = (await checkout(account, { plan: 'growth', period: 'monthly' })).json<{ subscriptionId: string }>().subscriptionId;
    const second = await checkout(account, { plan: 'pro', period: 'monthly' });
    expect(second.statusCode).toBe(200);
    expect(mock.callsTo('POST', new RegExp(`/subscriptions/${first}/cancel$`)).map((c) => c.body?.cancel_at_cycle_end)).toEqual([false]);
    const [old] = await h.ctx.sql<{ role: string }[]>`SELECT role FROM billing_subscriptions WHERE provider_subscription_id = ${first}`;
    expect(old?.role).toBe('ended');
    expect((await nextRow(account.workspaceId))?.plan).toBe('pro');

    await h.ctx.sql`UPDATE billing_subscriptions SET status = 'authenticated' WHERE workspace_id = ${account.workspaceId} AND role = 'next'`;
    const pending = await checkout(account, { plan: 'growth', period: 'monthly' });
    expect(pending.statusCode).toBe(409);
    expect(pending.json().error).toMatchObject({ code: 'change_pending' });
    expect(pending.json().error.message).toContain('Pro');
  });

  it('two checkouts at once leave one stored subscription, and any other is cancelled', async () => {
    const t = await h.signup('double');
    const [a, b] = await Promise.all([checkout(t, { plan: 'starter', period: 'monthly' }), checkout(t, { plan: 'starter', period: 'monthly' })]);
    expect([a.statusCode, b.statusCode].every((c) => c === 200 || c === 409)).toBe(true);
    const stored = await h.ctx.sql<{ provider_subscription_id: string }[]>`
      SELECT provider_subscription_id FROM billing_subscriptions WHERE workspace_id = ${t.workspaceId} AND role = 'next'`;
    expect(stored).toHaveLength(1);
    const created = mock.callsTo('POST', /^\/subscriptions$/).length;
    const cancelled = mock.callsTo('POST', /^\/subscriptions\/[^/]+\/cancel$/).map((c) => c.path.split('/')[2]);
    expect(cancelled).toHaveLength(created - 1);
    expect(cancelled).not.toContain(stored[0]!.provider_subscription_id);
  });

  it('refuses a change within six hours of the renewal', async () => {
    const { account } = await active('soon', { periodEnd: new Date(Date.now() + 3 * 3600_000), sub: { status: 'active' } });
    const res = await checkout(account, { plan: 'growth', period: 'monthly' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('renewal_soon');
  });
});

describe('answer packs', () => {
  it('need a paid plan, then create an order for the pack', async () => {
    const t = await h.signup('pack-trial');
    const trial = await h.call(t, 'POST', '/api/billing/packs/checkout', { pack: 'answers-1000' });
    expect(trial.statusCode).toBe(409);
    expect(trial.json().error.code).toBe('needs_plan');
    const { account } = await active('pack-paid');
    const res = await h.call(account, 'POST', '/api/billing/packs/checkout', { pack: 'answers-1000' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ kind: 'order', amount: 29900, currency: 'INR' });
    const order = mock.callsTo('POST', /^\/orders$/)[0];
    expect(order?.body).toMatchObject({ amount: 29900, currency: 'INR', notes: { workspace_id: account.workspaceId, pack: 'answers-1000', source: 'sutra' } });
    const [stored] = await h.ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM answer_packs WHERE workspace_id = ${account.workspaceId}`;
    expect(stored?.n).toBe(0);
  });
});

describe('cancel', () => {
  it('cancels a Razorpay plan at the end of its cycle; the tick pauses it after period_end', async () => {
    const { account, current } = await active('cancel-rzp', { sub: { status: 'active' } });
    const res = await h.call(account, 'POST', '/api/billing/cancel', {});
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('cancelled');
    expect(mock.callsTo('POST', new RegExp(`/subscriptions/${current}/cancel$`)).map((c) => c.body?.cancel_at_cycle_end)).toEqual([true]);
    await setWorkspaceBilling(h.ctx.sql, account.workspaceId, { period_end: new Date(Date.now() - 60_000) });
    await runBillingTick(h.ctx);
    const [w] = await h.ctx.sql<{ billing_status: string; pause_reason: string }[]>`SELECT billing_status, pause_reason FROM workspaces WHERE id = ${account.workspaceId}`;
    expect(w).toMatchObject({ billing_status: 'paused', pause_reason: 'cancelled' });
  });

  it('cancels at once and pauses while past due', async () => {
    const { account, current } = await active('cancel-due', { sub: { status: 'halted' } });
    await setWorkspaceBilling(h.ctx.sql, account.workspaceId, { billing_status: 'past_due', past_due_since: new Date(Date.now() - DAY), pause_after: new Date(Date.now() + 6 * DAY) });
    const res = await h.call(account, 'POST', '/api/billing/cancel', {});
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'paused', pauseReason: 'cancelled' });
    expect(mock.callsTo('POST', new RegExp(`/subscriptions/${current}/cancel$`)).map((c) => c.body?.cancel_at_cycle_end)).toEqual([false]);
  });

  it('ends and cancels a change booked for the period end when no subscription pays for the plan', async () => {
    const { account, periodEnd } = await active('cancel-next');
    const next = `sub_${RUN}_cancel-next-n`;
    await h.ctx.sql`
      INSERT INTO billing_subscriptions (workspace_id, account_mode, provider_subscription_id, provider_plan_id, plan, period, amount_paise, role, status, start_at)
      VALUES (${account.workspaceId}, 'test', ${next}, ${`plan_mock_growth_monthly_${RUN}`}, 'growth', 'monthly', 249900, 'next', 'authenticated', ${periodEnd})`;
    const res = await h.call(account, 'POST', '/api/billing/cancel', {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('cancelled');
    const [row] = await h.ctx.sql<{ role: string }[]>`SELECT role FROM billing_subscriptions WHERE provider_subscription_id = ${next}`;
    expect(row?.role).toBe('ended');
    expect(mock.callsTo('POST', new RegExp(`/subscriptions/${next}/cancel$`)).map((c) => c.body?.cancel_at_cycle_end)).toEqual([false]);
  });

  it('in manual mode marks the plan cancelled and emails the admin; past due pauses at once', async () => {
    setBillingMode('manual');
    const { account } = await active('cancel-manual');
    mail.sent.length = 0;
    const res = await h.call(account, 'POST', '/api/billing/cancel', {});
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('cancelled');
    expect(mail.sent.filter((m) => m.subject.startsWith('Plan cancelled:'))).toHaveLength(1);

    const due = await active('cancel-manual-due', { periodEnd: new Date(Date.now() - 2 * DAY) });
    await setWorkspaceBilling(h.ctx.sql, due.account.workspaceId, { billing_status: 'past_due', past_due_since: new Date(Date.now() - 2 * DAY), pause_after: new Date(Date.now() + 5 * DAY) });
    const paused = await h.call(due.account, 'POST', '/api/billing/cancel', {});
    expect(paused.json().status).toBe('paused');
    const again = await h.call(due.account, 'POST', '/api/billing/cancel', {});
    expect(again.json().error.code).toBe('nothing_to_cancel');
  });
});

describe('errors', () => {
  it('limits checkout to five a minute and turns a Razorpay failure into 502 with nothing stored', async () => {
    const t = await h.signup('errors');
    mock.script('POST', /^\/subscriptions$/, { status: 500, body: { error: { code: 'SERVER_ERROR', description: 'made-up outage' } } });
    const failed = await checkout(t, { plan: 'starter', period: 'monthly' });
    expect(failed.statusCode).toBe(502);
    expect(failed.json().error.code).toBe('provider_error');
    expect(await nextRow(t.workspaceId)).toBeNull();
    for (let i = 0; i < 4; i++) expect((await checkout(t, { plan: 'starter', period: 'monthly' })).statusCode).toBe(200);
    const sixth = await checkout(t, { plan: 'starter', period: 'monthly' });
    expect(sixth.statusCode).toBe(429);
    expect(sixth.json().error.code).toBe('rate_limited');
  });
});

describe('secrets', () => {
  it('never puts a key secret or the webhook secret in a request to Razorpay', () => {
    expect(mock.leaks()).toEqual([]);
  });
});
