/** The plan rules as pure functions (IST months, grace, carry-over, statuses), plus two checks on migration 004. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PLANS } from '@sutra/shared';
import { createContext, type AppContext } from '../src/context';
import {
  answerState,
  carryInto,
  effectiveStatus,
  graceFor,
  likelyFullOn,
  limitsFor,
  pagesForChars,
  playgroundDailyCap,
  refundCap,
} from '../src/services/billing/limits';
import { addMonthsIST, formatDateIST, istAt, istDateKey, periodEndFor, usageMonthAt } from '../src/services/billing/periods';
import type { BillingRow } from '../src/services/billing/state';
import { istDate } from './billing-helpers';

let ctx: AppContext | null = null;

beforeAll(async () => {
  ctx = await createContext({ role: 'api', models: [], threads: 1, poolSize: 2 });
});

afterAll(async () => {
  if (ctx) await ctx.sql.end();
});

function row(over: Partial<BillingRow>): BillingRow {
  return {
    id: 'w',
    name: 'Shop',
    isSample: false,
    createdAt: istDate('2026-11-01T10:00'),
    plan: null,
    status: 'trialing',
    period: null,
    trialStartedAt: istDate('2026-12-01T10:00'),
    trialEndsAt: istDate('2026-12-15T10:00'),
    periodStart: null,
    periodEnd: null,
    pastDueSince: null,
    pauseAfter: null,
    pausedAt: null,
    pauseReason: null,
    deleteAfter: null,
    hasSubscription: false,
    createdBeforeSwitchOn: false,
    ...over,
  };
}

describe('IST months', () => {
  it('clamps the day to the month end and never drifts', () => {
    const jan31 = istDate('2027-01-31T10:00');
    expect(formatDateIST(addMonthsIST(jan31, 1))).toBe('28 February 2027');
    expect(formatDateIST(addMonthsIST(istDate('2028-01-31T10:00'), 1))).toBe('29 February 2028');
    expect(formatDateIST(addMonthsIST(jan31, 2))).toBe('31 March 2027');
    expect(addMonthsIST(jan31, 12).getTime()).toBe(istDate('2028-01-31T10:00').getTime());
  });

  it('counts in IST: 20:00 UTC on 31 January is 1 February in India', () => {
    const anchor = new Date('2027-01-31T20:00:00Z');
    expect(addMonthsIST(anchor, 1).getTime()).toBe(istDate('2027-03-01T01:30').getTime());
  });

  it('finds the usage month for a time, capped at the period end', () => {
    const start = istDate('2026-12-05T09:00');
    const m0 = usageMonthAt(start, istDate('2026-12-20T09:00'), null);
    expect(m0.index).toBe(0);
    expect(m0.startsAt.getTime()).toBe(start.getTime());
    expect(m0.endsAt.getTime()).toBe(istDate('2027-01-05T09:00').getTime());
    const m1 = usageMonthAt(start, istDate('2027-01-05T09:00'), null);
    expect(m1.index).toBe(1);
    expect(m1.startsAt.getTime()).toBe(istDate('2027-01-05T09:00').getTime());
    const end = periodEndFor(start, 'quarterly');
    const months = [0, 1, 2].map((k) => usageMonthAt(start, addMonthsIST(start, k), end));
    expect(months.map((m) => m.index)).toEqual([0, 1, 2]);
    expect(months[2]!.endsAt.getTime()).toBe(end.getTime());
    const capped = usageMonthAt(start, istDate('2026-12-10T09:00'), istDate('2026-12-20T09:00'));
    expect(capped.endsAt.getTime()).toBe(istDate('2026-12-20T09:00').getTime());
  });

  it('formats IST dates and keys', () => {
    expect(istDateKey(new Date('2026-12-04T18:29:00Z'))).toBe('2026-12-04');
    expect(istDateKey(new Date('2026-12-04T18:30:00Z'))).toBe('2026-12-05');
    expect(istAt('2026-12-05', 9).toISOString()).toBe('2026-12-05T03:30:00.000Z');
    expect(formatDateIST(istDate('2026-12-05T09:00'))).toBe('5 December 2026');
  });
});

describe('answer rules', () => {
  it('grace is a quarter of the allowance, at least 100, none in the trial', () => {
    expect(graceFor('plan', 3000)).toBe(750);
    expect(graceFor('plan', 200)).toBe(100);
    expect(graceFor('trial', 500)).toBe(0);
  });

  it('moves through the stages at the exact boundaries', () => {
    const at = (used: number) => answerState({ used, allowance: 1000, carried: 0, packsUsed: 0, packsLeft: 0, grace: 250 });
    expect([799, 800, 999, 1000, 1249, 1250].map((u) => at(u).stage)).toEqual(['normal', 'alert80', 'alert80', 'alert100', 'alert100', 'limited']);
    const trial = (used: number) => answerState({ used, allowance: 500, carried: 0, packsUsed: 0, packsLeft: 0, grace: 0 });
    expect(trial(499).stage).toBe('alert80');
    expect(trial(500).stage).toBe('limited');
    expect(at(799).percentOfPaid).toBe(79);
  });

  it('carries unused allowance into the next month of the same plan only', () => {
    const end = istDate('2027-01-05T09:00');
    const prev = { kind: 'plan' as const, plan: 'starter' as const, allowance: 3000, answers: 1000, endsAt: end, closedEarly: false };
    const target = { kind: 'plan' as const, plan: 'starter' as const, startsAt: end };
    expect(carryInto(prev, target)).toBe(2000);
    expect(carryInto({ ...prev, answers: 3500 }, target)).toBe(0);
    expect(carryInto({ ...prev, closedEarly: true }, target)).toBe(0);
    expect(carryInto(prev, { ...target, startsAt: new Date(end.getTime() + 1) })).toBe(0);
    expect(carryInto({ ...prev, kind: 'trial', plan: null }, target)).toBe(0);
    expect(carryInto(prev, { ...target, plan: 'growth' })).toBe(0);
    // Answers use the month's own allowance first, so carried answers never carry twice.
    expect(carryInto({ ...prev, answers: 0 }, target)).toBe(3000);
  });

  it('caps refunds and playground answers', () => {
    expect(refundCap(0, 0)).toBe(10);
    expect(refundCap(99, 1)).toBe(10);
    expect(refundCap(150, 0)).toBe(15);
    const lim = (plan: 'starter' | 'growth' | 'business' | null) => limitsFor({ status: 'active', plan, isSample: false, createdBeforeSwitchOn: false });
    expect(playgroundDailyCap(lim(null))).toBe(100);
    expect(playgroundDailyCap(lim('starter'))).toBe(100);
    expect(playgroundDailyCap(lim('growth'))).toBe(334);
    expect(playgroundDailyCap(lim('business'))).toBe(3334);
  });

  it('gives the server API to Pro and to trials that existed before switch-on', () => {
    const api = (r: { status: 'trialing' | 'active'; plan: 'starter' | 'pro' | null; isSample: boolean; createdBeforeSwitchOn: boolean }) => limitsFor(r).serverApi;
    expect(api({ status: 'active', plan: null, isSample: true, createdBeforeSwitchOn: true })).toBe(false);
    expect(api({ status: 'trialing', plan: null, isSample: false, createdBeforeSwitchOn: true })).toBe(true);
    expect(api({ status: 'trialing', plan: null, isSample: false, createdBeforeSwitchOn: false })).toBe(false);
    expect(api({ status: 'active', plan: 'starter', isSample: false, createdBeforeSwitchOn: true })).toBe(false);
    expect(api({ status: 'active', plan: 'pro', isSample: false, createdBeforeSwitchOn: false })).toBe(true);
  });

  it('counts text pages and the likely full date', () => {
    expect([0, 1, 3000, 3001].map(pagesForChars)).toEqual([0, 1, 1, 2]);
    const start = istDate('2026-12-01T00:00');
    const end = istDate('2027-01-01T00:00');
    // 100 a day for 10 days, 1,000 left of 2,000: about 10 more days.
    const date = likelyFullOn(1000, 2000, start, end, istDate('2026-12-11T00:00'));
    expect(date?.getTime()).toBe(istDate('2026-12-21T00:00').getTime());
    expect(likelyFullOn(100, 2000, start, end, istDate('2026-12-11T00:00'))).toBeNull();
  });
});

describe('effective status', () => {
  const ends = istDate('2026-12-15T10:00');

  it('pauses a trial on the minute it ends', () => {
    const r = row({ trialEndsAt: ends });
    expect(effectiveStatus(r, new Date(ends.getTime() - 1), 'manual').status).toBe('trialing');
    expect(effectiveStatus(r, ends, 'manual')).toMatchObject({ status: 'paused', reason: 'trial_ended' });
  });

  it('pauses a cancelled plan at its end and a past-due one after its grace', () => {
    expect(effectiveStatus(row({ plan: 'starter', status: 'cancelled', periodEnd: ends }), ends, 'manual')).toMatchObject({ status: 'paused', reason: 'cancelled' });
    const pastDue = row({ plan: 'starter', status: 'past_due', periodEnd: ends, pauseAfter: istDate('2026-12-22T10:00') });
    expect(effectiveStatus(pastDue, istDate('2026-12-21T10:00'), 'manual').status).toBe('past_due');
    expect(effectiveStatus(pastDue, istDate('2026-12-22T10:00'), 'manual')).toMatchObject({ status: 'paused', reason: 'payment' });
  });

  it('gives a manual plan 7 days and a subscription 2 + 7 days after the period end', () => {
    const manual = row({ plan: 'starter', status: 'active', periodStart: istDate('2026-11-15T10:00'), periodEnd: ends });
    expect(effectiveStatus(manual, new Date(ends.getTime() - 1), 'manual').status).toBe('active');
    const due = effectiveStatus(manual, ends, 'manual');
    expect(due.status).toBe('past_due');
    expect(due.pastDueSince?.getTime()).toBe(ends.getTime());
    expect(due.pauseAfter?.getTime()).toBe(istDate('2026-12-22T10:00').getTime());
    expect(effectiveStatus(manual, istDate('2026-12-22T10:00'), 'manual')).toMatchObject({ status: 'paused', reason: 'payment' });
    const sub = { ...manual, hasSubscription: true };
    expect(effectiveStatus(sub, istDate('2026-12-17T09:59'), 'razorpay').status).toBe('active');
    const subDue = effectiveStatus(sub, istDate('2026-12-17T10:00'), 'razorpay');
    expect(subDue.status).toBe('past_due');
    expect(subDue.pauseAfter?.getTime()).toBe(istDate('2026-12-24T10:00').getTime());
    // In manual mode a stray subscription row changes nothing.
    expect(effectiveStatus(sub, ends, 'manual').status).toBe('past_due');
  });

  it('never moves a paused workspace', () => {
    const r = row({ status: 'paused', pauseReason: 'admin', trialEndsAt: ends });
    expect(effectiveStatus(r, istDate('2027-06-01T10:00'), 'manual')).toMatchObject({ status: 'paused', reason: 'admin' });
  });
});

describe('migration 004', () => {
  it('starts trials of 14 days and indexes counted questions', async () => {
    const sql = ctx!.sql;
    const [col] = await sql<{ column_default: string }[]>`
      SELECT column_default FROM information_schema.columns WHERE table_name = 'workspaces' AND column_name = 'trial_ends_at'`;
    expect(col?.column_default).toContain('14 days');
    expect(col?.column_default).toContain(`${PLANS.trialDays} days`);
    const [idx] = await sql`SELECT 1 FROM pg_indexes WHERE indexname = 'questions_usage_month_idx'`;
    expect(idx).toBeTruthy();
  });
});
