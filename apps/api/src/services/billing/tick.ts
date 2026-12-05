/** The worker's billing job, every 15 minutes while billing is on: statuses, months and emails (spec §1.12, §5.7). */
import { PLANS, autoDebitAllowed, formatRupees, planById, type BillingPeriod } from '@sutra/shared';
import { config } from '../../config';
import type { AppContext } from '../../context';
import { prettyBytes } from '../../lib/bytes';
import { answerState, effectiveStatus, likelyFullOn, limitsFor } from './limits';
import { billingMode, billingOn } from './mode';
import { closeOpenMonth, currentMonth, type UsageMonth } from './months';
import { markNoticeHandled, noticeEmail, sendNoticeOnce, type NoticeData, type NoticeKind } from './notices';
import { addDays, addDaysToKey, formatDateIST, istAt, istDateKey } from './periods';
import { loadBillingRows, ownerContact, pagesUsed, packsLeft, storagePackBytes, storageUsedBytes, type BillingRow } from './state';
import { invalidateGate } from './gate';
import { retryCancellations, sendUnexpectedCharges, syncSubscriptions } from './sync';
import { nextChange } from './view';

export interface TickReport {
  paused: number;
  pastDue: number;
  monthsOpened: number;
  emails: number;
  synced: number;
}

function mode(): 'manual' | 'razorpay' {
  return billingMode() === 'razorpay' ? 'razorpay' : 'manual';
}

/** The worker's billing job (every 15 minutes). Returns at once when billing is off. */
export async function runBillingTick(ctx: AppContext, opts: { now?: Date } = {}): Promise<TickReport> {
  const report: TickReport = { paused: 0, pastDue: 0, monthsOpened: 0, emails: 0, synced: 0 };
  if (!billingOn()) return report;
  const now = opts.now ?? new Date();
  const moved = await advanceStatuses(ctx, now);
  report.paused = moved.paused;
  report.pastDue = moved.pastDue;
  report.monthsOpened = await rollMonths(ctx, now);
  report.emails = await sendNotices(ctx, now);
  if (billingMode() === 'razorpay') {
    // Cancellations first: a missed one charges the customer twice (§5.5, §5.8).
    await retryCancellations(ctx, now);
    report.synced = await syncSubscriptions(ctx, { limit: 20, now });
    report.emails += await sendUnexpectedCharges(ctx, now);
  }
  return report;
}

/** Stores what effectiveStatus implies. Pausing records paused_at and delete_after and closes the usage month; it
 *  never deletes anything. */
/** Runs one workspace's part of the tick; an error there is logged and the others still get theirs. */
async function each(ctx: AppContext, rows: BillingRow[], step: string, fn: (row: BillingRow) => Promise<void>): Promise<void> {
  for (const row of rows) {
    try {
      await fn(row);
    } catch (err) {
      ctx.log.error({ workspaceId: row.id, step, err: (err as Error).message }, 'billing tick failed for a workspace');
    }
  }
}

export async function advanceStatuses(ctx: AppContext, now: Date): Promise<{ paused: number; pastDue: number }> {
  let paused = 0;
  let pastDue = 0;
  await each(ctx, await loadBillingRows(ctx.sql, { notSample: true }), 'status', async (row) => {
    const eff = effectiveStatus(row, now, mode());
    if (eff.status === row.status) return;
    // The decision was made from the row as loaded; a charge or `billing renew` since then moves period_end (or the
    // trial end, or pause_after) without changing the status, and must not be overwritten by it.
    // Milliseconds, as the row was read: the database keeps microseconds (a now() default), a JS date does not.
    const unchanged = ctx.sql`
      id = ${row.id} AND billing_status = ${row.status}
      AND date_trunc('milliseconds', period_end) IS NOT DISTINCT FROM ${row.periodEnd}::timestamptz
      AND date_trunc('milliseconds', pause_after) IS NOT DISTINCT FROM ${row.pauseAfter}::timestamptz
      AND date_trunc('milliseconds', trial_ends_at) = ${row.trialEndsAt}::timestamptz`;
    if (eff.status === 'paused') {
      const done = await ctx.sql`
        UPDATE workspaces SET billing_status = 'paused', pause_reason = ${eff.reason}, paused_at = ${now},
          delete_after = ${addDays(now, PLANS.pausedRetentionDays)}, past_due_since = ${eff.pastDueSince}, pause_after = ${eff.pauseAfter}
        WHERE ${unchanged}`;
      if (done.count) {
        await closeOpenMonth(ctx.sql, row.id, now);
        paused++;
      }
    } else if (eff.status === 'past_due') {
      const done = await ctx.sql`
        UPDATE workspaces SET billing_status = 'past_due', past_due_since = ${eff.pastDueSince}, pause_after = ${eff.pauseAfter}
        WHERE ${unchanged}`;
      if (done.count) pastDue++;
    }
    invalidateGate(row.id);
  });
  return { paused, pastDue };
}

/** Rolls months over for idle workspaces too (requests roll them lazily). */
export async function rollMonths(ctx: AppContext, now: Date): Promise<number> {
  let opened = 0;
  await each(ctx, await loadBillingRows(ctx.sql, { notSample: true }), 'months', async (row) => {
    if (row.status === 'paused') return;
    const [before] = await ctx.sql<{ id: number }[]>`SELECT id FROM usage_months WHERE workspace_id = ${row.id} AND closed_at IS NULL`;
    const month = await currentMonth(ctx.sql, row, now, mode());
    if (month && month.id !== before?.id) opened++;
  });
  return opened;
}

const PERIOD_WORD: Record<BillingPeriod, string> = { monthly: 'month', quarterly: '3 months', annual: 'year' };

interface Owner {
  email: string;
  name: string;
}

/** The authorised change booked for the renewal (razorpay mode), as the renewal email words it. */
async function bookedChange(ctx: AppContext, row: BillingRow): Promise<NoticeData['next']> {
  if (mode() !== 'razorpay') return null;
  const next = await nextChange(ctx.sql, row.id);
  if (!next) return null;
  return { plan: planById(next.plan).name, amount: formatRupees(planById(next.plan).price[next.period]), periodWord: PERIOD_WORD[next.period] };
}

async function noticeData(ctx: AppContext, row: BillingRow, owner: Owner, month: UsageMonth | null, now: Date): Promise<NoticeData> {
  const eff = effectiveStatus(row, now, mode());
  const limits = limitsFor({ ...row, status: eff.status });
  const left = await packsLeft(ctx.sql, row.id, now);
  const state = month ? answerState({ used: month.answers, allowance: month.allowance, carried: month.carried, packsUsed: month.packsDebited, packsLeft: left, grace: month.grace }) : null;
  const subscription = mode() === 'razorpay' && row.hasSubscription;
  const storageUsed = await storageUsedBytes(ctx.sql, row.id);
  const storageLimit = limits.storageBytes + (await storagePackBytes(ctx.sql, row.id, now));
  const pages = await pagesUsed(ctx.sql, row.id);
  return {
    firstName: owner.name.trim().split(/\s+/)[0] || 'there',
    workspace: row.name,
    publicUrl: config.publicUrl,
    mode: mode(),
    plan: row.plan ? planById(row.plan).name : null,
    periodWord: row.period ? PERIOD_WORD[row.period] : null,
    amount: row.plan && row.period ? formatRupees(planById(row.plan).price[row.period]) : null,
    date: null,
    date2: null,
    used: month?.answers ?? null,
    paid: state?.paid ?? null,
    grace: month?.grace ?? null,
    percent: state?.percentOfPaid ?? null,
    carried: month?.carried ?? null,
    packAnswers: month?.packsDebited ?? null,
    storage: `${prettyBytes(storageUsed)} of ${prettyBytes(storageLimit)}`,
    pages: `${pages.toLocaleString('en-IN')} of ${limits.indexedPages.toLocaleString('en-IN')}`,
    reason: eff.status === 'paused' ? eff.reason : null,
    manualNote: config.billing.manualNote || null,
    trial: !row.plan,
    subscription,
    next: subscription ? await bookedChange(ctx, row) : null,
    payOnline: !subscription && mode() === 'razorpay' && !!row.plan && !!row.period && autoDebitAllowed(row.plan, row.period),
  };
}

const STAGE_KINDS = { alert80: 'answers_80', alert100: 'answers_100', limited: 'answers_limited' } as const;
const STAGE_ORDER: (keyof typeof STAGE_KINDS)[] = ['alert80', 'alert100', 'limited'];

/** Emails what §6.7 lists, each once. */
export async function sendNotices(ctx: AppContext, now: Date): Promise<number> {
  let sent = 0;
  await each(ctx, await loadBillingRows(ctx.sql, { notSample: true }), 'emails', async (row) => {
    const owner = await ownerContact(ctx.sql, row.id);
    if (!owner) return;
    const eff = effectiveStatus(row, now, mode());
    const month = eff.status === 'paused' ? null : await currentMonth(ctx.sql, row, now, mode());
    const base = await noticeData(ctx, row, owner, month, now);
    const send = async (kind: NoticeKind, key: string, extra: Partial<NoticeData>): Promise<void> => {
      const mail = noticeEmail(kind, { ...base, ...extra });
      if (await sendNoticeOnce(ctx, row.id, kind, key, { to: owner.email, ...mail })) sent++;
    };
    if (eff.status === 'paused' && row.pausedAt) {
      await send('paused', `paused:${row.pausedAt.toISOString()}`, { date: row.deleteAfter ? formatDateIST(row.deleteAfter) : null });
      return;
    }
    if (eff.status === 'past_due' && eff.pastDueSince) {
      await send('payment_failed', `past_due:${istDateKey(eff.pastDueSince)}`, {
        date: eff.pauseAfter ? formatDateIST(eff.pauseAfter) : null,
        date2: row.periodEnd ? formatDateIST(row.periodEnd) : null,
      });
    }
    if (eff.status === 'trialing') {
      const endKey = istDateKey(row.trialEndsAt);
      if (now >= istAt(addDaysToKey(endKey, -3), 9) && now < row.trialEndsAt) await send('trial_ending', `trial:${endKey}`, { date: formatDateIST(row.trialEndsAt) });
    }
    if (eff.status === 'active' && row.periodEnd && now < row.periodEnd) {
      const endKey = istDateKey(row.periodEnd);
      const extra = { date: formatDateIST(row.periodEnd) };
      const dayBefore = istAt(addDaysToKey(endKey, -1), 9);
      if (base.subscription) {
        if (now >= dayBefore) await send('renewal', `renewal:${endKey}`, extra);
      } else {
        if (now >= dayBefore) await send('renewal_reminder', `renewal_reminder:${endKey}`, extra);
        else if (now >= istAt(addDaysToKey(endKey, -7), 9)) await send('renewal', `renewal:${endKey}`, extra);
      }
    }
    if (month) sent += await sendAnswerAlert(ctx, row, month, base, owner, now);
  });
  return sent;
}

/** Only the highest alert reached is sent; the lower ones are recorded as handled and never sent later. */
async function sendAnswerAlert(ctx: AppContext, row: BillingRow, month: UsageMonth, base: NoticeData, owner: Owner, now: Date): Promise<number> {
  const left = await packsLeft(ctx.sql, row.id, now);
  const state = answerState({ used: month.answers, allowance: month.allowance, carried: month.carried, packsUsed: month.packsDebited, packsLeft: left, grace: month.grace });
  if (state.stage === 'normal') return 0;
  const key = `month:${month.id}`;
  const reached = STAGE_ORDER.indexOf(state.stage);
  for (const lower of STAGE_ORDER.slice(0, reached)) await markNoticeHandled(ctx.sql, row.id, STAGE_KINDS[lower], key);
  const full = likelyFullOn(month.answers, state.paid, month.startsAt, month.endsAt, now);
  const mail = noticeEmail(STAGE_KINDS[state.stage], {
    ...base,
    date: full ? formatDateIST(full) : null,
    date2: formatDateIST(month.endsAt),
  });
  return (await sendNoticeOnce(ctx, row.id, STAGE_KINDS[state.stage], key, { to: owner.email, ...mail })) ? 1 : 0;
}
