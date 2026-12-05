/**
 * Razorpay webhooks (spec §5.4–§5.6): the signature over the raw bytes, one transaction per event keyed by their hash,
 * and the subscription's status taken from the payload. sync.ts applies subscriptions read from the API through the
 * same applyEvent, so a webhook and a sync can never disagree about what a state means.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { PLANS, isAnswerPackId, type BillingPeriod, type PlanId } from '@sutra/shared';
import type { Sql, TxSql } from '@sutra/db';
import { config } from '../../config';
import type { AppContext } from '../../context';
import { invalidateGate } from './gate';
import { billingMode, otherKeyMode } from './mode';
import { closeOpenMonth } from './months';
import { addDays, addMonthsIST } from './periods';
import {
  cancelSubscription,
  toOrder,
  toPayment,
  toSubscription,
  type RzpOrder,
  type RzpPayment,
  type RzpSubscription,
} from './razorpay';

export interface RzpEvent {
  event: string;
  created_at: number;
  payload: { subscription?: { entity: RzpSubscription }; payment?: { entity: RzpPayment }; order?: { entity: RzpOrder } };
}

const HEX_SIGNATURE = /^[0-9a-f]{64}$/i;
const TERMINAL = ['cancelled', 'completed', 'expired'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** HMAC-SHA256 of the exact bytes, compared in constant time with each secret (two while rotating). */
export function verifyRazorpaySignature(raw: Buffer, header: string | undefined, secrets: string[]): boolean {
  if (!header || !HEX_SIGNATURE.test(header)) return false;
  const given = Buffer.from(header, 'hex');
  if (given.length !== 32) return false;
  for (const secret of secrets) {
    const want = createHmac('sha256', secret).update(raw).digest();
    if (want.length === given.length && timingSafeEqual(want, given)) return true;
  }
  return false;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function entityOf<T>(payload: Record<string, unknown>, key: string, narrow: (v: unknown) => T | null): { entity: T } | undefined {
  const box = payload[key];
  const entity = isObj(box) ? narrow(box.entity) : null;
  return entity ? { entity } : undefined;
}

/** Parses only after the signature passed; null when the bytes are not an event. */
export function parseEvent(raw: Buffer): RzpEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(raw.toString('utf8'));
  } catch {
    return null;
  }
  if (!isObj(json) || typeof json.event !== 'string' || !json.event) return null;
  const payload = isObj(json.payload) ? json.payload : {};
  const subscription = entityOf(payload, 'subscription', toSubscription);
  const payment = entityOf(payload, 'payment', toPayment);
  const order = entityOf(payload, 'order', toOrder);
  return {
    event: json.event,
    created_at: typeof json.created_at === 'number' ? json.created_at : 0,
    payload: { ...(subscription ? { subscription } : {}), ...(payment ? { payment } : {}), ...(order ? { order } : {}) },
  };
}

/** What billing_events keeps: ids, statuses, amounts, times and our own notes. No customer details. */
export function trimPayload(e: RzpEvent): Record<string, unknown> {
  const out: Record<string, unknown> = { event: e.event, created_at: e.created_at };
  const pick = (notes: Record<string, string>) => ({
    ...(notes.workspace_id ? { workspace_id: notes.workspace_id } : {}),
    ...(notes.pack ? { pack: notes.pack } : {}),
  });
  const s = e.payload.subscription?.entity;
  if (s) {
    out.subscription = { id: s.id, plan_id: s.plan_id, status: s.status, current_start: s.current_start, current_end: s.current_end, charge_at: s.charge_at, start_at: s.start_at, paid_count: s.paid_count, notes: pick(s.notes) };
  }
  const p = e.payload.payment?.entity;
  if (p) {
    out.payment = { id: p.id, status: p.status, amount: p.amount, currency: p.currency, order_id: p.order_id, subscription_id: p.subscription_id ?? null, error_code: p.error_code, notes: pick(p.notes) };
  }
  const o = e.payload.order?.entity;
  if (o) out.order = { id: o.id, status: o.status, amount: o.amount, amount_paid: o.amount_paid, currency: o.currency, notes: pick(o.notes) };
  return out;
}

// ------------------------------------------------------------------------------ applying one event

/** A cancellation the transaction decided; the call is made after the commit and retried by the tick (§5.5). */
export interface PendingCancel {
  rowId: number;
  subscriptionId: string;
  atCycleEnd: boolean;
}

export interface Applied {
  outcome: string;
  workspaceId: string | null;
  subjectId: string | null;
  detail: string;
  cancels: PendingCancel[];
}

export interface SubRow {
  id: number;
  workspace_id: string;
  account_mode: string;
  provider_subscription_id: string;
  plan: PlanId;
  period: BillingPeriod;
  role: 'next' | 'current' | 'ended';
  status: string;
  start_at: Date | null;
  current_start: Date | null;
  current_end: Date | null;
  paid_count: number;
  cancel_at_cycle_end: boolean;
  last_event_at: Date | null;
}

interface WsRow {
  id: string;
  is_sample: boolean;
  billing_status: string;
  period_end: Date | null;
}

function at(unix: number | null): Date | null {
  return unix ? new Date(unix * 1000) : null;
}

function result(outcome: string, workspaceId: string | null, subjectId: string | null, detail = '', cancels: PendingCancel[] = []): Applied {
  return { outcome, workspaceId, subjectId, detail, cancels };
}

async function lockWorkspace(tx: TxSql, workspaceId: string): Promise<WsRow | null> {
  const [w] = await tx<WsRow[]>`SELECT id, is_sample, billing_status, period_end FROM workspaces WHERE id = ${workspaceId} FOR UPDATE`;
  return w ?? null;
}

/** The workspace's live subscription rows (and `also`, even when ended), locked in id order. Every path that changes
 *  subscriptions takes these before the workspace row (§5.5): one lock order, so a webhook, a sync and a cancel never
 *  deadlock, and each reads the roles as they are now rather than before it waited. */
export async function lockSubscriptions(tx: TxSql, workspaceId: string, also: string | null = null): Promise<SubRow[]> {
  return tx<SubRow[]>`
    SELECT id, workspace_id, account_mode, provider_subscription_id, plan, period, role, status, start_at, current_start, current_end,
           paid_count, cancel_at_cycle_end, last_event_at
    FROM billing_subscriptions
    WHERE workspace_id = ${workspaceId} AND (role <> 'ended' OR provider_subscription_id = ${also ?? ''})
    ORDER BY id FOR UPDATE`;
}

/** The subscription row and its workspace, both locked in the one order; null when the subscription is not ours. */
async function lockForSubscription(tx: TxSql, subscriptionId: string): Promise<{ row: SubRow; ws: WsRow } | null> {
  const [found] = await tx<{ workspace_id: string }[]>`SELECT workspace_id FROM billing_subscriptions WHERE provider_subscription_id = ${subscriptionId}`;
  if (!found) return null;
  const row = (await lockSubscriptions(tx, found.workspace_id, subscriptionId)).find((r) => r.provider_subscription_id === subscriptionId);
  const ws = row ? await lockWorkspace(tx, row.workspace_id) : null;
  return row && ws ? { row, ws } : null;
}

/** The subscription's status, period and paid count from the payload, under the row lock then the workspace lock. */
async function applySubscription(tx: TxSql, eventName: string, sub: RzpSubscription, eventAt: Date, now: Date): Promise<Applied> {
  const locked = await lockForSubscription(tx, sub.id);
  // 'ours': made by this app (its notes say so) but no longer stored, e.g. a workspace deleted after 60 days paused.
  if (!locked) return result('unknown_subscription', null, sub.id, sub.notes.source === 'sutra' ? 'ours' : '');
  const { row, ws } = locked;
  // A test-mode subscription after going live (or the other way round) never changes a workspace (§5.2).
  if (otherKeyMode(row.account_mode)) return result('other_mode', ws.id, sub.id, `${row.account_mode} subscription`);
  if (row.role === 'ended') {
    // Money taken on a subscription we had ended (the old plan after a change, or a cancel that never reached Razorpay).
    if (eventName === 'subscription.charged') return result('unexpected_charge', ws.id, sub.id, `paid_count ${sub.paid_count}`);
    return result('ignored_ended', ws.id, sub.id);
  }
  if (row.last_event_at && eventAt.getTime() < row.last_event_at.getTime()) return result('stale', ws.id, sub.id, 'older than the last event');
  if (TERMINAL.includes(row.status) && !TERMINAL.includes(sub.status)) return result('stale', ws.id, sub.id, `already ${row.status}`);

  const newEnd = at(sub.current_end);
  const movesForward = !!newEnd && (!row.current_end || newEnd.getTime() > row.current_end.getTime());
  await tx`
    UPDATE billing_subscriptions SET status = ${sub.status}, paid_count = greatest(paid_count, ${sub.paid_count}),
      current_start = CASE WHEN ${movesForward} THEN ${at(sub.current_start)}::timestamptz ELSE current_start END,
      current_end = CASE WHEN ${movesForward} THEN ${newEnd}::timestamptz ELSE current_end END,
      last_event_at = greatest(coalesce(last_event_at, ${eventAt}::timestamptz), ${eventAt}::timestamptz), updated_at = ${now}
    WHERE id = ${row.id}`;

  const s = sub.status;
  if (s === 'authenticated' && row.role === 'next') return authenticated(tx, row, ws);
  if (s === 'active' && row.role === 'next') return activatedNext(tx, row, ws, sub, now);
  if (s === 'active' && row.role === 'current') return chargedCurrent(tx, row, ws, sub, movesForward);
  if ((s === 'pending' || s === 'halted') && row.role === 'current') {
    await markPastDue(tx, ws, eventAt, s === 'halted');
    return result('applied', ws.id, sub.id, `past due (${s})`);
  }
  if (TERMINAL.includes(s) && row.role === 'current') return endedCurrent(tx, row, ws, now);
  if ((TERMINAL.includes(s) || s === 'halted') && row.role === 'next') {
    await tx`UPDATE billing_subscriptions SET role = 'ended' WHERE id = ${row.id}`;
    const cancels = TERMINAL.includes(s) ? [] : [{ rowId: row.id, subscriptionId: row.provider_subscription_id, atCycleEnd: false }];
    return result('applied', ws.id, sub.id, `next ${s}: ended`, cancels);
  }
  return result('recorded', ws.id, sub.id, `status ${s}`);
}

/** A next subscription authorised: the current one is cancelled at the end of its cycle, or a cancellation undone. */
async function authenticated(tx: TxSql, row: SubRow, ws: WsRow): Promise<Applied> {
  const [cur] = await tx<{ id: number; provider_subscription_id: string; status: string; cancel_at_cycle_end: boolean }[]>`
    SELECT id, provider_subscription_id, status, cancel_at_cycle_end FROM billing_subscriptions
    WHERE workspace_id = ${ws.id} AND role = 'current' FOR UPDATE`;
  if (cur && cur.status === 'active' && !cur.cancel_at_cycle_end) {
    await tx`UPDATE billing_subscriptions SET cancel_at_cycle_end = true, updated_at = now() WHERE id = ${cur.id}`;
    return result('applied', ws.id, row.provider_subscription_id, 'next authorised; current set to cancel at cycle end', [
      { rowId: cur.id, subscriptionId: cur.provider_subscription_id, atCycleEnd: true },
    ]);
  }
  if (ws.billing_status === 'cancelled') {
    await tx`UPDATE workspaces SET billing_status = 'active' WHERE id = ${ws.id}`;
    return result('applied', ws.id, row.provider_subscription_id, 'next authorised; cancellation undone');
  }
  return result('applied', ws.id, row.provider_subscription_id, 'next authorised');
}

/** The next subscription took its first payment: it becomes current, with its plan and period. */
async function activatedNext(tx: TxSql, row: SubRow, ws: WsRow, sub: RzpSubscription, now: Date): Promise<Applied> {
  const cancels: PendingCancel[] = [];
  const old = await tx<{ id: number; provider_subscription_id: string; status: string; current_end: Date | null; cancel_at_cycle_end: boolean }[]>`
    UPDATE billing_subscriptions SET role = 'ended', updated_at = ${now}
    WHERE workspace_id = ${ws.id} AND role = 'current' RETURNING id, provider_subscription_id, status, current_end, cancel_at_cycle_end`;
  for (const o of old) if (!TERMINAL.includes(o.status)) cancels.push({ rowId: o.id, subscriptionId: o.provider_subscription_id, atCycleEnd: false });
  // "Pay again" while past due: the old subscription was charged too (a Razorpay retry, or its failed-payment link)
  // while the new Checkout was open, so the customer paid twice for one period. The tick asks the admin to refund it.
  // A row set to cancel at its cycle end was already reported when that charge arrived.
  const paidTwice = old.find((o) => o.status === 'active' && !o.cancel_at_cycle_end && !!o.current_end && o.current_end.getTime() > now.getTime() + 3600_000);
  await tx`UPDATE billing_subscriptions SET role = 'current', updated_at = ${now} WHERE id = ${row.id}`;
  // A plan change closes the open month; the next one starts at the new period_start (§1.4).
  await closeOpenMonth(tx, ws.id, now);
  await tx`
    UPDATE workspaces SET billing_status = 'active', plan = ${row.plan}, billing_period = ${row.period},
      period_start = ${at(sub.current_start) ?? now}, period_end = ${at(sub.current_end)},
      past_due_since = NULL, pause_after = NULL, paused_at = NULL, pause_reason = NULL, delete_after = NULL
    WHERE id = ${ws.id}`;
  if (paidTwice) return result('unexpected_charge', ws.id, paidTwice.provider_subscription_id, `paid period overlaps the new ${row.plan} plan`, cancels);
  return result('applied', ws.id, sub.id, `active on ${row.plan} ${row.period}`, cancels);
}

/** A charge or activation on the current subscription: the period moves forward only. */
async function chargedCurrent(tx: TxSql, row: SubRow, ws: WsRow, sub: RzpSubscription, newPeriod: boolean): Promise<Applied> {
  const end = at(sub.current_end);
  // A cancelled workspace stays cancelled unless money was taken for a new period (§5.6).
  const status = ws.billing_status === 'cancelled' && !newPeriod ? 'cancelled' : 'active';
  await tx`
    UPDATE workspaces SET billing_status = ${status}, period_end = CASE WHEN period_end IS NULL OR ${end}::timestamptz > period_end THEN ${end}::timestamptz ELSE period_end END,
      past_due_since = NULL, pause_after = NULL, paused_at = NULL, pause_reason = NULL, delete_after = NULL
    WHERE id = ${ws.id}`;
  // A paused workspace's month is reopened by currentMonth on the next request (same anchor, §1.4).
  if (newPeriod && row.cancel_at_cycle_end) return result('unexpected_charge', ws.id, sub.id, 'charged after cancel at cycle end');
  if (newPeriod && ws.billing_status === 'cancelled') return result('applied', ws.id, sub.id, 'charged while cancelled: active again');
  return result('applied', ws.id, sub.id, newPeriod ? 'new period' : 'period unchanged');
}

/** pending: pause 14 days after the first failure; halted: 7 days after the last retry (plans.md §9.5). */
async function markPastDue(tx: TxSql, ws: WsRow, eventAt: Date, halted: boolean): Promise<void> {
  if (ws.billing_status !== 'active' && ws.billing_status !== 'past_due') return;
  const pauseAfter = addDays(eventAt, halted ? 7 : 14);
  await tx`
    UPDATE workspaces SET billing_status = 'past_due', past_due_since = coalesce(past_due_since, ${eventAt}),
      pause_after = CASE WHEN ${halted} THEN ${pauseAfter}::timestamptz ELSE coalesce(pause_after, ${pauseAfter}::timestamptz) END
    WHERE id = ${ws.id}`;
}

/** The current subscription stopped: a next one takes over, the plan runs to period_end, or the workspace pauses. */
async function endedCurrent(tx: TxSql, row: SubRow, ws: WsRow, now: Date): Promise<Applied> {
  await tx`UPDATE billing_subscriptions SET role = 'ended', updated_at = ${now} WHERE id = ${row.id}`;
  const [next] = await tx<{ id: number }[]>`
    SELECT id FROM billing_subscriptions WHERE workspace_id = ${ws.id} AND role = 'next' AND status IN ('authenticated', 'active')`;
  if (next) return result('applied', ws.id, row.provider_subscription_id, 'current ended; next takes over');
  if (ws.period_end && ws.period_end.getTime() > now.getTime()) {
    if (ws.billing_status !== 'paused') await tx`UPDATE workspaces SET billing_status = 'cancelled' WHERE id = ${ws.id}`;
    return result('applied', ws.id, row.provider_subscription_id, 'current ended; runs to period end');
  }
  if (ws.billing_status !== 'paused') {
    const reason = ws.billing_status === 'past_due' ? 'payment' : 'cancelled';
    await tx`
      UPDATE workspaces SET billing_status = 'paused', pause_reason = ${reason}, paused_at = ${now},
        delete_after = ${addDays(now, PLANS.pausedRetentionDays)}
      WHERE id = ${ws.id}`;
    await closeOpenMonth(tx, ws.id, now);
  }
  return result('applied', ws.id, row.provider_subscription_id, 'current ended; paused');
}

/** payment.failed on the current subscription of an active workspace counts as pending (§5.6). Razorpay delivers out of
 *  order and retries for a day, so the same ordering rule as the subscription events applies (§5.5). */
async function applyPaymentFailed(tx: TxSql, p: RzpPayment, eventAt: Date, now: Date): Promise<Applied> {
  if (!p.subscription_id) return result('recorded', null, p.id, 'payment failed (checkout or pack)');
  const locked = await lockForSubscription(tx, p.subscription_id);
  if (!locked || locked.row.role !== 'current') return result('recorded', locked?.ws.id ?? null, p.subscription_id, 'payment failed (not the current subscription)');
  const { row, ws } = locked;
  if (otherKeyMode(row.account_mode)) return result('other_mode', ws.id, p.subscription_id, `${row.account_mode} subscription`);
  if (row.last_event_at && eventAt.getTime() < row.last_event_at.getTime()) return result('stale', ws.id, p.subscription_id, 'older than the last event');
  // A later charge already paid for the period this failure was about.
  if (row.status === 'active' && row.current_start && row.current_start.getTime() >= eventAt.getTime()) {
    return result('stale', ws.id, p.subscription_id, 'a later charge covers it');
  }
  await tx`
    UPDATE billing_subscriptions SET last_event_at = greatest(coalesce(last_event_at, ${eventAt}::timestamptz), ${eventAt}::timestamptz), updated_at = ${now}
    WHERE id = ${row.id}`;
  if (ws.billing_status !== 'active') return result('recorded', ws.id, p.subscription_id, 'payment failed (workspace not active)');
  await markPastDue(tx, ws, eventAt, false);
  return result('applied', ws.id, p.subscription_id, 'past due (payment failed)');
}

/** order.paid: one answer pack per order, checked against the catalogue. Only the order's notes count: the server set
 *  them when it created the order, while a payment's notes come from the Checkout options the browser passes. */
async function applyOrderPaid(tx: TxSql, e: RzpEvent, eventAt: Date): Promise<Applied> {
  const order = e.payload.order?.entity;
  const payment = e.payload.payment?.entity;
  if (!order?.id) return result('ignored_mismatch', null, payment?.order_id ?? null, 'no order');
  const orderId = order.id;
  const notes = order.notes;
  const amount = order.amount_paid || order.amount;
  const currency = order.currency;
  const packId = notes.pack;
  const workspaceId = notes.workspace_id && UUID.test(notes.workspace_id) ? notes.workspace_id : null;
  const pack = isAnswerPackId(packId) ? PLANS.answerPacks.find((p) => p.id === packId) : undefined;
  if (!pack || !workspaceId || currency !== 'INR' || amount !== pack.price * 100) return result('ignored_mismatch', null, orderId, `pack ${packId ?? '-'} amount ${amount} ${currency}`);
  const ws = await lockWorkspace(tx, workspaceId);
  if (!ws || ws.is_sample) return result('ignored_mismatch', null, orderId, 'workspace missing or the sample');
  const added = await tx`
    INSERT INTO answer_packs (workspace_id, pack, answers, expires_at, source, provider_order_id, provider_payment_id, purchased_at)
    VALUES (${ws.id}, ${pack.id}, ${pack.answers}, ${addMonthsIST(eventAt, pack.validMonths)}, 'razorpay', ${orderId}, ${payment?.id ?? null}, ${eventAt})
    ON CONFLICT (provider_order_id) DO NOTHING RETURNING id`;
  return result(added.length ? 'applied' : 'duplicate_order', ws.id, orderId, `pack ${pack.id}`);
}

/** Applies one verified event inside the caller's transaction (also used by sync with a synthetic 'sync' event). */
export async function applyEvent(tx: TxSql, e: RzpEvent, eventAt: Date, now: Date): Promise<Applied> {
  const sub = e.payload.subscription?.entity;
  if ((e.event.startsWith('subscription.') || e.event === 'sync') && sub) return applySubscription(tx, e.event, sub, eventAt, now);
  if (e.event === 'payment.failed' && e.payload.payment) return applyPaymentFailed(tx, e.payload.payment.entity, eventAt, now);
  if (e.event === 'order.paid') return applyOrderPaid(tx, e, eventAt);
  return result('ignored', null, sub?.id ?? e.payload.payment?.entity.id ?? e.payload.order?.entity.id ?? null, 'event not used');
}

/** Stores the event once and applies it in one transaction; returns null for a duplicate. */
export async function recordAndApply(sql: Sql, eventId: string, e: RzpEvent, eventAt: Date, now: Date): Promise<Applied | null> {
  return sql.begin(async (tx: TxSql) => {
    const [ins] = await tx<{ id: number }[]>`
      INSERT INTO billing_events (provider, event_id, event, event_created_at, payload)
      VALUES ('razorpay', ${eventId}, ${e.event}, ${eventAt}, ${tx.json(trimPayload(e) as never)})
      ON CONFLICT (provider, event_id) DO NOTHING RETURNING id`;
    if (!ins) return null;
    const applied = await applyEvent(tx, e, eventAt, now);
    await tx`
      UPDATE billing_events SET outcome = ${applied.outcome}, workspace_id = ${applied.workspaceId}, subject_id = ${applied.subjectId}, detail = ${applied.detail}
      WHERE id = ${ins.id}`;
    return applied;
  });
}

/** Makes the cancel calls a transaction recorded; a failure stays for the tick to retry (§5.5, §5.8). `timeoutMs` is
 *  shorter in the webhook, so a slow Razorpay never makes the answer late enough to count as a failed delivery. */
export async function runCancels(ctx: Pick<AppContext, 'sql' | 'log'>, cancels: PendingCancel[], timeoutMs?: number): Promise<void> {
  for (const c of cancels) {
    try {
      const out = await cancelSubscription(c.subscriptionId, c.atCycleEnd, timeoutMs);
      await ctx.sql`
        UPDATE billing_subscriptions SET cancel_requested_at = now(), updated_at = now(),
          status = CASE WHEN role = 'ended' AND ${out.status} = 'cancelled' THEN 'cancelled' ELSE status END
        WHERE id = ${c.rowId}`;
      ctx.log.info({ subscription: c.subscriptionId, atCycleEnd: c.atCycleEnd }, 'razorpay subscription cancel accepted');
    } catch (err) {
      ctx.log.warn({ subscription: c.subscriptionId, atCycleEnd: c.atCycleEnd, err: (err as Error).message }, 'razorpay subscription cancel failed; the billing tick retries it');
      // To the back of the tick's retry queue, so rows Razorpay keeps refusing never crowd out new cancellations.
      await ctx.sql`UPDATE billing_subscriptions SET updated_at = now() WHERE id = ${c.rowId}`.catch(() => undefined);
    }
  }
}

function errorBody(status: number, code: string, message: string): { status: number; body: object } {
  return { status, body: { error: { code, message } } };
}

function webhookSecrets(): string[] {
  return config.billing.razorpayWebhookSecret.split(',').map((s) => s.trim()).filter(Boolean);
}

/** POST /v1/billing/razorpay/webhook with the raw body. Errors thrown here roll back and answer 500, so Razorpay retries. */
export async function handleRazorpayWebhook(ctx: AppContext, raw: Buffer, headers: IncomingHttpHeaders, now = new Date()): Promise<{ status: number; body: object }> {
  if (billingMode() !== 'razorpay') return errorBody(404, 'billing_off', 'Plans and billing are not switched on for this server.');
  const secrets = webhookSecrets();
  if (!secrets.length) return errorBody(503, 'not_ready', 'Online payment is not set up yet.');
  const header = headers['x-razorpay-signature'];
  if (!verifyRazorpaySignature(raw, typeof header === 'string' ? header : undefined, secrets)) {
    return errorBody(400, 'bad_signature', 'This request could not be verified.');
  }
  const e = parseEvent(raw);
  if (!e) return errorBody(400, 'invalid', 'This event could not be read.');
  // Keyed by the signed bytes, not x-razorpay-event-id: the signature does not cover that header, so a captured body
  // resent with a new id is still a duplicate. Razorpay's own retries resend the same bytes.
  const eventId = `sha256:${createHash('sha256').update(raw).digest('hex')}`;
  const eventAt = e.created_at ? new Date(e.created_at * 1000) : now;
  const applied = await recordAndApply(ctx.sql, eventId, e, eventAt, now);
  if (!applied) return { status: 200, body: { ok: true, duplicate: true } };
  if (applied.workspaceId) invalidateGate(applied.workspaceId);
  ctx.log.info({ event: e.event, outcome: applied.outcome }, 'razorpay webhook');
  if (applied.outcome === 'ignored_mismatch') ctx.log.warn({ event: e.event, detail: applied.detail }, 'razorpay order did not match a pack');
  if (applied.outcome === 'unexpected_charge') ctx.log.warn({ subscription: applied.subjectId, workspace: applied.workspaceId }, 'razorpay charged a subscription that should have stopped; the billing tick emails the admin');
  if (applied.outcome === 'unknown_subscription' && applied.detail === 'ours' && (e.event === 'subscription.charged' || e.event === 'subscription.activated')) {
    ctx.log.error({ event: e.event, subscription: applied.subjectId }, 'razorpay charged a subscription of ours that is no longer stored; refund it from the Razorpay Dashboard');
  }
  await runCancels(ctx, applied.cancels, 3_000);
  return { status: 200, body: { ok: true, outcome: applied.outcome } };
}
