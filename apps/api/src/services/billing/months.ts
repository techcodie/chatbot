/** Usage months: one row per workspace per month of counting, rolled over lazily by the first request after the end. */
import { TRIAL_LIMITS, planById, type PlanId } from '@sutra/shared';
import type { AnySql, Sql, TxSql } from '@sutra/db';
import { carryInto, effectiveStatus, graceFor } from './limits';
import { usageMonthAt } from './periods';
import type { BillingRow } from './state';

export interface UsageMonth {
  id: number;
  workspaceId: string;
  kind: 'trial' | 'plan';
  plan: PlanId | null;
  startsAt: Date;
  endsAt: Date;
  allowance: number;
  carried: number;
  grace: number;
  answers: number;
  refunds: number;
  packsDebited: number;
  ocrPages: number;
  closedAt: Date | null;
  closedEarly: boolean;
}

interface MonthRaw {
  id: number;
  workspace_id: string;
  kind: 'trial' | 'plan';
  plan: PlanId | null;
  starts_at: Date;
  ends_at: Date;
  allowance: number;
  carried: number;
  grace: number;
  answers: number;
  refunds: number;
  packs_debited: number;
  ocr_pages: number;
  closed_at: Date | null;
  closed_early: boolean;
}

export function toMonth(r: MonthRaw): UsageMonth {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    kind: r.kind,
    plan: r.plan,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    allowance: r.allowance,
    carried: r.carried,
    grace: r.grace,
    answers: r.answers,
    refunds: r.refunds,
    packsDebited: r.packs_debited,
    ocrPages: r.ocr_pages,
    closedAt: r.closed_at,
    closedEarly: r.closed_early,
  };
}

interface Target {
  kind: 'trial' | 'plan';
  plan: PlanId | null;
  startsAt: Date;
  endsAt: Date;
  allowance: number;
  grace: number;
}

function targetMonth(row: BillingRow, now: Date): Target | null {
  if (!row.plan) {
    return { kind: 'trial', plan: null, startsAt: row.trialStartedAt, endsAt: row.trialEndsAt, allowance: TRIAL_LIMITS.answersTotal, grace: 0 };
  }
  if (!row.periodStart) return null;
  // While past due, months keep running from the same anchor beyond period_end.
  const cap = row.periodEnd && now.getTime() < row.periodEnd.getTime() ? row.periodEnd : null;
  const m = usageMonthAt(row.periodStart, now, cap);
  const allowance = planById(row.plan).limits.answersPerMonth;
  return { kind: 'plan', plan: row.plan, startsAt: m.startsAt, endsAt: m.endsAt, allowance, grace: graceFor('plan', allowance) };
}

/** The open usage month containing `now`, opening, closing or reopening rows as needed (§1.4). Null when paused or exempt. */
export async function currentMonth(sql: Sql, row: BillingRow, now: Date, mode: 'manual' | 'razorpay'): Promise<UsageMonth | null> {
  if (row.isSample) return null;
  if (effectiveStatus(row, now, mode).status === 'paused') {
    await closeOpenMonth(sql, row.id, now);
    return null;
  }
  const target = targetMonth(row, now);
  if (!target) return null;
  return sql.begin(async (tx: TxSql) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${'usage:' + row.id}))`;
    const [open] = await tx<MonthRaw[]>`SELECT * FROM usage_months WHERE workspace_id = ${row.id} AND closed_at IS NULL FOR UPDATE`;
    if (open && open.starts_at.getTime() === target.startsAt.getTime() && open.kind === target.kind && open.plan === target.plan) {
      if (open.ends_at.getTime() === target.endsAt.getTime()) return toMonth(open);
      // A trial extended, a period end moved, or a renewal lifted the cap.
      const [moved] = await tx<MonthRaw[]>`UPDATE usage_months SET ends_at = ${target.endsAt} WHERE id = ${open.id} RETURNING *`;
      return toMonth(moved ?? open);
    }
    if (open) await closeOpen(tx, row.id, now);
    const [prev] = await tx<MonthRaw[]>`
      SELECT * FROM usage_months WHERE workspace_id = ${row.id} AND closed_at IS NOT NULL AND starts_at < ${target.startsAt}
      ORDER BY starts_at DESC LIMIT 1`;
    const carried = carryInto(prev ? toMonth(prev) : null, target);
    // The conflict branch reopens a month that a pause closed, keeping its count and its carry-over. When the same
    // start comes back with another plan, it keeps its answers but takes the new plan's numbers.
    const [m] = await tx<MonthRaw[]>`
      INSERT INTO usage_months (workspace_id, kind, plan, starts_at, ends_at, allowance, carried, grace)
      VALUES (${row.id}, ${target.kind}, ${target.plan}, ${target.startsAt}, ${target.endsAt}, ${target.allowance}, ${carried}, ${target.grace})
      ON CONFLICT (workspace_id, starts_at) DO UPDATE SET
        closed_at = NULL, closed_early = false, ends_at = EXCLUDED.ends_at, kind = EXCLUDED.kind, plan = EXCLUDED.plan,
        allowance = EXCLUDED.allowance, grace = EXCLUDED.grace,
        carried = CASE WHEN usage_months.kind = EXCLUDED.kind AND usage_months.plan IS NOT DISTINCT FROM EXCLUDED.plan
                       THEN usage_months.carried ELSE EXCLUDED.carried END
      RETURNING *`;
    if (!m) throw new Error('usage month not opened');
    return toMonth(m);
  });
}

async function closeOpen(sql: AnySql, workspaceId: string, at: Date): Promise<void> {
  // A month closed at or after its end (rollover) is not closed early, and so may carry over.
  await sql`
    UPDATE usage_months SET closed_at = ${at}, ends_at = least(ends_at, greatest(${at}::timestamptz, starts_at)),
      closed_early = (${at}::timestamptz < ends_at)
    WHERE workspace_id = ${workspaceId} AND closed_at IS NULL`;
}

/** Closes the open month at `at` (pause, plan change); closed_early = at < ends_at. */
export async function closeOpenMonth(sql: AnySql, workspaceId: string, at: Date): Promise<void> {
  await closeOpen(sql, workspaceId, at);
}

/** The open month as stored, without rolling anything over (CLI corrections). */
export async function openMonth(sql: AnySql, workspaceId: string): Promise<UsageMonth | null> {
  const [m] = await sql<MonthRaw[]>`SELECT * FROM usage_months WHERE workspace_id = ${workspaceId} AND closed_at IS NULL`;
  return m ? toMonth(m) : null;
}
