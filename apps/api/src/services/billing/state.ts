/** Database reads for billing: the workspace's billing row and the meters other than answers. */
import type { BillingPeriod, BillingStatus, PauseReason, PlanId } from '@sutra/shared';
import type { AnySql } from '@sutra/db';
import { razorpayAccountMode } from './mode';

export interface BillingRow {
  id: string;
  name: string;
  isSample: boolean;
  createdAt: Date;
  plan: PlanId | null;
  status: BillingStatus;
  period: BillingPeriod | null;
  trialStartedAt: Date;
  trialEndsAt: Date;
  periodStart: Date | null;
  periodEnd: Date | null;
  pastDueSince: Date | null;
  pauseAfter: Date | null;
  pausedAt: Date | null;
  pauseReason: PauseReason | null;
  deleteAfter: Date | null;
  /** A live provider subscription pays, or will pay from period_end, for this workspace. */
  hasSubscription: boolean;
  /** created_at < billing_settings.switched_on_at: the workspace existed before billing was switched on (§1.3). */
  createdBeforeSwitchOn: boolean;
}

interface RawRow {
  id: string;
  name: string;
  is_sample: boolean;
  created_at: Date;
  plan: PlanId | null;
  billing_status: BillingStatus;
  billing_period: BillingPeriod | null;
  trial_started_at: Date;
  trial_ends_at: Date;
  period_start: Date | null;
  period_end: Date | null;
  past_due_since: Date | null;
  pause_after: Date | null;
  paused_at: Date | null;
  pause_reason: PauseReason | null;
  delete_after: Date | null;
  has_subscription: boolean;
  created_before_switch_on: boolean;
}

function toRow(r: RawRow): BillingRow {
  return {
    id: r.id,
    name: r.name,
    isSample: r.is_sample,
    createdAt: r.created_at,
    plan: r.plan,
    status: r.billing_status,
    period: r.billing_period,
    trialStartedAt: r.trial_started_at,
    trialEndsAt: r.trial_ends_at,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    pastDueSince: r.past_due_since,
    pauseAfter: r.pause_after,
    pausedAt: r.paused_at,
    pauseReason: r.pause_reason,
    deleteAfter: r.delete_after,
    hasSubscription: r.has_subscription,
    createdBeforeSwitchOn: r.created_before_switch_on,
  };
}

/** The columns loadBillingRow and the tick read; `w` is the workspaces alias. Only subscriptions of the key mode in use
 *  count: test rows are never used again after going live (§5.2). */
export async function loadBillingRows(sql: AnySql, where: { id?: string; notSample?: boolean }): Promise<BillingRow[]> {
  const rows = await sql<RawRow[]>`
    SELECT w.id, w.name, w.is_sample, w.created_at, w.plan, w.billing_status, w.billing_period,
           w.trial_started_at, w.trial_ends_at, w.period_start, w.period_end, w.past_due_since, w.pause_after,
           w.paused_at, w.pause_reason, w.delete_after,
           EXISTS (SELECT 1 FROM billing_subscriptions s WHERE s.workspace_id = w.id
                   AND (${razorpayAccountMode()}::text IS NULL OR s.account_mode = ${razorpayAccountMode()})
                   AND ((s.role = 'current' AND s.status NOT IN ('cancelled', 'completed', 'expired'))
                     OR (s.role = 'next' AND s.status IN ('authenticated', 'active')))) AS has_subscription,
           coalesce(w.created_at < (SELECT switched_on_at FROM billing_settings WHERE id = 1), false) AS created_before_switch_on
    FROM workspaces w
    WHERE (${where.id ?? null}::uuid IS NULL OR w.id = ${where.id ?? null}::uuid)
      AND (${where.notSample ?? false} = false OR NOT w.is_sample)
    ORDER BY w.created_at`;
  return rows.map(toRow);
}

export async function loadBillingRow(sql: AnySql, workspaceId: string): Promise<BillingRow | null> {
  const [row] = await loadBillingRows(sql, { id: workspaceId });
  return row ?? null;
}

/** Non-url originals plus thumbnails: text and search data are paid for through the page limit (plans.md §5). */
export async function storageUsedBytes(sql: AnySql, workspaceId: string): Promise<number> {
  const [r] = await sql<{ n: string }[]>`
    SELECT coalesce(sum(stored_bytes + thumb_bytes), 0)::bigint AS n FROM files
    WHERE workspace_id = ${workspaceId} AND kind <> 'url'`;
  return Number(r?.n ?? 0);
}

export async function storagePackBytes(sql: AnySql, workspaceId: string, now: Date): Promise<number> {
  const [r] = await sql<{ n: string }[]>`
    SELECT coalesce(sum(bytes), 0)::bigint AS n FROM storage_packs
    WHERE workspace_id = ${workspaceId} AND starts_at <= ${now} AND ends_at > ${now}`;
  return Number(r?.n ?? 0);
}

/** Text pages of the workspace's files used by at least one live document. Library files never count. */
export async function pagesUsed(sql: AnySql, workspaceId: string, exceptFileId?: string): Promise<number> {
  const [r] = await sql<{ n: number }[]>`
    SELECT coalesce(sum(f.text_pages), 0)::int AS n FROM files f
    WHERE f.workspace_id = ${workspaceId} AND f.id <> ${exceptFileId ?? '00000000-0000-0000-0000-000000000000'}::uuid
      AND EXISTS (SELECT 1 FROM documents d WHERE d.file_id = f.id AND d.deleted_at IS NULL)`;
  return r?.n ?? 0;
}

/** Answers left in unexpired answer packs. */
export async function packsLeft(sql: AnySql, workspaceId: string, now: Date): Promise<number> {
  const [r] = await sql<{ n: number }[]>`
    SELECT coalesce(sum(answers - used), 0)::int AS n FROM answer_packs
    WHERE workspace_id = ${workspaceId} AND expires_at > ${now}`;
  return r?.n ?? 0;
}

export async function assistantsUsed(sql: AnySql, workspaceId: string): Promise<number> {
  const [r] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM bots WHERE workspace_id = ${workspaceId}`;
  return r?.n ?? 0;
}

export async function seatsUsed(sql: AnySql, workspaceId: string): Promise<number> {
  const [r] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM memberships WHERE workspace_id = ${workspaceId}`;
  return r?.n ?? 0;
}

/** The workspace's first owner (the oldest owner membership): where billing emails go. */
export async function ownerContact(sql: AnySql, workspaceId: string): Promise<{ email: string; name: string } | null> {
  const [r] = await sql<{ email: string; name: string }[]>`
    SELECT u.email, u.name FROM memberships m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = ${workspaceId} AND m.role = 'owner'
    ORDER BY m.created_at, u.created_at LIMIT 1`;
  return r ?? null;
}
