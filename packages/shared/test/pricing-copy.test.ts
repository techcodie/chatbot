import { describe, expect, it } from 'vitest';
import {
  BILLING_PERIODS,
  PLAN_IDS,
  PLANS,
  alertCopy,
  billedLabel,
  formatCount,
  formatDay,
  istDaysLeft,
  periodLabel,
  periodMonths,
  planById,
  priceLine,
  storageHeadline,
  type BillingAlert,
  type BillingAlertKind,
  type WorkspaceBilling,
} from '../src/index';

type State = Pick<WorkspaceBilling, 'mode' | 'status' | 'hasSubscription'>;
const DATE = '2026-12-05T10:00:00.000Z';
const alert = (kind: BillingAlertKind, count: number | null = null, date: string | null = DATE): BillingAlert => ({ kind, date, count });
const ALL_KINDS: BillingAlertKind[] = ['paused', 'past_due', 'limited', 'storage_full', 'pages_full', 'answers_grace', 'trial_ending', 'answers_80'];
const STATES: State[] = (['manual', 'razorpay'] as const).flatMap((mode) =>
  (['trialing', 'active', 'past_due', 'paused', 'cancelled'] as const).flatMap((status) =>
    [true, false].map((hasSubscription) => ({ mode, status, hasSubscription })),
  ),
);

describe('priceLine', () => {
  it('gives the amount, the unit and a rounded monthly equivalent for every plan and period', () => {
    for (const id of PLAN_IDS) {
      for (const period of BILLING_PERIODS) {
        const price = planById(id).price[period];
        const line = priceLine(id, period);
        expect(line.amount).toBe(`₹${formatCount(price)}`);
        if (period === 'monthly') {
          expect(line).toEqual({ amount: line.amount, unit: 'a month', perMonth: null });
        } else {
          expect(line.unit).toBe(period === 'quarterly' ? 'every 3 months' : 'a year');
          expect(line.perMonth).toBe(`about ₹${formatCount(Math.round(price / periodMonths(period)))} a month`);
        }
      }
    }
  });

  it('matches the worked examples', () => {
    expect(priceLine('starter', 'monthly')).toEqual({ amount: '₹999', unit: 'a month', perMonth: null });
    expect(priceLine('starter', 'quarterly')).toEqual({ amount: '₹2,749', unit: 'every 3 months', perMonth: 'about ₹916 a month' });
    expect(priceLine('starter', 'annual')).toEqual({ amount: '₹9,990', unit: 'a year', perMonth: 'about ₹833 a month' });
    expect(priceLine('business', 'annual').amount).toBe('₹1,19,990');
  });
});

describe('labels', () => {
  it('names the periods as the pricing page does', () => {
    expect(BILLING_PERIODS.map(periodLabel)).toEqual(['Monthly', 'Quarterly (about 8% off)', 'Annual (2 months free)']);
    expect(BILLING_PERIODS.map(billedLabel)).toEqual(['billed monthly', 'billed every 3 months', 'billed yearly']);
  });

  it('gives each plan its storage headline', () => {
    expect(PLANS.plans.map((p) => storageHeadline(p.limits.storageBytes))).toEqual(['1 GB', '10 GB', '50 GB', '100 GB']);
  });

  it('formats counts the Indian way and dates in India time', () => {
    expect(formatCount(100000)).toBe('1,00,000');
    expect(formatCount(3000)).toBe('3,000');
    expect(formatDay('2026-12-04T20:00:00.000Z')).toBe('5 December 2026');
  });
});

describe('alertCopy', () => {
  it('has the exact text for each alert', () => {
    const active: State = { mode: 'razorpay', status: 'active', hasSubscription: true };
    expect(alertCopy(alert('paused'), { ...active, status: 'paused' })).toEqual({
      text: 'Your assistant is paused. Visitors can leave their questions, but it does not answer them. We keep your data until 5 December 2026.',
      link: { href: '/app/billing', label: 'Choose a plan' },
    });
    expect(alertCopy(alert('storage_full'), active).text).toBe(
      'Your file storage is full, so new uploads are refused. Remove files, use "Save space", or add storage.',
    );
    expect(alertCopy(alert('pages_full'), active).text).toBe(
      'Your text pages are full, so new documents are refused. Remove a document or move to a bigger plan.',
    );
    expect(alertCopy(alert('answers_grace', 2500), active)).toEqual({
      text: "This month's answers are used up. Your assistant keeps answering free for 2,500 more.",
      link: { href: '/app/billing', label: 'Add answers' },
    });
    expect(alertCopy(alert('trial_ending', 3), { ...active, status: 'trialing' }).text).toBe('Your free trial ends on 5 December 2026.');
    expect(alertCopy(alert('trial_ending', 0), { ...active, status: 'trialing' }).text).toBe('Your free trial ends today.');
    expect(alertCopy(alert('answers_80', 83), active)).toEqual({
      text: "You have used 83% of this month's answers.",
      link: { href: '/app/billing', label: 'See usage' },
    });
    expect(alertCopy(alert('answers_80', 80), { ...active, status: 'trialing' })).toEqual({
      text: "You have used 80% of your trial's 500 answers.",
      link: { href: '/app/billing', label: 'Choose a plan' },
    });
  });

  it('says how past due ends, with and without a subscription', () => {
    expect(alertCopy(alert('past_due'), { mode: 'razorpay', status: 'past_due', hasSubscription: true })).toEqual({
      text: 'We could not take your last payment. Your assistant keeps answering until 5 December 2026.',
      link: { href: '/app/billing', label: 'Pay now' },
    });
    for (const mode of ['manual', 'razorpay'] as const) {
      expect(alertCopy(alert('past_due'), { mode, status: 'past_due', hasSubscription: false })).toEqual({
        text: 'Your plan has ended. Your assistant keeps answering until 5 December 2026.',
        link: { href: '/app/billing', label: 'How to pay' },
      });
    }
  });

  it('words the limited banner for the mode and the trial', () => {
    const plan = (mode: 'manual' | 'razorpay') => alertCopy(alert('limited'), { mode, status: 'active', hasSubscription: mode === 'razorpay' });
    const trial = (mode: 'manual' | 'razorpay') => alertCopy(alert('limited'), { mode, status: 'trialing', hasSubscription: false });
    expect(plan('razorpay').text).toBe(
      "Your assistant is taking messages: this month's answers are used up. An answer pack brings full answers back within a minute; a bigger plan starts at your next renewal. Otherwise full answers return on 5 December 2026.",
    );
    expect(plan('manual').text).toBe(
      "Your assistant is taking messages: this month's answers are used up. Ask for an answer pack or a bigger plan in Plan and billing; full answers come back as soon as we confirm your payment. Otherwise they return on 5 December 2026.",
    );
    expect(trial('razorpay').text).toBe(
      "Your assistant is taking messages: the trial's 500 answers are used up. Choose a plan and pay online to bring answers back within a minute.",
    );
    expect(trial('manual').text).toBe(
      "Your assistant is taking messages: the trial's 500 answers are used up. Choose a plan in Plan and billing; answers come back as soon as we confirm your payment.",
    );
    expect(plan('manual').link.label).toBe('Add answers');
    expect(trial('manual').link.label).toBe('Choose a plan');
  });

  it('never promises speed it cannot keep, and never mentions GST or a per-answer price', () => {
    for (const state of STATES) {
      for (const kind of ALL_KINDS) {
        for (const count of [0, 3, 85]) {
          const { text, link } = alertCopy(alert(kind, count), state);
          expect(text.length).toBeGreaterThan(10);
          expect(link.href).toBe('/app/billing');
          expect(text).not.toMatch(/at once|straight away|\+ GST|₹0 per answer/);
          if (state.mode === 'razorpay') expect(text).not.toMatch(/bigger plan[^.;]*within a minute/);
        }
      }
    }
  });

  it('keeps every pricing label free of GST add-ons and per-answer prices', () => {
    const texts = [
      ...PLAN_IDS.flatMap((id) => BILLING_PERIODS.map((p) => Object.values(priceLine(id, p)).join(' '))),
      ...BILLING_PERIODS.map(periodLabel),
      ...BILLING_PERIODS.map(billedLabel),
    ];
    for (const t of texts) expect(t).not.toMatch(/\+ GST|₹0 per answer/);
  });
});

describe('istDaysLeft', () => {
  const ist = (local: string) => new Date(`${local}+05:30`);
  it('counts calendar days in India time, 0 on the last day', () => {
    const end = ist('2026-12-19T10:00:00');
    expect(istDaysLeft(end, ist('2026-12-19T05:00:00'))).toBe(0);
    expect(istDaysLeft(end, ist('2026-12-18T09:00:00'))).toBe(1);
    expect(istDaysLeft(end, ist('2026-12-18T23:59:00'))).toBe(1);
    expect(istDaysLeft(end, ist('2026-12-16T09:00:00'))).toBe(3);
    expect(istDaysLeft(end.toISOString(), ist('2026-12-20T09:00:00'))).toBe(0);
  });
});
