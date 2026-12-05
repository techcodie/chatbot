/** The billing tick's emails (BILLING_MODE manual): once each, the highest alert only, and the switch-on. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { recordMode } from '../src/services/billing/mode';
import { runAdminCommand } from '../src/services/billing/admin';
import { noticeEmail, type NoticeData } from '../src/services/billing/notices';
import { addDaysToKey, istAt, istDateKey } from '../src/services/billing/periods';
import { runBillingTick } from '../src/services/billing/tick';
import { mailRecorder, setBillingMode, setMonthAnswers, setWorkspaceBilling, startHarness, type Harness } from './billing-helpers';

let h: Harness;
let mail: ReturnType<typeof mailRecorder>;

beforeAll(async () => {
  setBillingMode('manual');
  h = await startHarness();
  mail = mailRecorder();
});

afterAll(async () => {
  mail?.stop();
  setBillingMode('off');
  if (h) await h.close();
});

const to = (email: string) => mail.sent.filter((m) => m.to === email);

describe('answer alerts', () => {
  it('sends 80% once, and only the highest alert when several apply', async () => {
    const a = await h.signup('n80');
    await runAdminCommand(h.ctx, ['set-plan', a.workspaceId, 'starter', 'monthly']);
    await setMonthAnswers(h.ctx.sql, a.workspaceId, 2400);
    await runBillingTick(h.ctx);
    await runBillingTick(h.ctx);
    expect(to(a.email).map((m) => m.subject)).toEqual(["You have used 80% of this month's answers"]);

    const b = await h.signup('nlimit');
    await runAdminCommand(h.ctx, ['set-plan', b.workspaceId, 'starter', 'monthly']);
    await setMonthAnswers(h.ctx.sql, b.workspaceId, 2100);
    await runBillingTick(h.ctx);
    await setMonthAnswers(h.ctx.sql, b.workspaceId, 3750);
    await runBillingTick(h.ctx);
    const sent = to(b.email);
    expect(sent.map((m) => m.subject)).toEqual(['Your assistant is taking messages']);
    expect(sent[0]!.text).toContain('as soon as we confirm your payment');
    expect(sent[0]!.text).not.toContain('at once');
    const rows = await h.ctx.sql<{ kind: string; emailed: boolean }[]>`SELECT kind, emailed FROM billing_notices WHERE workspace_id = ${b.workspaceId} ORDER BY kind`;
    expect(rows).toEqual([
      { kind: 'answers_100', emailed: false },
      { kind: 'answers_80', emailed: false },
      { kind: 'answers_limited', emailed: true },
    ]);
  });

  it('uses the trial wording in the trial', async () => {
    const a = await h.signup('ntrial');
    await h.call(a, 'GET', '/api/billing');
    await setMonthAnswers(h.ctx.sql, a.workspaceId, 450);
    await runBillingTick(h.ctx);
    const [m] = to(a.email);
    expect(m?.subject).toBe("You have used 80% of your trial's answers");
    expect(m?.text).toContain('of the 500 answers in its free trial');
    expect(m?.text).not.toContain('answer pack');
  });
});

describe('dated emails', () => {
  it('sends trial_ending from 09:00 IST three days before the end, once', async () => {
    const a = await h.signup('nend');
    const today = istDateKey(new Date());
    const ends = istAt(addDaysToKey(today, 3), 12);
    await setWorkspaceBilling(h.ctx.sql, a.workspaceId, { trial_ends_at: ends });
    await runBillingTick(h.ctx, { now: new Date(istAt(today, 9).getTime() - 60_000) });
    expect(to(a.email)).toHaveLength(0);
    await runBillingTick(h.ctx, { now: istAt(today, 9) });
    await runBillingTick(h.ctx, { now: new Date(istAt(today, 9).getTime() + 60_000) });
    expect(to(a.email).map((m) => m.subject)).toEqual([`Your Sutra trial ends on ${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(ends)}`]);
  });

  it('sends one paused email when a trial ends, and retries a failed send', async () => {
    const a = await h.signup('npause');
    await setWorkspaceBilling(h.ctx.sql, a.workspaceId, { trial_ends_at: new Date(Date.now() - 60_000) });
    mail.fail.on = true;
    await runBillingTick(h.ctx);
    mail.fail.on = false;
    const [none] = await h.ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM billing_notices WHERE workspace_id = ${a.workspaceId}`;
    expect(none?.n).toBe(0);
    await runBillingTick(h.ctx);
    await runBillingTick(h.ctx);
    const sent = to(a.email);
    expect(sent.map((m) => m.subject)).toEqual(['Your Sutra assistant is paused']);
    expect(sent[0]!.text).toContain('Your free trial of Sutra has ended');
  });

  it('sends payment_failed for a manual period that ended, with the payment note', async () => {
    const a = await h.signup('ndue');
    await runAdminCommand(h.ctx, ['set-plan', a.workspaceId, 'starter', 'monthly']);
    await setWorkspaceBilling(h.ctx.sql, a.workspaceId, { period_end: new Date(Date.now() - 3600_000) });
    await runBillingTick(h.ctx);
    await runBillingTick(h.ctx);
    const sent = to(a.email).filter((m) => m.subject === 'Your Sutra plan has ended: payment is due');
    expect(sent).toHaveLength(1);
  });
});

describe('renewal emails', () => {
  async function planEndingIn(label: string, days: number): Promise<{ email: string; workspaceId: string; today: string }> {
    const a = await h.signup(label);
    await runAdminCommand(h.ctx, ['set-plan', a.workspaceId, 'starter', 'monthly']);
    const today = istDateKey(new Date());
    await setWorkspaceBilling(h.ctx.sql, a.workspaceId, { period_end: istAt(addDaysToKey(today, days), 12) });
    return { email: a.email, workspaceId: a.workspaceId, today };
  }

  it('without a subscription: 7 days before, then a reminder the day before, unless renewed', async () => {
    const a = await planEndingIn('nrenew', 7);
    await runBillingTick(h.ctx, { now: new Date(istAt(a.today, 9).getTime() - 60_000) });
    expect(to(a.email)).toHaveLength(0);
    await runBillingTick(h.ctx, { now: istAt(a.today, 9) });
    await runBillingTick(h.ctx, { now: istAt(addDaysToKey(a.today, 6), 9) });
    expect(to(a.email).map((m) => m.subject.split(':')[0]!.split(' runs')[0])).toEqual(['Your Sutra plan', 'Reminder']);

    const b = await planEndingIn('nrenewed', 7);
    await runBillingTick(h.ctx, { now: istAt(b.today, 9) });
    await runAdminCommand(h.ctx, ['renew', b.workspaceId]);
    await runBillingTick(h.ctx, { now: istAt(addDaysToKey(b.today, 6), 9) });
    expect(to(b.email)).toHaveLength(1);
  });

  /** Razorpay mode with made-up test keys and no reachable API: nothing is ever sent anywhere. */
  async function withTestKeys(fn: () => Promise<void>): Promise<void> {
    const saved = { ...config.billing };
    Object.assign(config.billing, { razorpayKeyId: 'rzp_test_made-up-key', razorpayKeySecret: '', razorpayApiBase: 'http://127.0.0.1:9' });
    setBillingMode('razorpay');
    try {
      await fn();
    } finally {
      Object.assign(config.billing, saved);
      setBillingMode('manual');
    }
  }

  it('with a change booked for the renewal: names the new plan and its first charge', async () => {
    const a = await planEndingIn('nnext', 7);
    const [w] = await h.ctx.sql<{ period_end: Date }[]>`SELECT period_end FROM workspaces WHERE id = ${a.workspaceId}`;
    await withTestKeys(async () => {
      await h.ctx.sql`
        INSERT INTO billing_subscriptions (workspace_id, account_mode, provider_subscription_id, provider_plan_id, plan, period, amount_paise, role, status, start_at)
        VALUES (${a.workspaceId}, 'test', ${`sub_test_c_${a.workspaceId}`}, 'plan_test', 'starter', 'monthly', 99900, 'current', 'active', NULL),
               (${a.workspaceId}, 'test', ${`sub_test_x_${a.workspaceId}`}, 'plan_test', 'pro', 'monthly', 599900, 'next', 'authenticated', ${w!.period_end})`;
      await runBillingTick(h.ctx, { now: istAt(addDaysToKey(a.today, 6), 9) });
    });
    const [mail1] = to(a.email);
    expect(mail1?.text).toContain('Your plan switches to Pro on');
    expect(mail1?.text).toContain('The first charge is ₹5,999 for the next month.');
    expect(mail1?.text).not.toContain('Your Starter plan renews');
  });

  it('with a subscription: only the day before; never when cancelled', async () => {
    const a = await planEndingIn('nsub', 7);
    await withTestKeys(async () => {
      await h.ctx.sql`
        INSERT INTO billing_subscriptions (workspace_id, account_mode, provider_subscription_id, provider_plan_id, plan, period, amount_paise, role, status)
        VALUES (${a.workspaceId}, 'test', ${`sub_test_n_${a.workspaceId}`}, 'plan_test', 'starter', 'monthly', 99900, 'current', 'active')`;
      await runBillingTick(h.ctx, { now: istAt(a.today, 9) });
      expect(to(a.email)).toHaveLength(0);
      await runBillingTick(h.ctx, { now: istAt(addDaysToKey(a.today, 6), 9) });
      expect(to(a.email).map((m) => m.subject)).toEqual([expect.stringContaining('Your Sutra plan renews on')]);
      expect(to(a.email)[0]?.text).toContain('Your Starter plan renews on');
    });
    const c = await planEndingIn('ncancel', 7);
    await setWorkspaceBilling(h.ctx.sql, c.workspaceId, { billing_status: 'cancelled' });
    await runBillingTick(h.ctx, { now: istAt(c.today, 9) });
    await runBillingTick(h.ctx, { now: istAt(addDaysToKey(c.today, 6), 9) });
    expect(to(c.email)).toHaveLength(0);
  });
});

describe('wording and switch-on', () => {
  it('never says "₹0 per answer" or "+ GST", and always closes with the workspace line', () => {
    const d: NoticeData = {
      firstName: 'Asha', workspace: 'Asha Rentals', publicUrl: 'https://sutra.example', mode: 'manual', plan: 'Starter', periodWord: 'month',
      amount: '₹999', date: '5 December 2026', date2: '1 January 2027', used: 2400, paid: 3000, grace: 750, percent: 80, carried: 0,
      packAnswers: 0, storage: '1 MB of 1.0 GB', pages: '1 of 10,000', reason: 'trial_ended', manualNote: null, trial: false, subscription: false, payOnline: false, next: null,
    };
    const kinds = ['answers_80', 'answers_100', 'answers_limited', 'trial_ending', 'paused', 'payment_failed', 'renewal', 'renewal_reminder'] as const;
    for (const kind of kinds) {
      for (const variant of [d, { ...d, trial: true }, { ...d, mode: 'razorpay' as const, subscription: true }]) {
        const { text } = noticeEmail(kind, variant);
        expect(text).not.toContain('₹0 per answer');
        expect(text).not.toContain('+ GST');
        expect(text).toContain('You are getting this email because you own the Asha Rentals workspace on Sutra.');
      }
    }
    const rzp = noticeEmail('answers_limited', { ...d, mode: 'razorpay' }).text;
    expect(rzp).toContain('A bigger plan starts at your next renewal');
    // At 100% a bigger plan cannot help this month online, and a request is what the owner sends in manual mode.
    expect(noticeEmail('answers_100', { ...d, mode: 'razorpay' }).text).toContain('To keep full answers this month, add an answer pack. A bigger plan starts at your next renewal');
    expect(noticeEmail('answers_100', d).text).toContain('To keep full answers, ask for an answer pack or a bigger plan');
    expect(noticeEmail('trial_ending', d).text).toContain('send your request a few days before then');
    expect(noticeEmail('trial_ending', { ...d, mode: 'razorpay' }).text).toContain('choose a plan before then:');
    expect(noticeEmail('trial_ending', d).text).toContain('Plans start at ₹999 a month. Prices exclude GST');
    expect(noticeEmail('answers_80', d).text).toContain('1,000 extra answers for ₹299, or 5,000 for ₹999, each valid for 12 months.');
  });

  it('moves every trial at switch-on, once', async () => {
    const a = await h.signup('nswitch');
    const old = new Date(Date.now() - 30 * 86_400_000);
    await setWorkspaceBilling(h.ctx.sql, a.workspaceId, { created_at: old, trial_started_at: old, trial_ends_at: new Date(old.getTime() + 14 * 86_400_000) });
    setBillingMode('off');
    await recordMode(h.ctx.sql, new Date());
    setBillingMode('manual');
    const now = new Date();
    const first = await recordMode(h.ctx.sql, now);
    expect(first.switchedOn).toBe(true);
    const [w] = await h.ctx.sql<{ trial_ends_at: Date }[]>`SELECT trial_ends_at FROM workspaces WHERE id = ${a.workspaceId}`;
    expect(w?.trial_ends_at.getTime()).toBe(now.getTime() + 14 * 86_400_000);
    expect((await recordMode(h.ctx.sql, new Date())).switchedOn).toBe(false);
    await runBillingTick(h.ctx);
    expect(to(a.email).filter((m) => m.subject === 'Your Sutra assistant is paused')).toHaveLength(0);
  });

  it('sends nothing with billing off', async () => {
    setBillingMode('off');
    expect((await runBillingTick(h.ctx)).emails).toBe(0);
    setBillingMode('manual');
  });
});
