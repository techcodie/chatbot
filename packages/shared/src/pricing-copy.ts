/** Display helpers for /pricing and Plan and billing. Kept here, not in apps/web, so the wording is unit-tested:
 *  banner text depends on the mode, the trial and whether a subscription pays, and none may promise what the
 *  workspace cannot do. */
import type { BillingAlert, WorkspaceBilling } from './billing';
import { formatRupees, periodMonths, planById, type BillingPeriod, type PlanId } from './plans';

const COUNT = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
const GB = 1024 ** 3;
const MB = 1024 ** 2;

/** en-IN grouping: '1,00,000'. */
export function formatCount(n: number): string {
  return COUNT.format(n);
}

/** "5 December 2026", in India time: every date a customer sees is in Asia/Kolkata. */
export function formatDay(iso: string | Date): string {
  return DAY.format(typeof iso === 'string' ? new Date(iso) : iso);
}

const KEY = new Intl.DateTimeFormat('en-GB', { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'Asia/Kolkata' });

/** The India-time calendar day of a moment, as a day number (days since 1970-01-01). */
function istDayNumber(d: Date | number): number {
  const part = (type: string) => Number(KEY.formatToParts(d).find((p) => p.type === type)?.value ?? 0);
  return Date.UTC(part('year'), part('month') - 1, part('day')) / 86_400_000;
}

/** Calendar days in India time from `now` to `end`: 0 on the day it ends, 1 the day before. Never below 0. A count of
 *  24-hour blocks would say "1 day left" on the last day and "2 days left" the evening before. */
export function istDaysLeft(end: string | Date, now: Date | number = Date.now()): number {
  return Math.max(0, istDayNumber(typeof end === 'string' ? new Date(end) : end) - istDayNumber(now));
}

export function priceLine(plan: PlanId, period: BillingPeriod): { amount: string; unit: string; perMonth: string | null } {
  const price = planById(plan).price[period];
  const months = periodMonths(period);
  const unit = period === 'monthly' ? 'a month' : period === 'quarterly' ? 'every 3 months' : 'a year';
  // Monthly equivalents round to the nearest rupee and say "about", so ₹2,749 ÷ 3 reads "about ₹916 a month".
  const perMonth = months === 1 ? null : `about ${formatRupees(Math.round(price / months))} a month`;
  return { amount: formatRupees(price), unit, perMonth };
}

export function periodLabel(period: BillingPeriod): string {
  return period === 'monthly' ? 'Monthly' : period === 'quarterly' ? 'Quarterly (about 8% off)' : 'Annual (2 months free)';
}

export function billedLabel(period: BillingPeriod): string {
  return period === 'monthly' ? 'billed monthly' : period === 'quarterly' ? 'billed every 3 months' : 'billed yearly';
}

/** The headline on each plan card: '1 GB', '10 GB', '50 GB', '100 GB'. */
export function storageHeadline(bytes: number): string {
  if (bytes >= GB) return `${formatCount(Math.round((bytes / GB) * 10) / 10)} GB`;
  return `${formatCount(Math.round(bytes / MB))} MB`;
}

type AlertState = Pick<WorkspaceBilling, 'mode' | 'status' | 'hasSubscription'>;
export interface AlertCopy {
  text: string;
  link: { href: string; label: string };
}

const BILLING_HREF = '/app/billing';
const link = (label: string) => ({ href: BILLING_HREF, label });
const onDay = (alert: BillingAlert) => (alert.date ? formatDay(alert.date) : null);

function limitedCopy(alert: BillingAlert, state: AlertState): AlertCopy {
  const online = state.mode === 'razorpay';
  if (state.status === 'trialing') {
    return {
      text: online
        ? "Your assistant is taking messages: the trial's 500 answers are used up. Choose a plan and pay online to bring answers back within a minute."
        : "Your assistant is taking messages: the trial's 500 answers are used up. Choose a plan in Plan and billing; answers come back as soon as we confirm your payment.",
      link: link('Choose a plan'),
    };
  }
  const day = onDay(alert);
  // Only a pack is quick online: a bigger plan starts at the next renewal, so no text may say it brings answers back.
  const text = online
    ? "Your assistant is taking messages: this month's answers are used up. An answer pack brings full answers back within a minute; a bigger plan starts at your next renewal." +
      (day ? ` Otherwise full answers return on ${day}.` : '')
    : "Your assistant is taking messages: this month's answers are used up. Ask for an answer pack or a bigger plan in Plan and billing; full answers come back as soon as we confirm your payment." +
      (day ? ` Otherwise they return on ${day}.` : '');
  return { text, link: link('Add answers') };
}

/** The banner text and link for one alert. Dates are shown in India time. */
export function alertCopy(alert: BillingAlert, state: AlertState): AlertCopy {
  const day = onDay(alert) ?? 'the end of your grace period';
  switch (alert.kind) {
    case 'paused':
      return {
        text: `Your assistant is paused. Visitors can leave their questions, but it does not answer them.${
          alert.date ? ` We keep your data until ${formatDay(alert.date)}.` : ''
        }`,
        link: link('Choose a plan'),
      };
    case 'past_due':
      return state.hasSubscription
        ? { text: `We could not take your last payment. Your assistant keeps answering until ${day}.`, link: link('Pay now') }
        : { text: `Your plan has ended. Your assistant keeps answering until ${day}.`, link: link('How to pay') };
    case 'limited':
      return limitedCopy(alert, state);
    case 'storage_full':
      return {
        text: 'Your file storage is full, so new uploads are refused. Remove files, use "Save space", or add storage.',
        link: link('See usage'),
      };
    case 'pages_full':
      return {
        text: 'Your text pages are full, so new documents are refused. Remove a document or move to a bigger plan.',
        link: link('See usage'),
      };
    case 'answers_grace':
      return {
        text: `This month's answers are used up. Your assistant keeps answering free for ${formatCount(alert.count ?? 0)} more.`,
        link: link('Add answers'),
      };
    case 'trial_ending':
      return {
        text: alert.count === 0 || !alert.date ? 'Your free trial ends today.' : `Your free trial ends on ${formatDay(alert.date)}.`,
        link: link('Choose a plan'),
      };
    case 'answers_80':
      return state.status === 'trialing'
        ? { text: `You have used ${alert.count ?? 80}% of your trial's 500 answers.`, link: link('Choose a plan') }
        : { text: `You have used ${alert.count ?? 80}% of this month's answers.`, link: link('See usage') };
  }
}
