/** Stage 2: `razorpay plans` and `razorpay sync` (spec §5.2, §5.8), against a local mock of Razorpay's API. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { planById } from '@sutra/shared';
import { config } from '../src/config';
import { runRazorpayCommand } from '../src/services/billing/sync';
import { setBillingMode, setWorkspaceBilling, startHarness, type Harness } from './billing-helpers';
import { RUN } from './helpers';
import { MOCK_KEYS, startRazorpayMock, type RazorpayMock } from './razorpay-mock';

let h: Harness;
let mock: RazorpayMock;
let savedPlans: Record<string, unknown>[] = [];

beforeAll(async () => {
  mock = await startRazorpayMock();
  setBillingMode('razorpay');
  h = await startHarness();
  savedPlans = await h.ctx.sql`SELECT * FROM provider_plans`;
});

afterAll(async () => {
  await h.ctx.sql`DELETE FROM provider_plans`;
  for (const p of savedPlans) await h.ctx.sql`INSERT INTO provider_plans ${h.ctx.sql(p as Record<string, never>)}`;
  await h.close();
  await mock.close();
  setBillingMode('off');
});

beforeEach(async () => {
  config.billing.razorpayKeyId = MOCK_KEYS.keyId;
  mock.reset();
  mock.plans.length = 0;
  await h.ctx.sql`DELETE FROM provider_plans`;
});

const stored = (mode: string) =>
  h.ctx.sql<{ plan: string; period: string; amount_paise: number; provider_plan_id: string }[]>`
    SELECT plan, period, amount_paise, provider_plan_id FROM provider_plans WHERE account_mode = ${mode} ORDER BY plan, period`;

describe('razorpay plans', () => {
  it('creates the seven plans sold online, once, and names the five paid by request', async () => {
    const out = await runRazorpayCommand(h.ctx, ['plans']);
    expect(out.code).toBe(0);
    const created = mock.callsTo('POST', /^\/plans$/).map((c) => c.body as { period: string; interval: number; item: { amount: number }; notes: Record<string, string> });
    expect(created).toHaveLength(7);
    const shape = Object.fromEntries(created.map((b) => [`${b.notes.sutra_plan} ${b.notes.sutra_period}`, [b.period, b.interval, b.item.amount]]));
    expect(shape).toEqual({
      'starter monthly': ['monthly', 1, planById('starter').price.monthly * 100],
      'starter quarterly': ['monthly', 3, planById('starter').price.quarterly * 100],
      'starter annual': ['yearly', 1, planById('starter').price.annual * 100],
      'growth monthly': ['monthly', 1, planById('growth').price.monthly * 100],
      'growth quarterly': ['monthly', 3, planById('growth').price.quarterly * 100],
      'pro monthly': ['monthly', 1, planById('pro').price.monthly * 100],
      'business monthly': ['monthly', 1, planById('business').price.monthly * 100],
    });
    expect(await stored('test')).toHaveLength(7);
    const text = out.lines.join('\n');
    expect(text).toContain('Paid by request');
    for (const name of ['Growth annual', 'Pro quarterly', 'Pro annual', 'Business quarterly', 'Business annual']) expect(text).toContain(name);

    mock.reset();
    expect((await runRazorpayCommand(h.ctx, ['plans'])).code).toBe(0);
    expect(mock.callsTo('POST', /^\/plans$/)).toHaveLength(0);
  });

  it('adopts a plan Razorpay already has, by its notes', async () => {
    const paise = String(planById('starter').price.monthly * 100);
    mock.plans.push({ id: `plan_existing_${RUN}`, period: 'monthly', interval: 1, item: { amount: Number(paise), currency: 'INR', name: 'Sutra Starter (monthly)' }, notes: { sutra_plan: 'starter', sutra_period: 'monthly', sutra_amount: paise } });
    await runRazorpayCommand(h.ctx, ['plans']);
    expect(mock.callsTo('POST', /^\/plans$/)).toHaveLength(6);
    const rows = await stored('test');
    expect(rows.find((r) => r.plan === 'starter' && r.period === 'monthly')?.provider_plan_id).toBe(`plan_existing_${RUN}`);
  });

  it('keeps live plan ids apart from test ones', async () => {
    await runRazorpayCommand(h.ctx, ['plans']);
    config.billing.razorpayKeyId = 'rzp_live_made-up-key';
    mock.reset();
    mock.plans.length = 0;
    await runRazorpayCommand(h.ctx, ['plans']);
    expect(mock.callsTo('POST', /^\/plans$/)).toHaveLength(7);
    expect(await stored('live')).toHaveLength(7);
    expect(await stored('test')).toHaveLength(7);
  });

  it('refuses outside razorpay mode', async () => {
    setBillingMode('manual');
    try {
      const out = await runRazorpayCommand(h.ctx, ['plans']);
      expect(out.code).toBe(1);
      expect(mock.calls).toHaveLength(0);
    } finally {
      setBillingMode('razorpay');
    }
  });
});

describe('razorpay sync', () => {
  it("applies a subscription's state from Razorpay as a sync event, once", async () => {
    const t = await h.signup('sync');
    const start = new Date(Date.now() - 5 * 86400_000);
    const end = new Date(Date.now() + 25 * 86400_000);
    await setWorkspaceBilling(h.ctx.sql, t.workspaceId, { plan: 'starter', billing_period: 'monthly', billing_status: 'active', period_start: start, period_end: end });
    const id = `sub_${RUN}_sync`;
    await h.ctx.sql`
      INSERT INTO billing_subscriptions (workspace_id, account_mode, provider_subscription_id, provider_plan_id, plan, period, amount_paise, role, status)
      VALUES (${t.workspaceId}, 'test', ${id}, 'plan_x', 'starter', 'monthly', 99900, 'current', 'active')`;
    mock.subs.set(id, { id, status: 'halted', plan_id: 'plan_x', current_start: Math.floor(start.getTime() / 1000), current_end: Math.floor(end.getTime() / 1000), paid_count: 1, notes: {} });

    const out = await runRazorpayCommand(h.ctx, ['sync', t.workspaceId]);
    expect(out.code).toBe(0);
    expect(out.lines[0]).toContain('Applied 1');
    const events = await h.ctx.sql<{ event_id: string; outcome: string }[]>`SELECT event_id, outcome FROM billing_events WHERE subject_id = ${id}`;
    expect(events).toHaveLength(1);
    expect(events[0]?.event_id).toMatch(new RegExp(`^sync:${id}:halted:`));
    const [w] = await h.ctx.sql<{ billing_status: string }[]>`SELECT billing_status FROM workspaces WHERE id = ${t.workspaceId}`;
    expect(w?.billing_status).toBe('past_due');

    const again = await runRazorpayCommand(h.ctx, ['sync', t.workspaceId]);
    expect(again.lines[0]).toContain('Applied 0');
    expect(await h.ctx.sql`SELECT 1 FROM billing_events WHERE subject_id = ${id}`).toHaveLength(1);
  });
});
