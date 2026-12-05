/** Stage 2: the Razorpay webhook (spec §5.4–§5.6, §5.8), against a local mock of Razorpay's API. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { planById } from '@sutra/shared';
import { config } from '../src/config';
import { billingGate } from '../src/services/billing/gate';
import { currentMonth } from '../src/services/billing/months';
import { addMonthsIST } from '../src/services/billing/periods';
import { loadBillingRow } from '../src/services/billing/state';
import { syncSubscriptions } from '../src/services/billing/sync';
import { runBillingTick } from '../src/services/billing/tick';
import { mailRecorder, setBillingMode, setMonthAnswers, setWorkspaceBilling, startHarness, type Account, type Harness } from './billing-helpers';
import { RUN } from './helpers';
import { MOCK_KEYS, signBody, startRazorpayMock, type RazorpayMock } from './razorpay-mock';

let h: Harness;
let mock: RazorpayMock;
let mail: ReturnType<typeof mailRecorder>;
let savedPlans: Record<string, unknown>[] = [];
const DAY = 86400_000;

beforeAll(async () => {
  mock = await startRazorpayMock();
  setBillingMode('razorpay');
  h = await startHarness();
  mail = mailRecorder();
  savedPlans = await h.ctx.sql`SELECT * FROM provider_plans`;
  await h.ctx.sql`DELETE FROM provider_plans`;
  for (const [plan, period] of [['starter', 'monthly'], ['growth', 'monthly'], ['starter', 'quarterly'], ['starter', 'annual'], ['growth', 'quarterly'], ['pro', 'monthly'], ['business', 'monthly']] as const) {
    await h.ctx.sql`
      INSERT INTO provider_plans (account_mode, plan, period, amount_paise, provider_plan_id)
      VALUES ('test', ${plan}, ${period}, ${planById(plan).price[period] * 100}, ${`plan_mock_${plan}_${period}_${RUN}`})`;
  }
});

afterAll(async () => {
  mail.stop();
  await h.ctx.sql`DELETE FROM provider_plans`;
  for (const p of savedPlans) await h.ctx.sql`INSERT INTO provider_plans ${h.ctx.sql(p as Record<string, never>)}`;
  await h.close();
  await mock.close();
  setBillingMode('off');
});

let seq = 0;
const unix = (d: Date | number) => Math.floor((typeof d === 'number' ? d : d.getTime()) / 1000);
const T0 = unix(Date.now());

function post(raw: string, opts: { sig?: string | null; id?: string; contentType?: string } = {}): Promise<LightMyRequestResponse> {
  const headers: Record<string, string> = { 'content-type': opts.contentType ?? 'application/json' };
  const sig = opts.sig === undefined ? signBody(raw) : opts.sig;
  if (sig !== null) headers['x-razorpay-signature'] = sig;
  headers['x-razorpay-event-id'] = opts.id ?? `evt_${RUN}_${++seq}`;
  return h.app.inject({ method: 'POST', url: '/v1/billing/razorpay/webhook', payload: raw, headers });
}

interface SubFields {
  id: string;
  status: string;
  current_start?: number | null;
  current_end?: number | null;
  paid_count?: number;
}

function subEvent(event: string, s: SubFields, createdAt: number): Record<string, unknown> {
  const entity = { plan_id: 'plan_x', charge_at: null, start_at: null, paid_count: 0, notes: {}, current_start: null, current_end: null, ...s };
  return { entity: 'event', account_id: 'acc_made-up', event, contains: ['subscription'], created_at: createdAt, payload: { subscription: { entity } } };
}

async function send(e: Record<string, unknown>, id?: string): Promise<LightMyRequestResponse> {
  return post(JSON.stringify(e), id ? { id } : {});
}

let subN = 0;
const subId = () => `sub_${RUN}_${++subN}`;

async function insertSub(workspaceId: string, f: { id: string; role: string; status: string; plan?: string; period?: string; startAt?: Date | null; currentEnd?: Date | null }): Promise<void> {
  const plan = f.plan ?? 'starter';
  const period = f.period ?? 'monthly';
  await h.ctx.sql`
    INSERT INTO billing_subscriptions (workspace_id, account_mode, provider_subscription_id, provider_plan_id, plan, period, amount_paise, role, status, start_at, current_end)
    VALUES (${workspaceId}, 'test', ${f.id}, ${`plan_mock_${plan}_${period}_${RUN}`}, ${plan}, ${period}, ${planById(plan as 'starter').price[period as 'monthly'] * 100},
      ${f.role}, ${f.status}, ${f.startAt ?? null}, ${f.currentEnd ?? null})`;
}

async function ws(id: string) {
  const [w] = await h.ctx.sql<{ billing_status: string; plan: string | null; billing_period: string | null; period_start: Date | null; period_end: Date | null; past_due_since: Date | null; pause_after: Date | null; pause_reason: string | null; paused_at: Date | null }[]>`
    SELECT billing_status, plan, billing_period, period_start, period_end, past_due_since, pause_after, pause_reason, paused_at FROM workspaces WHERE id = ${id}`;
  if (!w) throw new Error('no workspace');
  return w;
}

async function sub(id: string) {
  const [s] = await h.ctx.sql<{ role: string; status: string; current_end: Date | null; cancel_at_cycle_end: boolean; cancel_requested_at: Date | null }[]>`
    SELECT role, status, current_end, cancel_at_cycle_end, cancel_requested_at FROM billing_subscriptions WHERE provider_subscription_id = ${id}`;
  if (!s) throw new Error('no subscription');
  return s;
}

/** An active starter plan paid by a current subscription, period from 5 days ago to 25 days ahead. */
async function activeWithSubscription(label: string): Promise<{ account: Account; current: string; periodEnd: Date }> {
  const account = await h.signup(label);
  // Whole seconds: Razorpay's times are unix seconds.
  const start = new Date(unix(Date.now() - 5 * DAY) * 1000);
  const periodEnd = addMonthsIST(start, 1);
  await setWorkspaceBilling(h.ctx.sql, account.workspaceId, { plan: 'starter', billing_period: 'monthly', billing_status: 'active', period_start: start, period_end: periodEnd });
  const current = subId();
  await insertSub(account.workspaceId, { id: current, role: 'current', status: 'active', currentEnd: periodEnd });
  return { account, current, periodEnd };
}

describe('signatures', () => {
  it('accepts a valid signature and refuses anything else without changing state', async () => {
    const { account, current, periodEnd } = await activeWithSubscription('sig');
    const ok = await send(subEvent('subscription.charged', { id: current, status: 'active', current_start: unix(Date.now() - 5 * DAY), current_end: unix(periodEnd), paid_count: 1 }, T0));
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, outcome: 'applied' });

    const raw = JSON.stringify(subEvent('subscription.pending', { id: current, status: 'pending' }, T0 + 10));
    const sig = signBody(raw);
    const changed = raw.replace('"pending"', '"pendinG"');
    const bad = [
      await post(raw, { sig: signBody(raw, 'another-made-up-secret') }),
      await post(raw, { sig: null }),
      await post(raw, { sig: 'z'.repeat(64) }),
      await post(raw, { sig: sig.slice(0, 32) }),
      await post(changed, { sig }),
    ];
    for (const res of bad) {
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('bad_signature');
    }
    expect((await ws(account.workspaceId)).billing_status).toBe('active');
    expect((await sub(current)).status).toBe('active');
  });

  it('accepts the second of two secrets while rotating', async () => {
    const { current } = await activeWithSubscription('rotate');
    const before = config.billing.razorpayWebhookSecret;
    config.billing.razorpayWebhookSecret = `older-made-up-secret, ${MOCK_KEYS.webhookSecret}`;
    try {
      const res = await send(subEvent('subscription.paused', { id: current, status: 'paused' }, T0));
      expect(res.statusCode).toBe(200);
    } finally {
      config.billing.razorpayWebhookSecret = before;
    }
  });

  it('verifies the exact bytes: spaces, new lines, key order, escapes and a charset all pass', async () => {
    const { account, current } = await activeWithSubscription('bytes');
    const raw = `{\n  "payload" : { "subscription": { "entity": { "status": "halted", "id": "${current}", "notes": { "note": "\\u20b9 299" } } } },\n  "created_at": ${T0 + 5},   "event": "subscription.halted"\n}\n`;
    const res = await post(raw, { contentType: 'application/json; charset=utf-8' });
    expect(res.statusCode).toBe(200);
    expect((await ws(account.workspaceId)).billing_status).toBe('past_due');
  });

  it('leaves JSON parsing alone for every other route', async () => {
    const t = await h.signup('parse');
    const host = `parse-${RUN}.example`;
    const bot = await h.newBot(t, 'Parse bot', [host]);
    const ask = await h.publicAsk(bot.publishableKey, `https://${host}`, 'What are your opening hours?');
    expect(ask.statusCode).toBe(200);
    const req = await h.call(t, 'POST', '/api/billing/requests', { kind: 'storage', pack: 'storage-10gb' });
    expect(req.statusCode).toBe(200);
  });
});

describe('replays and ordering', () => {
  it('applies an event id once, and an order once', async () => {
    const { current } = await activeWithSubscription('replay');
    const e = subEvent('subscription.paused', { id: current, status: 'paused' }, T0);
    expect((await send(e, `evt_${RUN}_dup`)).json()).toMatchObject({ ok: true });
    expect((await send(e, `evt_${RUN}_dup`)).json()).toEqual({ ok: true, duplicate: true });

    const t = await h.signup('pack-replay');
    await setWorkspaceBilling(h.ctx.sql, t.workspaceId, { plan: 'starter', billing_period: 'monthly', billing_status: 'active', period_start: new Date(), period_end: new Date(Date.now() + 20 * DAY) });
    const order = orderPaid(t.workspaceId, 'answers-1000', 29900);
    expect((await send(order)).statusCode).toBe(200);
    expect((await send(order)).statusCode).toBe(200);
    const [n] = await h.ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM answer_packs WHERE workspace_id = ${t.workspaceId}`;
    expect(n?.n).toBe(1);
  });

  it('keeps the newest state when events arrive out of order', async () => {
    const { account, current, periodEnd } = await activeWithSubscription('order');
    const later = addMonthsIST(periodEnd, 1);
    await send(subEvent('subscription.charged', { id: current, status: 'active', current_start: unix(periodEnd), current_end: unix(later), paid_count: 2 }, T0 + 200));
    const stale = await send(subEvent('subscription.activated', { id: current, status: 'active', current_start: unix(Date.now() - 5 * DAY), current_end: unix(periodEnd), paid_count: 1 }, T0 + 100));
    expect(stale.json().outcome).toBe('stale');
    expect((await ws(account.workspaceId)).period_end?.getTime()).toBe(later.getTime());

    await send(subEvent('subscription.pending', { id: current, status: 'pending' }, T0 + 300));
    expect((await ws(account.workspaceId)).billing_status).toBe('past_due');
  });

  it('never moves a cancelled subscription back to live', async () => {
    const { account, current } = await activeWithSubscription('terminal');
    await send(subEvent('subscription.cancelled', { id: current, status: 'cancelled' }, T0 + 300));
    expect((await ws(account.workspaceId)).billing_status).toBe('cancelled');
    const res = await send(subEvent('subscription.activated', { id: current, status: 'active' }, T0 + 250));
    expect(res.json().outcome).toBe('ignored_ended');
    expect((await ws(account.workspaceId)).billing_status).toBe('cancelled');
  });

  it('records events for unknown and ended subscriptions and changes nothing', async () => {
    const unknown = await send(subEvent('subscription.charged', { id: `sub_${RUN}_unknown`, status: 'active' }, T0));
    expect(unknown.json().outcome).toBe('unknown_subscription');
    const { account } = await activeWithSubscription('ended');
    const old = subId();
    await insertSub(account.workspaceId, { id: old, role: 'ended', status: 'cancelled' });
    const res = await send(subEvent('subscription.activated', { id: old, status: 'active' }, T0));
    expect(res.json().outcome).toBe('ignored_ended');
    expect((await ws(account.workspaceId)).billing_status).toBe('active');
  });
});

describe('the whole life of a subscription', () => {
  it('trial → checkout → active → renewal with carry-over → past due → paused → paid again', async () => {
    const t = await h.signup('flow');
    const res = await h.call(t, 'POST', '/api/billing/checkout', { plan: 'starter', period: 'monthly' });
    expect(res.statusCode).toBe(200);
    const id = res.json<{ subscriptionId: string }>().subscriptionId;
    expect((await sub(id)).role).toBe('next');

    await send(subEvent('subscription.authenticated', { id, status: 'authenticated' }, T0 + 1));
    expect((await ws(t.workspaceId)).billing_status).toBe('trialing');

    const start = new Date(unix(Date.now() - 40 * DAY) * 1000);
    const end = addMonthsIST(start, 1);
    await send(subEvent('subscription.activated', { id, status: 'active', current_start: unix(start), current_end: unix(end), paid_count: 1 }, T0 + 2));
    let w = await ws(t.workspaceId);
    expect(w).toMatchObject({ billing_status: 'active', plan: 'starter', billing_period: 'monthly' });
    expect(w.period_start?.getTime()).toBe(start.getTime());
    expect(w.period_end?.getTime()).toBe(end.getTime());
    expect((await sub(id)).role).toBe('current');

    // A month of the plan, 100 answers used, then the renewal carries the rest.
    const row = await loadBillingRow(h.ctx.sql, t.workspaceId);
    const first = await currentMonth(h.ctx.sql, row!, new Date(start.getTime() + DAY), 'razorpay');
    expect(first?.kind).toBe('plan');
    await setMonthAnswers(h.ctx.sql, t.workspaceId, 100);
    const next = addMonthsIST(end, 1);
    await send(subEvent('subscription.charged', { id, status: 'active', current_start: unix(end), current_end: unix(next), paid_count: 2 }, T0 + 3));
    expect((await ws(t.workspaceId)).period_end?.getTime()).toBe(next.getTime());
    const second = await currentMonth(h.ctx.sql, (await loadBillingRow(h.ctx.sql, t.workspaceId))!, new Date(), 'razorpay');
    expect(second?.startsAt.getTime()).toBe(end.getTime());
    expect(second?.carried).toBe((first?.allowance ?? 0) - 100);

    await send(subEvent('subscription.pending', { id, status: 'pending' }, T0 + 4));
    w = await ws(t.workspaceId);
    expect(w.billing_status).toBe('past_due');
    expect(w.pause_after?.getTime()).toBe((T0 + 4) * 1000 + 14 * DAY);

    await send(subEvent('subscription.halted', { id, status: 'halted' }, T0 + 5));
    expect((await ws(t.workspaceId)).pause_after?.getTime()).toBe((T0 + 5) * 1000 + 7 * DAY);

    await setWorkspaceBilling(h.ctx.sql, t.workspaceId, { pause_after: new Date(Date.now() - 60_000) });
    // The tick's sync reads this subscription back from Razorpay, as halted.
    mock.subs.set(id, { id, status: 'halted', plan_id: 'plan_x', current_start: unix(end), current_end: unix(next), paid_count: 2, notes: {} });
    await runBillingTick(h.ctx);
    w = await ws(t.workspaceId);
    expect(w).toMatchObject({ billing_status: 'paused', pause_reason: 'payment' });

    const after = addMonthsIST(next, 1);
    // Created after the tick's sync noted its time, so it is newer.
    await send(subEvent('subscription.charged', { id, status: 'active', current_start: unix(next), current_end: unix(after), paid_count: 3 }, unix(Date.now()) + 60));
    w = await ws(t.workspaceId);
    expect(w).toMatchObject({ billing_status: 'active', pause_reason: null, paused_at: null, pause_after: null, past_due_since: null });
    const gate = await billingGate(h.ctx, t.workspaceId);
    expect(gate.on && gate.availability).toBe('open');
  });

  it('changes plan at renewal: the old one is cancelled at its cycle end and the new one takes over', async () => {
    const { account, current, periodEnd } = await activeWithSubscription('change');
    mock.reset();
    const res = await h.call(account, 'POST', '/api/billing/checkout', { plan: 'growth', period: 'monthly' });
    expect(res.statusCode).toBe(200);
    expect(res.json().startsAt).toBe(periodEnd.toISOString());
    expect(mock.callsTo('POST', /^\/subscriptions$/)[0]?.body?.start_at).toBe(unix(periodEnd));
    const next = res.json<{ subscriptionId: string }>().subscriptionId;

    await send(subEvent('subscription.authenticated', { id: next, status: 'authenticated' }, T0 + 10));
    const cancel = mock.callsTo('POST', new RegExp(`/subscriptions/${current}/cancel$`));
    expect(cancel.map((c) => c.body?.cancel_at_cycle_end)).toEqual([true]);
    expect((await sub(current)).cancel_requested_at).not.toBeNull();

    await send(subEvent('subscription.cancelled', { id: current, status: 'cancelled' }, T0 + 20));
    expect((await ws(account.workspaceId)).billing_status).toBe('active');

    const until = addMonthsIST(periodEnd, 1);
    await send(subEvent('subscription.charged', { id: next, status: 'active', current_start: unix(periodEnd), current_end: unix(until), paid_count: 1 }, T0 + 30));
    expect((await sub(next)).role).toBe('current');
    expect((await ws(account.workspaceId)).plan).toBe('growth');
  });
});

describe('cancellations Razorpay did not accept', () => {
  it('keeps the intent, retries it in the tick, and only once', async () => {
    const { account, current } = await activeWithSubscription('retry');
    const res = await h.call(account, 'POST', '/api/billing/checkout', { plan: 'growth', period: 'monthly' });
    const next = res.json<{ subscriptionId: string }>().subscriptionId;
    mock.reset();
    mock.script('POST', /\/cancel$/, { status: 500, body: { error: { code: 'SERVER_ERROR', description: 'made-up outage' } } });
    const hook = await send(subEvent('subscription.authenticated', { id: next, status: 'authenticated' }, T0 + 10));
    expect(hook.statusCode).toBe(200);
    expect(await sub(current)).toMatchObject({ cancel_at_cycle_end: true, cancel_requested_at: null });

    await runBillingTick(h.ctx);
    const mine = new RegExp(`/subscriptions/${current}/cancel$`);
    expect(mock.callsTo('POST', mine)).toHaveLength(2);
    expect((await sub(current)).cancel_requested_at).not.toBeNull();
    await runBillingTick(h.ctx);
    expect(mock.callsTo('POST', mine)).toHaveLength(2);
  });

  it('records a charge on an ended subscription and emails the admin once', async () => {
    const { account } = await activeWithSubscription('unexpected');
    const old = subId();
    await insertSub(account.workspaceId, { id: old, role: 'ended', status: 'active' });
    const res = await send({ ...subEvent('subscription.charged', { id: old, status: 'active', paid_count: 4 }, T0), payload: { subscription: { entity: { id: old, status: 'active', paid_count: 4 } }, payment: { entity: { id: `pay_${RUN}`, amount: 99900, currency: 'INR', status: 'captured' } } } });
    expect(res.json().outcome).toBe('unexpected_charge');
    mail.sent.length = 0;
    await runBillingTick(h.ctx);
    const emails = mail.sent.filter((m) => m.subject.startsWith('Unexpected charge'));
    expect(emails).toHaveLength(1);
    expect(emails[0]?.text).toContain(old);
    expect(emails[0]?.text).toContain('₹999');
    await runBillingTick(h.ctx);
    expect(mail.sent.filter((m) => m.subject.startsWith('Unexpected charge'))).toHaveLength(1);
  });
});

describe('sync and webhooks together', () => {
  it('a webhook created while the sync fetch runs wins over the sync', async () => {
    const { account, current, periodEnd } = await activeWithSubscription('race');
    mock.subs.set(current, { id: current, status: 'pending', plan_id: 'plan_x', current_start: null, current_end: unix(periodEnd), paid_count: 1, notes: {} });
    let started!: () => void;
    let release!: () => void;
    const fetching = new Promise<void>((r) => (started = r));
    const held = new Promise<void>((r) => (release = r));
    mock.script('GET', new RegExp(`/subscriptions/${current}$`), async () => {
      started();
      await held;
      return { status: 200, body: mock.subs.get(current) };
    });
    const syncing = syncSubscriptions(h.ctx, { workspaceId: account.workspaceId, limit: 5 });
    await fetching;
    const later = addMonthsIST(periodEnd, 1);
    await send(subEvent('subscription.charged', { id: current, status: 'active', current_start: unix(periodEnd), current_end: unix(later), paid_count: 2 }, unix(Date.now()) + 5));
    release();
    await syncing;
    const w = await ws(account.workspaceId);
    expect(w.billing_status).toBe('active');
    expect(w.period_end?.getTime()).toBe(later.getTime());
    const [e] = await h.ctx.sql<{ outcome: string }[]>`SELECT outcome FROM billing_events WHERE event = 'sync' AND subject_id = ${current}`;
    expect(e?.outcome).toBe('stale');
  });

  it('applies a webhook created in the same second as the sync fetch', async () => {
    const { account, current, periodEnd } = await activeWithSubscription('samesec');
    mock.subs.set(current, { id: current, status: 'pending', plan_id: 'plan_x', current_start: null, current_end: unix(periodEnd), paid_count: 1, notes: {} });
    // The sync runs 900 ms into a second; Razorpay's created_at for a webhook made just after is that whole second.
    const second = unix(Date.now()) + 20;
    await syncSubscriptions(h.ctx, { workspaceId: account.workspaceId, limit: 5, now: new Date(second * 1000 + 900) });
    expect((await ws(account.workspaceId)).billing_status).toBe('past_due');
    const later = addMonthsIST(periodEnd, 1);
    const res = await send(subEvent('subscription.charged', { id: current, status: 'active', current_start: unix(periodEnd), current_end: unix(later), paid_count: 2 }, second));
    expect(res.json().outcome).toBe('applied');
    expect((await ws(account.workspaceId)).billing_status).toBe('active');
  });
});

function orderPaid(workspaceId: string, pack: string, amount: number): Record<string, unknown> {
  const orderId = `order_${RUN}_${++seq}`;
  return {
    entity: 'event',
    event: 'order.paid',
    created_at: T0,
    payload: {
      payment: { entity: { id: `pay_${RUN}_${seq}`, amount, currency: 'INR', status: 'captured', order_id: orderId, notes: {} } },
      order: { entity: { id: orderId, amount, amount_paid: amount, currency: 'INR', status: 'paid', notes: { workspace_id: workspaceId, pack, source: 'sutra' } } },
    },
  };
}

function paymentFailed(subscriptionId: string, createdAt: number): Record<string, unknown> {
  const payment = { id: `pay_${RUN}_${++seq}`, amount: 99900, currency: 'INR', status: 'failed', order_id: null, subscription_id: subscriptionId, notes: {} };
  return { entity: 'event', event: 'payment.failed', created_at: createdAt, payload: { payment: { entity: payment } } };
}

describe('review fixes', () => {
  it('ignores a payment.failed older than a later charge', async () => {
    const { account, current, periodEnd } = await activeWithSubscription('failold');
    const later = addMonthsIST(periodEnd, 1);
    await send(subEvent('subscription.charged', { id: current, status: 'active', current_start: unix(periodEnd), current_end: unix(later), paid_count: 2 }, T0 + 500));
    const res = await send(paymentFailed(current, T0 + 400));
    expect(res.json().outcome).toBe('stale');
    const w = await ws(account.workspaceId);
    expect(w.billing_status).toBe('active');
    expect(w.pause_after).toBeNull();
  });

  it('treats a signed body resent with a new event id as a duplicate', async () => {
    const { current } = await activeWithSubscription('reid');
    const raw = JSON.stringify(paymentFailed(current, T0 + 50));
    expect((await post(raw, { id: `evt_${RUN}_first` })).json()).toMatchObject({ ok: true, outcome: 'applied' });
    expect((await post(raw, { id: `evt_${RUN}_second` })).json()).toEqual({ ok: true, duplicate: true });
  });

  it('never grants a pack from payment notes the browser can set', async () => {
    const t = await h.signup('packnotes');
    await setWorkspaceBilling(h.ctx.sql, t.workspaceId, { plan: 'starter', billing_period: 'monthly', billing_status: 'active', period_start: new Date(), period_end: new Date(Date.now() + 20 * DAY) });
    const payment = { id: `pay_${RUN}_${++seq}`, amount: 29900, currency: 'INR', status: 'captured', order_id: `order_${RUN}_${seq}`, notes: { workspace_id: t.workspaceId, pack: 'answers-1000' } };
    const res = await send({ entity: 'event', event: 'payment.captured', created_at: T0, payload: { payment: { entity: payment } } });
    expect(res.json().outcome).toBe('ignored');
    const [n] = await h.ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM answer_packs WHERE workspace_id = ${t.workspaceId}`;
    expect(n?.n).toBe(0);
  });

  it('changes nothing for a test-mode subscription once the keys are live', async () => {
    const { account, current } = await activeWithSubscription('livekeys');
    const saved = config.billing.razorpayKeyId;
    config.billing.razorpayKeyId = 'rzp_live_made-up-key';
    try {
      const res = await send(subEvent('subscription.halted', { id: current, status: 'halted' }, T0 + 60));
      expect(res.json().outcome).toBe('other_mode');
      expect((await send(paymentFailed(current, T0 + 61))).json().outcome).toBe('other_mode');
    } finally {
      config.billing.razorpayKeyId = saved;
    }
    expect((await ws(account.workspaceId)).billing_status).toBe('active');
    expect((await sub(current)).status).toBe('active');
  });

  it('flags the old subscription when it was charged while "pay again" was open', async () => {
    const { account, current, periodEnd } = await activeWithSubscription('paytwice');
    await setWorkspaceBilling(h.ctx.sql, account.workspaceId, { billing_status: 'past_due', past_due_since: periodEnd, pause_after: addMonthsIST(periodEnd, 1) });
    await h.ctx.sql`UPDATE billing_subscriptions SET status = 'pending' WHERE provider_subscription_id = ${current}`;
    const next = subId();
    await insertSub(account.workspaceId, { id: next, role: 'next', status: 'created' });
    const later = addMonthsIST(periodEnd, 1);
    await send(subEvent('subscription.charged', { id: current, status: 'active', current_start: unix(periodEnd), current_end: unix(later), paid_count: 2 }, T0 + 700));
    const res = await send(subEvent('subscription.activated', { id: next, status: 'active', current_start: T0 + 710, current_end: unix(later) + 3600, paid_count: 1 }, T0 + 710));
    expect(res.json().outcome).toBe('unexpected_charge');
    expect((await sub(current)).role).toBe('ended');
    mail.sent.length = 0;
    await runBillingTick(h.ctx);
    expect(mail.sent.filter((m) => m.subject.startsWith('Unexpected charge') && m.text.includes(current))).toHaveLength(1);
  });

  it('sends one unexpected-charge email when a webhook and a sync see the same charge', async () => {
    const { account } = await activeWithSubscription('onecharge');
    const old = subId();
    await insertSub(account.workspaceId, { id: old, role: 'ended', status: 'active' });
    const charge = { id: old, status: 'active', current_start: T0, current_end: T0 + 30 * 86400, paid_count: 3 };
    expect((await send(subEvent('subscription.charged', charge, T0 + 800))).json().outcome).toBe('unexpected_charge');
    expect((await send(subEvent('subscription.charged', charge, T0 + 801))).json().outcome).toBe('unexpected_charge');
    mail.sent.length = 0;
    await runBillingTick(h.ctx);
    expect(mail.sent.filter((m) => m.subject.startsWith('Unexpected charge') && m.text.includes(old))).toHaveLength(1);
  });
});

describe('answer packs', () => {
  it('adds a pack only for the right amount, a known pack and a real workspace', async () => {
    const t = await h.signup('packs');
    await setWorkspaceBilling(h.ctx.sql, t.workspaceId, { plan: 'starter', billing_period: 'monthly', billing_status: 'active', period_start: new Date(), period_end: new Date(Date.now() + 20 * DAY) });
    const count = async (id: string) => (await h.ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM answer_packs WHERE workspace_id = ${id}`)[0]?.n;
    expect((await send(orderPaid(t.workspaceId, 'answers-1000', 29900))).json().outcome).toBe('applied');
    expect(await count(t.workspaceId)).toBe(1);
    expect((await send(orderPaid(t.workspaceId, 'answers-1000', 100))).json().outcome).toBe('ignored_mismatch');
    expect((await send(orderPaid(t.workspaceId, 'answers-9999', 29900))).json().outcome).toBe('ignored_mismatch');
    expect(await count(t.workspaceId)).toBe(1);
    const sample = await h.signup('sample-pack');
    await setWorkspaceBilling(h.ctx.sql, sample.workspaceId, { is_sample: true });
    expect((await send(orderPaid(sample.workspaceId, 'answers-1000', 29900))).json().outcome).toBe('ignored_mismatch');
    expect(await count(sample.workspaceId)).toBe(0);
  });
});

describe('mode and secret', () => {
  it('answers 404 outside razorpay mode and 503 without a secret', async () => {
    const raw = JSON.stringify(subEvent('subscription.paused', { id: 'sub_none', status: 'paused' }, T0));
    for (const mode of ['off', 'manual'] as const) {
      setBillingMode(mode);
      const res = await post(raw);
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe('billing_off');
    }
    setBillingMode('razorpay');
    const before = config.billing.razorpayWebhookSecret;
    config.billing.razorpayWebhookSecret = '';
    try {
      expect((await post(raw)).statusCode).toBe(503);
    } finally {
      config.billing.razorpayWebhookSecret = before;
    }
  });
});

describe('secrets', () => {
  it('never puts a key secret or the webhook secret in a request to Razorpay', () => {
    expect(mock.leaks()).toEqual([]);
  });
});
