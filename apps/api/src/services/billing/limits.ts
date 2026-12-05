/** The plan rules as pure functions (spec §1.5, §1.9, §5.7): integer maths only, so every boundary is exact. */
import {
  PLANS,
  SERVER_API_FEATURE,
  TRIAL_LIMITS,
  hasFeature,
  planById,
  type BillingStatus,
  type PauseReason,
  type PlanId,
} from '@sutra/shared';
import type { BillingRow } from './state';
import { addDays } from './periods';

export interface EffectiveLimits {
  kind: 'trial' | 'plan';
  plan: PlanId | null;
  /** Per month (plan) or in total (trial). */
  answers: number;
  assistants: number;
  storageBytes: number;
  indexedPages: number;
  ocrPages: number;
  maxFileBytes: number;
  seats: number;
  /** The plan lists the server API; in the trial only for workspaces that existed before switch-on; never the sample. */
  serverApi: boolean;
}

/** plan NULL → the trial's limits. `status` is the effective status: a trial that has ended keeps no server API. */
export function limitsFor(row: { status: BillingStatus; plan: PlanId | null; isSample: boolean; createdBeforeSwitchOn: boolean }): EffectiveLimits {
  if (!row.plan) {
    return {
      kind: 'trial',
      plan: null,
      answers: TRIAL_LIMITS.answersTotal,
      assistants: TRIAL_LIMITS.assistants,
      storageBytes: TRIAL_LIMITS.storageBytes,
      indexedPages: TRIAL_LIMITS.indexedPages,
      ocrPages: TRIAL_LIMITS.ocrPages,
      maxFileBytes: TRIAL_LIMITS.maxFileBytes,
      seats: TRIAL_LIMITS.seats,
      serverApi: !row.isSample && row.status === 'trialing' && row.createdBeforeSwitchOn,
    };
  }
  const l = planById(row.plan).limits;
  return {
    kind: 'plan',
    plan: row.plan,
    answers: l.answersPerMonth,
    assistants: l.assistants,
    storageBytes: l.storageBytes,
    indexedPages: l.indexedPages,
    ocrPages: l.ocrPagesPerMonth,
    maxFileBytes: l.maxFileBytes,
    seats: l.seats,
    serverApi: !row.isSample && hasFeature(row.plan, SERVER_API_FEATURE),
  };
}

/** max(ceil(25% of the allowance), 100) on plan months; none in the trial. */
export function graceFor(kind: 'trial' | 'plan', allowance: number): number {
  if (kind === 'trial') return 0;
  const shareCeil = Math.floor((allowance * PLANS.usage.graceShare * 100 + 99) / 100);
  return Math.max(shareCeil, PLANS.usage.graceMinAnswers);
}

/** §1.5: allowance − answers of `prev`, only for a plan month on the same plan that ran to its end (not closedEarly)
 *  and ended exactly at `target.startsAt`; otherwise 0. */
export function carryInto(
  prev: { kind: 'trial' | 'plan'; plan: PlanId | null; allowance: number; answers: number; endsAt: Date; closedEarly: boolean } | null,
  target: { kind: 'trial' | 'plan'; plan: PlanId | null; startsAt: Date },
): number {
  if (!prev || prev.kind !== 'plan' || target.kind !== 'plan') return 0;
  if (prev.plan !== target.plan || prev.closedEarly) return 0;
  if (prev.endsAt.getTime() !== target.startsAt.getTime()) return 0;
  return Math.max(0, prev.allowance - prev.answers);
}

/** max(100, ceil(allowance ÷ 30)): playground answers a day (§1.9). */
export function playgroundDailyCap(limits: EffectiveLimits): number {
  return Math.max(100, Math.floor((limits.answers + 29) / 30));
}

/** max(10, floor((answers + refunds) ÷ 10)): refunds a usage month allows (§1.1 rule 5). */
export function refundCap(answers: number, refunds: number): number {
  return Math.max(10, Math.floor((answers + refunds) / 10));
}

export interface AnswerNumbers {
  used: number;
  allowance: number;
  carried: number;
  packsUsed: number;
  packsLeft: number;
  grace: number;
}
export interface AnswerState {
  paid: number;
  limitAt: number;
  stage: 'normal' | 'alert80' | 'alert100' | 'limited';
  percentOfPaid: number;
}

export function answerState(n: AnswerNumbers): AnswerState {
  const paid = n.allowance + n.carried + n.packsUsed + n.packsLeft;
  const limitAt = paid + n.grace;
  const stage = n.used >= limitAt ? 'limited' : n.used >= paid ? 'alert100' : n.used * 5 >= paid * 4 ? 'alert80' : 'normal';
  // Floored, so nothing says 80% before the 80% alert.
  const percentOfPaid = Math.floor((n.used * 100) / Math.max(1, paid));
  return { paid, limitAt, stage, percentOfPaid };
}

/** ceil(chars / 3000) */
export function pagesForChars(chars: number): number {
  return Math.floor((chars + 2999) / 3000);
}

/** The likely date of reaching `paid` at the month's rate so far; null when that falls after the month ends. */
export function likelyFullOn(used: number, paid: number, startsAt: Date, endsAt: Date, now: Date): Date | null {
  if (used <= 0) return null;
  if (used >= paid) return now;
  const days = Math.max(1, Math.floor((now.getTime() - startsAt.getTime()) / 86_400_000));
  const daysToFull = Math.ceil(((paid - used) * days) / used);
  const date = addDays(now, daysToFull);
  return date.getTime() > endsAt.getTime() ? null : date;
}

export interface EffectiveStatus {
  status: BillingStatus;
  reason: PauseReason | null;
  pastDueSince: Date | null;
  pauseAfter: Date | null;
}

/** The status the dates imply now (§5.7); the tick stores it, every reader uses it straight away.
 *  A plan with no live provider subscription (row.hasSubscription false) follows the manual rules in either mode. */
export function effectiveStatus(row: BillingRow, now: Date, mode: 'manual' | 'razorpay'): EffectiveStatus {
  const t = now.getTime();
  const stored: EffectiveStatus = {
    status: row.status,
    reason: row.status === 'paused' ? row.pauseReason : null,
    pastDueSince: row.pastDueSince,
    pauseAfter: row.pauseAfter,
  };
  const paused = (reason: PauseReason): EffectiveStatus => ({ status: 'paused', reason, pastDueSince: row.pastDueSince, pauseAfter: row.pauseAfter });
  switch (row.status) {
    case 'trialing':
      return t >= row.trialEndsAt.getTime() ? paused('trial_ended') : stored;
    case 'cancelled':
      return row.periodEnd && t >= row.periodEnd.getTime() ? paused('cancelled') : stored;
    case 'past_due':
      return row.pauseAfter && t >= row.pauseAfter.getTime() ? paused('payment') : stored;
    case 'active': {
      if (!row.periodEnd) return stored;
      const subscription = mode === 'razorpay' && row.hasSubscription;
      // A charge would have moved period_end; with a subscription, sync has asked Razorpay by then.
      const dueAt = subscription ? addDays(row.periodEnd, 2) : row.periodEnd;
      if (t < dueAt.getTime()) return stored;
      const pauseAfter = addDays(row.periodEnd, subscription ? 9 : 7);
      if (t >= pauseAfter.getTime()) return { status: 'paused', reason: 'payment', pastDueSince: row.periodEnd, pauseAfter };
      return { status: 'past_due', reason: null, pastDueSince: row.periodEnd, pauseAfter };
    }
    default:
      return stored;
  }
}
