/**
 * Online payment (spec §5.3): a subscription checkout, an answer-pack order and cancelling. State changes only come
 * from verified webhooks and sync; these functions create the provider objects and record what was asked for.
 */
import {
  PLANS,
  autoDebitAllowed,
  planById,
  pricePaise,
  type BillingPeriod,
  type BillingState,
  type CheckoutBody,
  type OrderCheckout,
  type PackCheckoutBody,
  type SubscriptionCheckout,
} from '@sutra/shared';
import type { Sql, TxSql } from '@sutra/db';
import { config } from '../../config';
import type { AppContext } from '../../context';
import type { SessionUser } from '../../lib/auth';
import { HttpError } from '../../routes/util';
import { invalidateGate } from './gate';
import { effectiveStatus } from './limits';
import { adminEmail, billingMode, contactEmail, otherKeyMode, razorpayAccountMode, razorpayReady } from './mode';
import { billingMail } from './mailer';
import { closeOpenMonth } from './months';
import { addDays, formatDateIST } from './periods';
import { RazorpayError, cancelSubscription, createOrder, createSubscription } from './razorpay';
import { loadBillingRow, type BillingRow } from './state';
import { providerPlanId } from './sync';
import { billingState } from './view';
import { lockSubscriptions, runCancels, type PendingCancel, type SubRow as LockedSub } from './webhook';

const SIX_HOURS = 6 * 3600_000;
const TERMINAL = ['cancelled', 'completed', 'expired'];
/** Ten years of renewals for every period; the owner can cancel any time (§5.1). */
const TOTAL_COUNT: Record<BillingPeriod, number> = { monthly: 120, quarterly: 40, annual: 10 };

export function billingOffError(): HttpError {
  return new HttpError(404, 'Plans and billing are not switched on for this server.', 'billing_off');
}

export function notReadyError(): HttpError {
  return new HttpError(503, `Online payment is not set up yet. Please try again later, or write to ${contactEmail()}.`, 'not_ready');
}

function providerError(): HttpError {
  return new HttpError(502, 'The payment service did not answer. Please try again in a minute.', 'provider_error');
}

/** A Razorpay failure becomes 502 provider_error; only its code and description were logged (razorpay.ts). */
async function provider<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (err) {
    if (err instanceof RazorpayError) throw providerError();
    throw err;
  }
}

export async function requireOwner(sql: Sql, user: SessionUser): Promise<void> {
  const [m] = await sql<{ role: string }[]>`SELECT role FROM memberships WHERE workspace_id = ${user.workspaceId} AND user_id = ${user.userId}`;
  if (m?.role !== 'owner') throw new HttpError(403, 'Only the workspace owner can change the plan.', 'not_owner');
}

/** Checkout routes: off → 404, manual → 409 manual_mode (§4.2). */
export function assertRazorpayMode(): void {
  const mode = billingMode();
  if (mode === 'off') throw billingOffError();
  if (mode === 'manual') throw new HttpError(409, 'Online payment is not used on this server. Send a request instead.', 'manual_mode');
}

async function rowFor(sql: Sql, user: SessionUser): Promise<BillingRow> {
  const row = await loadBillingRow(sql, user.workspaceId);
  if (!row) throw new HttpError(404, 'That workspace was not found.', 'not_found');
  return row;
}

function refuseSample(row: BillingRow): void {
  if (row.isSample) throw new HttpError(409, 'The sample workspace has no plan.', 'sample');
}

function describe(plan: CheckoutBody['plan'], period: BillingPeriod): string {
  const every = period === 'monthly' ? 'billed monthly' : period === 'quarterly' ? 'billed every 3 months' : 'billed yearly';
  return `${planById(plan).name} plan, ${every}`;
}

interface SubRow {
  id: number;
  provider_subscription_id: string;
  plan: string;
  period: string;
  role: 'next' | 'current';
  status: string;
  start_at: Date | null;
}

/** Only rows made with the key mode in use: test rows are never used again after going live (§5.2). */
async function liveSubscriptions(sql: Sql, workspaceId: string): Promise<{ current: SubRow | null; next: SubRow | null }> {
  const rows = await sql<SubRow[]>`
    SELECT id, provider_subscription_id, plan, period, role, status, start_at FROM billing_subscriptions
    WHERE workspace_id = ${workspaceId} AND role IN ('current', 'next') AND (${razorpayAccountMode()}::text IS NULL OR account_mode = ${razorpayAccountMode()})`;
  return { current: rows.find((r) => r.role === 'current') ?? null, next: rows.find((r) => r.role === 'next') ?? null };
}

/** 409 pay_by_request first when !autoDebitAllowed(body.plan, body.period) (§1.13, §5.3). */
export async function startSubscriptionCheckout(ctx: AppContext, user: SessionUser, body: CheckoutBody, now = new Date()): Promise<SubscriptionCheckout> {
  if (!autoDebitAllowed(body.plan, body.period)) {
    throw new HttpError(409, 'This plan is paid each period by payment link or bank transfer. Send a request and we will email you how to pay.', 'pay_by_request');
  }
  const row = await rowFor(ctx.sql, user);
  refuseSample(row);
  const accountMode = razorpayAccountMode();
  if (!razorpayReady() || !accountMode) throw notReadyError();
  const planId = await providerPlanId(ctx.sql, body.plan, body.period);
  if (!planId) throw notReadyError();

  const status = effectiveStatus(row, now, 'razorpay').status;
  const { current, next } = await liveSubscriptions(ctx.sql, row.id);
  // 1. Same plan: against the current subscription when one runs, else the workspace (a plan set by hand).
  const live = current && !TERMINAL.includes(current.status) ? current : null;
  const samePlan = live ? live.plan === body.plan && live.period === body.period : row.plan === body.plan && row.period === body.period;
  if (samePlan && status === 'active') throw new HttpError(409, 'You are already on this plan.', 'same_plan');

  // A running plan changes at its renewal; past due, trial and paused start now (§5.3).
  const atRenewal = (status === 'active' || status === 'cancelled') && !!row.periodEnd && row.periodEnd.getTime() > now.getTime();
  if (atRenewal && row.periodEnd!.getTime() - now.getTime() < SIX_HOURS) {
    throw new HttpError(409, 'Your plan renews in a few hours. Choose the new plan after that.', 'renewal_soon');
  }
  const startAt = atRenewal ? row.periodEnd : null;

  // 2. Replacing a next subscription: only one that was never authorised.
  if (next && next.status !== 'created') {
    const when = next.start_at ? formatDateIST(next.start_at) : formatDateIST(now);
    const name = planById(next.plan as CheckoutBody['plan']).name;
    throw new HttpError(409, `A change to ${name} is already set for ${when}.`, 'change_pending');
  }
  const cancels: PendingCancel[] = [];
  if (next) {
    await ctx.sql`UPDATE billing_subscriptions SET role = 'ended', updated_at = ${now} WHERE id = ${next.id} AND role = 'next'`;
    cancels.push({ rowId: next.id, subscriptionId: next.provider_subscription_id, atCycleEnd: false });
  }
  await runCancels(ctx, cancels);

  // 3. The subscription; unused authorisation links lapse after 2 days, or an hour before start_at.
  const unixNow = Math.floor(now.getTime() / 1000);
  const startUnix = startAt ? Math.floor(startAt.getTime() / 1000) : null;
  const expireBy = Math.min(unixNow + 2 * 86400, startUnix ? startUnix - 3600 : Number.MAX_SAFE_INTEGER);
  const notes = { workspace_id: row.id, plan: body.plan, period: body.period, source: 'sutra' };
  const sub = await provider(createSubscription({ planId, totalCount: TOTAL_COUNT[body.period], startAt: startUnix, expireBy, notes }));
  try {
    await ctx.sql`
      INSERT INTO billing_subscriptions (workspace_id, account_mode, provider_subscription_id, provider_plan_id, plan, period, amount_paise, role, status, start_at)
      VALUES (${row.id}, ${accountMode}, ${sub.id}, ${planId}, ${body.plan}, ${body.period}, ${pricePaise(body.plan, body.period)}, 'next', ${sub.status || 'created'}, ${startAt})`;
  } catch (err) {
    // Two checkouts at once (a double click, two tabs): the other one stored its subscription first. This one was never
    // stored, so nothing would ever cancel it; cancel it now, before anyone can authorise it.
    if ((err as { code?: string }).code !== '23505') throw err;
    await cancelSubscription(sub.id, false).catch((e: Error) => ctx.log.error({ subscription: sub.id, err: e.message }, 'cancelling a duplicate checkout subscription failed'));
    throw new HttpError(409, 'A plan change is already being set up. Please finish it, or try again in a minute.', 'change_pending');
  }
  invalidateGate(row.id);
  return {
    kind: 'subscription',
    keyId: config.billing.razorpayKeyId,
    subscriptionId: sub.id,
    name: 'Sutra',
    description: describe(body.plan, body.period),
    prefill: { name: user.name, email: user.email },
    notes,
    startsAt: startAt ? startAt.toISOString() : null,
  };
}

/** An answer pack as a one-time order. Nothing is stored: order.paid grants the pack (§5.6). */
export async function startPackCheckout(ctx: AppContext, user: SessionUser, body: PackCheckoutBody, now = new Date()): Promise<OrderCheckout> {
  const row = await rowFor(ctx.sql, user);
  const status = effectiveStatus(row, now, 'razorpay').status;
  if (row.isSample || status === 'trialing' || status === 'paused') throw new HttpError(409, 'Answer packs need a paid plan. Choose a plan first.', 'needs_plan');
  if (!razorpayReady() || !razorpayAccountMode()) throw notReadyError();
  const pack = PLANS.answerPacks.find((p) => p.id === body.pack);
  if (!pack) throw new HttpError(400, 'Some fields are missing or not valid.', 'invalid');
  const notes = { workspace_id: row.id, pack: pack.id, source: 'sutra' };
  const receipt = `pack_${row.id.slice(0, 8)}_${Math.floor(now.getTime() / 1000)}`;
  const order = await provider(createOrder({ amountPaise: pack.price * 100, receipt, notes }));
  return {
    kind: 'order',
    keyId: config.billing.razorpayKeyId,
    orderId: order.id,
    amount: pack.price * 100,
    currency: 'INR',
    name: 'Sutra',
    description: pack.name,
    prefill: { name: user.name, email: user.email },
    notes,
  };
}

async function pauseCancelled(tx: TxSql, workspaceId: string, now: Date): Promise<void> {
  await tx`
    UPDATE workspaces SET billing_status = 'paused', pause_reason = 'cancelled', paused_at = ${now},
      delete_after = ${addDays(now, PLANS.pausedRetentionDays)}
    WHERE id = ${workspaceId}`;
  await closeOpenMonth(tx, workspaceId, now);
}

/** Cancels the running plan. Rows are marked in the transaction and Razorpay is called after the commit (§5.5). The
 *  subscriptions are locked, then the workspace, and read inside the transaction: a webhook changing roles meanwhile is
 *  waited for, never acted on from a stale read. */
export async function cancelPlan(ctx: AppContext, user: SessionUser, now = new Date()): Promise<BillingState> {
  const row = await rowFor(ctx.sql, user);
  refuseSample(row);
  const mode = billingMode() === 'razorpay' ? 'razorpay' : 'manual';
  const status = effectiveStatus(row, now, mode).status;
  if (status !== 'active' && status !== 'past_due') throw new HttpError(409, 'There is no running plan to cancel.', 'nothing_to_cancel');
  const cancels: PendingCancel[] = [];
  const emailAdmin = await ctx.sql.begin(async (tx: TxSql) => {
    const subs = mode === 'razorpay' ? (await lockSubscriptions(tx, row.id)).filter((s) => !otherKeyMode(s.account_mode)) : [];
    await tx`SELECT id FROM workspaces WHERE id = ${row.id} FOR UPDATE`;
    const current = subs.find((s) => s.role === 'current') ?? null;
    const next = subs.find((s) => s.role === 'next') ?? null;
    const end = async (s: LockedSub): Promise<void> => {
      await tx`UPDATE billing_subscriptions SET role = 'ended', updated_at = ${now} WHERE id = ${s.id}`;
      cancels.push({ rowId: s.id, subscriptionId: s.provider_subscription_id, atCycleEnd: false });
    };
    if (current?.status === 'active') {
      await tx`UPDATE billing_subscriptions SET cancel_at_cycle_end = true, cancel_requested_at = NULL, updated_at = ${now} WHERE id = ${current.id}`;
      await tx`UPDATE workspaces SET billing_status = 'cancelled' WHERE id = ${row.id}`;
      cancels.push({ rowId: current.id, subscriptionId: current.provider_subscription_id, atCycleEnd: true });
      if (next) await end(next);
      return false;
    }
    if (current && (current.status === 'pending' || current.status === 'halted')) {
      // Nothing runs on to a period end while past due, so this pauses at once (§5.3).
      await end(current);
      if (next) await end(next);
      await pauseCancelled(tx, row.id, now);
      return false;
    }
    // No running subscription: manual mode, a plan paid by request, or a plan set by hand. The admin stops the renewals.
    // A change booked for the period end, or a current row Razorpay holds in another state (paused), would still charge,
    // so each is ended and cancelled here too.
    for (const s of [current, next]) if (s && !TERMINAL.includes(s.status)) await end(s);
    await tx`UPDATE workspaces SET billing_status = 'cancelled' WHERE id = ${row.id}`;
    return true;
  });
  if (emailAdmin) {
    const end = row.periodEnd ? formatDateIST(row.periodEnd) : 'now';
    const plan = row.plan ? `${planById(row.plan).name}${row.period ? `, ${row.period}` : ''}` : 'no plan';
    const text = [`Workspace: ${row.name} (${row.id})`, `Plan: ${plan}`, `Runs until ${end}.`, ''].join('\n');
    const ok = await billingMail(ctx)(adminEmail(), `Plan cancelled: ${row.name}`, text);
    if (!ok) ctx.log.warn({ workspace: row.id }, 'plan cancellation email to the admin was not sent');
  }
  invalidateGate(row.id);
  await runCancels(ctx, cancels);
  return billingState(ctx, user, now);
}
