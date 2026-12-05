/**
 * Razorpay housekeeping (spec §5.2, §5.8): provider plans, reading subscriptions back from the API, retrying the
 * cancellations Razorpay has not accepted, and telling the admin about charges that should not have happened.
 */
import { BILLING_PERIODS, PLAN_IDS, autoDebitAllowed, formatRupees, planById, pricePaise, type BillingPeriod, type PlanId } from '@sutra/shared';
import type { Sql } from '@sutra/db';
import { config } from '../../config';
import type { AppContext } from '../../context';
import { resolveWorkspace } from './admin';
import { invalidateGate } from './gate';
import { adminEmail, billingMode, razorpayAccountMode } from './mode';
import { sendNoticeOnce } from './notices';
import { formatDateIST } from './periods';
import { RazorpayError, createPlan, fetchSubscription, listPlans, type RzpPlan } from './razorpay';
import { recordAndApply, runCancels, type PendingCancel } from './webhook';

const TERMINAL = ['cancelled', 'completed', 'expired'];
const SKEW_SECONDS = 2;

/** Razorpay's plan shape for each of our periods; `quarterly` is avoided (§1.13). */
export function providerInterval(period: BillingPeriod): { period: 'monthly' | 'yearly'; interval: number } {
  if (period === 'annual') return { period: 'yearly', interval: 1 };
  return { period: 'monthly', interval: period === 'quarterly' ? 3 : 1 };
}

function everyLabel(period: BillingPeriod): string {
  return period === 'monthly' ? 'billed every month' : period === 'quarterly' ? 'billed every 3 months' : 'billed every year';
}

/** The plans and periods sold as subscriptions (7 of 12); the rest are paid by request (§1.13). */
export function onlinePlans(): { plan: PlanId; period: BillingPeriod }[] {
  return PLAN_IDS.flatMap((plan) => BILLING_PERIODS.filter((period) => autoDebitAllowed(plan, period)).map((period) => ({ plan, period })));
}

/** The stored provider plan id for the current key mode and today's price, or null. */
export async function providerPlanId(sql: Sql, plan: PlanId, period: BillingPeriod): Promise<string | null> {
  const mode = razorpayAccountMode();
  if (!mode) return null;
  const [r] = await sql<{ provider_plan_id: string }[]>`
    SELECT provider_plan_id FROM provider_plans
    WHERE provider = 'razorpay' AND account_mode = ${mode} AND plan = ${plan} AND period = ${period} AND amount_paise = ${pricePaise(plan, period)}`;
  return r?.provider_plan_id ?? null;
}

/** True when every plan sold online has a provider plan for the key mode in use (WorkspaceBilling.canPayOnline). */
export async function providerPlansReady(sql: Sql): Promise<boolean> {
  const mode = razorpayAccountMode();
  if (!mode) return false;
  const rows = await sql<{ plan: string; period: string; amount_paise: number }[]>`
    SELECT plan, period, amount_paise FROM provider_plans WHERE provider = 'razorpay' AND account_mode = ${mode}`;
  const have = new Set(rows.map((r) => `${r.plan}:${r.period}:${r.amount_paise}`));
  return onlinePlans().every((p) => have.has(`${p.plan}:${p.period}:${pricePaise(p.plan, p.period)}`));
}

function keysOrThrow(): 'test' | 'live' {
  if (billingMode() !== 'razorpay') throw new Error('Billing is not in razorpay mode (BILLING_MODE=razorpay).');
  const mode = razorpayAccountMode();
  if (!mode || !config.billing.razorpayKeySecret) throw new Error('RAZORPAY_KEY_ID (rzp_test_… or rzp_live_…) and RAZORPAY_KEY_SECRET must be set.');
  return mode;
}

async function allProviderPlans(): Promise<RzpPlan[]> {
  const out: RzpPlan[] = [];
  for (let skip = 0; ; skip += 100) {
    const page = await listPlans(skip);
    out.push(...page.items);
    if (page.items.length < 100) return out;
  }
}

/** `razorpay plans`: adopts or creates the provider plan of each plan sold online, for the current key mode. */
export async function ensureProviderPlans(ctx: AppContext): Promise<string[]> {
  const mode = keysOrThrow();
  let remote: RzpPlan[] | null = null;
  const rows: string[][] = [['Plan', 'Period', 'Amount', 'Razorpay plan id', '']];
  for (const { plan, period } of onlinePlans()) {
    const paise = pricePaise(plan, period);
    let id = await providerPlanId(ctx.sql, plan, period);
    let how = 'stored';
    if (!id) {
      // Adopt a plan made before a database reset rather than create a duplicate (§5.2).
      remote ??= await allProviderPlans();
      const found = remote.find((p) => p.notes.sutra_plan === plan && p.notes.sutra_period === period && p.notes.sutra_amount === String(paise));
      if (found) {
        id = found.id;
        how = 'adopted';
      } else {
        const name = planById(plan).name;
        const created = await createPlan({
          ...providerInterval(period),
          amountPaise: paise,
          name: `Sutra ${name} (${period})`,
          description: `${name} plan, ${everyLabel(period)}`,
          notes: { sutra_plan: plan, sutra_period: period, sutra_amount: String(paise) },
        });
        id = created.id;
        how = 'created';
      }
      await ctx.sql`
        INSERT INTO provider_plans (provider, account_mode, plan, period, amount_paise, provider_plan_id)
        VALUES ('razorpay', ${mode}, ${plan}, ${period}, ${paise}, ${id}) ON CONFLICT DO NOTHING`;
    }
    rows.push([planById(plan).name, period, formatRupees(paise / 100), id, how]);
  }
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  const lines = [`Razorpay plans (${mode} keys):`, ...rows.map((r) => r.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  ').trimEnd())];
  const byRequest = PLAN_IDS.flatMap((plan) => BILLING_PERIODS.filter((period) => !autoDebitAllowed(plan, period)).map((period) => `${planById(plan).name} ${period}`));
  lines.push(`Paid by request (over the auto-debit limit, no Razorpay plan): ${byRequest.join(', ')}.`);
  return lines;
}

interface SyncRow {
  id: number;
  workspace_id: string;
  provider_subscription_id: string;
}

/** Reads subscriptions from Razorpay's API (trusted, server-side) and applies them like events. */
export async function syncSubscriptions(ctx: AppContext, opts: { workspaceId?: string; limit: number; now?: Date }): Promise<number> {
  const accountMode = razorpayAccountMode();
  if (!accountMode) return 0;
  const clock = opts.now ?? new Date();
  const rows = opts.workspaceId
    ? await ctx.sql<SyncRow[]>`
        SELECT id, workspace_id, provider_subscription_id FROM billing_subscriptions
        WHERE workspace_id = ${opts.workspaceId} AND role <> 'ended' AND account_mode = ${accountMode} ORDER BY id LIMIT ${opts.limit}`
    : await ctx.sql<SyncRow[]>`
        SELECT id, workspace_id, provider_subscription_id FROM billing_subscriptions
        WHERE account_mode = ${accountMode} AND (
             (role IN ('next', 'current') AND status IN ('created', 'authenticated') AND updated_at < ${clock}::timestamptz - interval '10 minutes')
          OR (role = 'current' AND status = 'active' AND current_end < ${clock}::timestamptz - interval '1 hour')
          OR (role = 'current' AND status IN ('pending', 'halted')))
        ORDER BY updated_at LIMIT ${opts.limit}`;
  let applied = 0;
  for (const r of rows) {
    // The time is noted before the fetch: a webhook created while the fetch runs is newer, so it wins (§5.8). Whole
    // seconds, less a small margin for clock skew, because a webhook's created_at is whole seconds on Razorpay's clock.
    const noted = new Date((Math.floor((opts.now ?? new Date()).getTime() / 1000) - SKEW_SECONDS) * 1000);
    try {
      const sub = await fetchSubscription(r.provider_subscription_id);
      const eventId = `sync:${sub.id}:${sub.status}:${sub.current_end ?? ''}`;
      const event = { event: 'sync', created_at: Math.floor(noted.getTime() / 1000), payload: { subscription: { entity: sub } } };
      const out = await recordAndApply(ctx.sql, eventId, event, noted, opts.now ?? new Date());
      if (!out) continue;
      applied++;
      if (out.workspaceId) invalidateGate(out.workspaceId);
      await runCancels(ctx, out.cancels);
    } catch (err) {
      ctx.log.warn({ subscription: r.provider_subscription_id, err: (err as Error).message }, 'razorpay sync failed for one subscription');
    }
  }
  return applied;
}

/** Each tick, before syncSubscriptions: the cancellations Razorpay has not accepted yet (§5.5, §5.8). */
export async function retryCancellations(ctx: AppContext, now: Date): Promise<number> {
  // Rows made with the other key mode (test rows after going live) cannot be cancelled with these keys (§5.2).
  const accountMode = razorpayAccountMode();
  if (!accountMode) return 0;
  // A next subscription never authorised within two days is retired; the query below then cancels it.
  await ctx.sql`
    UPDATE billing_subscriptions SET role = 'ended', updated_at = ${now}
    WHERE role = 'next' AND status = 'created' AND account_mode = ${accountMode} AND created_at < ${now}::timestamptz - interval '2 days'`;
  // Never-tried cancellations first, then the longest-waiting retries, so old failures cannot crowd out new ones.
  const rows = await ctx.sql<{ id: number; provider_subscription_id: string; role: string }[]>`
    SELECT id, provider_subscription_id, role FROM billing_subscriptions
    WHERE account_mode = ${accountMode}
      AND ((role = 'current' AND cancel_at_cycle_end AND cancel_requested_at IS NULL)
        OR (role = 'ended' AND status NOT IN ('cancelled', 'completed', 'expired')
            AND (cancel_requested_at IS NULL OR cancel_requested_at < ${now}::timestamptz - interval '1 hour')))
    ORDER BY cancel_requested_at NULLS FIRST, updated_at, id LIMIT 50`;
  const cancels: PendingCancel[] = rows.map((r) => ({ rowId: r.id, subscriptionId: r.provider_subscription_id, atCycleEnd: r.role === 'current' }));
  await runCancels(ctx, cancels);
  await settleRefusedCancels(ctx, rows.filter((r) => r.role === 'ended'));
  return cancels.length;
}

/** Razorpay refuses to cancel a subscription that already stopped; store its real status so it is not asked again. */
async function settleRefusedCancels(ctx: AppContext, rows: { id: number; provider_subscription_id: string }[]): Promise<void> {
  for (const r of rows) {
    const [still] = await ctx.sql<{ n: number }[]>`SELECT 1 AS n FROM billing_subscriptions WHERE id = ${r.id} AND cancel_requested_at IS NULL`;
    if (!still) continue;
    try {
      const sub = await fetchSubscription(r.provider_subscription_id);
      if (TERMINAL.includes(sub.status)) await ctx.sql`UPDATE billing_subscriptions SET status = ${sub.status}, updated_at = now() WHERE id = ${r.id}`;
    } catch (err) {
      if (!(err instanceof RazorpayError)) throw err;
    }
  }
}

export function unexpectedChargeEmail(e: { workspace: string; workspaceId: string; subscriptionId: string; amount: string; date: string }): { subject: string; text: string } {
  return {
    subject: `Unexpected charge: ${e.workspace}`,
    text: [
      'Razorpay took a payment on a subscription that should have stopped.',
      '',
      `Workspace: ${e.workspace} (${e.workspaceId})`,
      `Subscription: ${e.subscriptionId}`,
      `Amount: ${e.amount}`,
      `Charged on: ${e.date}`,
      '',
      `Refund it from the Razorpay Dashboard, then check the subscription with: sutra-razorpay sync ${e.workspaceId}`,
      '',
    ].join('\n'),
  };
}

/** Emails the admin once for each unexpected charge (§5.8), through sendNoticeOnce. Keyed by the subscription and its
 *  paid count, not the event id: a webhook and a sync that both see one charge send one email. */
export async function sendUnexpectedCharges(ctx: AppContext, _now: Date): Promise<number> {
  const rows = await ctx.sql<{ event_id: string; workspace_id: string; name: string; subject_id: string | null; event_created_at: Date; amount: number | null; sub_amount: number | null }[]>`
    SELECT DISTINCT ON (k.key) k.key AS event_id, e.workspace_id, w.name, e.subject_id, e.event_created_at,
           (e.payload #>> '{payment,amount}')::int AS amount,
           (SELECT s.amount_paise FROM billing_subscriptions s WHERE s.provider_subscription_id = e.subject_id) AS sub_amount
    FROM billing_events e JOIN workspaces w ON w.id = e.workspace_id
    CROSS JOIN LATERAL (SELECT CASE WHEN e.subject_id IS NOT NULL AND e.payload #>> '{subscription,paid_count}' IS NOT NULL
                                    THEN 'charge:' || e.subject_id || ':' || (e.payload #>> '{subscription,paid_count}')
                                    ELSE e.event_id END AS key) k
    WHERE e.outcome = 'unexpected_charge'
      AND NOT EXISTS (SELECT 1 FROM billing_notices n WHERE n.workspace_id = e.workspace_id AND n.kind = 'unexpected_charge' AND n.period_key = k.key)
    ORDER BY k.key, e.id LIMIT 50`;
  let sent = 0;
  for (const r of rows) {
    const paise = r.amount ?? r.sub_amount;
    const mail = unexpectedChargeEmail({
      workspace: r.name,
      workspaceId: r.workspace_id,
      subscriptionId: r.subject_id ?? 'unknown',
      amount: paise === null ? 'unknown' : formatRupees(paise / 100),
      date: formatDateIST(r.event_created_at),
    });
    if (await sendNoticeOnce(ctx, r.workspace_id, 'unexpected_charge', r.event_id, { to: adminEmail(), ...mail })) sent++;
  }
  return sent;
}

/** cli/razorpay.ts: `plans` and `sync [<workspace>]`, testable without spawning a process. */
export async function runRazorpayCommand(ctx: AppContext, argv: string[]): Promise<{ code: number; lines: string[] }> {
  const [cmd, ref] = argv;
  try {
    if (cmd === 'plans') return { code: 0, lines: await ensureProviderPlans(ctx) };
    if (cmd === 'sync') {
      keysOrThrow();
      const workspaceId = ref ? (await resolveWorkspace(ctx.sql, ref)).id : undefined;
      const n = await syncSubscriptions(ctx, { ...(workspaceId ? { workspaceId } : {}), limit: 50 });
      return { code: 0, lines: [`Applied ${n} subscription state${n === 1 ? '' : 's'} from Razorpay.`, 'The change reaches the API within 30 seconds.'] };
    }
    return { code: 1, lines: ['Usage: razorpay plans | razorpay sync [<workspace>]'] };
  } catch (err) {
    if (err instanceof RazorpayError) return { code: 1, lines: [`Razorpay answered ${err.status} ${err.code}: ${err.description}`] };
    return { code: 1, lines: [(err as Error).message] };
  }
}
