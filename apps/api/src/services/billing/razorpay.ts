/** Razorpay's REST API with fetch and basic auth (spec §5.1). No SDK: the few calls we make are plain JSON. */
import { config } from '../../config';
import { createLogger } from '../../log';

export interface RzpPlan {
  id: string;
  period: string;
  interval: number;
  item: { amount: number; currency: string; name: string };
  notes: Record<string, string>;
}
export interface RzpSubscription {
  id: string;
  plan_id: string;
  status: string;
  current_start: number | null;
  current_end: number | null;
  charge_at: number | null;
  start_at: number | null;
  paid_count: number;
  notes: Record<string, string>;
}
export interface RzpOrder {
  id: string;
  amount: number;
  amount_paid: number;
  currency: string;
  status: string;
  notes: Record<string, string>;
}
export interface RzpPayment {
  id: string;
  status: string;
  amount: number;
  currency: string;
  order_id: string | null;
  invoice_id: string | null;
  subscription_id?: string | null;
  notes: Record<string, string>;
  error_code: string | null;
  error_reason: string | null;
}

/** A non-2xx answer or a failed call. Routes turn it into 502 provider_error; only code and description are logged. */
export class RazorpayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly description: string,
  ) {
    super(`Razorpay ${status} ${code}: ${description}`);
  }
}

const log = createLogger('sutra-razorpay');

// ------------------------------------------------------------------------------ narrowing from unknown

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}
function strOrNull(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}
function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}
function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
/** Razorpay sends notes as an object, or as [] when there are none. */
export function notesOf(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObj(v)) return out;
  for (const [k, val] of Object.entries(v)) if (typeof val === 'string' || typeof val === 'number') out[k] = String(val);
  return out;
}

export function toPlan(v: unknown): RzpPlan | null {
  if (!isObj(v) || !str(v.id)) return null;
  const item = isObj(v.item) ? v.item : {};
  return {
    id: str(v.id),
    period: str(v.period),
    interval: num(v.interval),
    item: { amount: num(item.amount), currency: str(item.currency), name: str(item.name) },
    notes: notesOf(v.notes),
  };
}

export function toSubscription(v: unknown): RzpSubscription | null {
  if (!isObj(v) || !str(v.id)) return null;
  return {
    id: str(v.id),
    plan_id: str(v.plan_id),
    status: str(v.status),
    current_start: numOrNull(v.current_start),
    current_end: numOrNull(v.current_end),
    charge_at: numOrNull(v.charge_at),
    start_at: numOrNull(v.start_at),
    paid_count: num(v.paid_count),
    notes: notesOf(v.notes),
  };
}

export function toOrder(v: unknown): RzpOrder | null {
  if (!isObj(v) || !str(v.id)) return null;
  return {
    id: str(v.id),
    amount: num(v.amount),
    amount_paid: num(v.amount_paid),
    currency: str(v.currency),
    status: str(v.status),
    notes: notesOf(v.notes),
  };
}

export function toPayment(v: unknown): RzpPayment | null {
  if (!isObj(v) || !str(v.id)) return null;
  return {
    id: str(v.id),
    status: str(v.status),
    amount: num(v.amount),
    currency: str(v.currency),
    order_id: strOrNull(v.order_id),
    invoice_id: strOrNull(v.invoice_id),
    subscription_id: strOrNull(v.subscription_id),
    notes: notesOf(v.notes),
    error_code: strOrNull(v.error_code),
    error_reason: strOrNull(v.error_reason),
  };
}

function need<T>(v: T | null, what: string): T {
  if (!v) throw new RazorpayError(502, 'BAD_RESPONSE', `unexpected ${what} response`);
  return v;
}

// ------------------------------------------------------------------------------ calls

/** One call. Keys come from config at call time (tests change them); the log gets method, path, status and ms only. */
export async function rzp<T>(method: 'GET' | 'POST', path: string, body?: object, timeoutMs = 10_000): Promise<T> {
  const { razorpayKeyId, razorpayKeySecret, razorpayApiBase } = config.billing;
  // Without keys nothing is sent: the tick and the webhook then leave their retries for later.
  if (!razorpayKeyId || !razorpayKeySecret) throw new RazorpayError(503, 'NOT_READY', 'RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET is missing');
  const auth = Buffer.from(`${razorpayKeyId}:${razorpayKeySecret}`).toString('base64');
  const started = Date.now();
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${razorpayApiBase}${path}`, {
      method,
      headers: { authorization: `Basic ${auth}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    // The timeout also covers reading the body, so a stall or reset there is a network error like any other.
    text = await res.text();
  } catch (err) {
    log.warn({ method, path, ms: Date.now() - started, err: (err as Error).name }, 'razorpay call failed');
    throw new RazorpayError(0, 'NETWORK', (err as Error).name === 'TimeoutError' ? 'timed out' : 'no answer');
  }
  log.info({ method, path, status: res.status, ms: Date.now() - started }, 'razorpay call');
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const e = isObj(json) && isObj(json.error) ? json.error : {};
    const err = new RazorpayError(res.status, str(e.code) || 'ERROR', str(e.description) || 'no description');
    log.warn({ code: err.code, description: err.description }, 'razorpay error');
    throw err;
  }
  return json as T;
}

export async function createPlan(p: {
  period: 'monthly' | 'yearly';
  interval: number;
  amountPaise: number;
  name: string;
  description: string;
  notes: Record<string, string>;
}): Promise<RzpPlan> {
  const out = await rzp<unknown>('POST', '/plans', {
    period: p.period,
    interval: p.interval,
    item: { name: p.name, amount: p.amountPaise, currency: 'INR', description: p.description },
    notes: p.notes,
  });
  return need(toPlan(out), 'plan');
}

export async function listPlans(skip: number): Promise<{ items: RzpPlan[]; count: number }> {
  const out = await rzp<unknown>('GET', `/plans?count=100&skip=${skip}`);
  const items = isObj(out) && Array.isArray(out.items) ? out.items.map(toPlan).filter((p): p is RzpPlan => !!p) : [];
  return { items, count: isObj(out) ? num(out.count) : items.length };
}

export async function createSubscription(p: {
  planId: string;
  totalCount: number;
  startAt: number | null;
  expireBy: number;
  notes: Record<string, string>;
}): Promise<RzpSubscription> {
  const out = await rzp<unknown>('POST', '/subscriptions', {
    plan_id: p.planId,
    total_count: p.totalCount,
    quantity: 1,
    customer_notify: true,
    expire_by: p.expireBy,
    ...(p.startAt !== null ? { start_at: p.startAt } : {}),
    notes: p.notes,
  });
  return need(toSubscription(out), 'subscription');
}

export async function fetchSubscription(id: string): Promise<RzpSubscription> {
  return need(toSubscription(await rzp<unknown>('GET', `/subscriptions/${encodeURIComponent(id)}`)), 'subscription');
}

export async function cancelSubscription(id: string, atCycleEnd: boolean, timeoutMs?: number): Promise<RzpSubscription> {
  const out = await rzp<unknown>('POST', `/subscriptions/${encodeURIComponent(id)}/cancel`, { cancel_at_cycle_end: atCycleEnd }, timeoutMs);
  return need(toSubscription(out), 'subscription');
}

export async function createOrder(p: { amountPaise: number; receipt: string; notes: Record<string, string> }): Promise<RzpOrder> {
  const out = await rzp<unknown>('POST', '/orders', { amount: p.amountPaise, currency: 'INR', receipt: p.receipt, notes: p.notes });
  return need(toOrder(out), 'order');
}
