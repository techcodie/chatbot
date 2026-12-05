/** The logic behind cli/billing.ts (spec §3.7), testable without spawning a process. */
import {
  PLANS,
  formatRupees,
  isAnswerPackId,
  isBillingPeriod,
  isPlanId,
  isStoragePackId,
  periodMonths,
  planById,
  type AnswerPackId,
  type BillingPeriod,
  type PlanId,
  type StoragePackId,
} from '@sutra/shared';
import type { Sql } from '@sutra/db';
import type { AppContext } from '../../context';
import { prettyBytes } from '../../lib/bytes';
import { invalidateGate } from './gate';
import { answerState, effectiveStatus, limitsFor } from './limits';
import { creditAnswers, settlePacks } from './meter';
import { billingMode } from './mode';
import { closeOpenMonth, currentMonth } from './months';
import { addDays, addMonthsIST, formatDateIST, istAt, istDateKey, periodEndFor } from './periods';
import {
  assistantsUsed,
  loadBillingRow,
  loadBillingRows,
  ownerContact,
  packsLeft,
  pagesUsed,
  seatsUsed,
  storagePackBytes,
  storageUsedBytes,
  type BillingRow,
} from './state';

const REACHES_API = 'The change reaches the API within 30 seconds.';

/** A refusal with a message for the operator. */
export class AdminError extends Error {}

function mode(): 'manual' | 'razorpay' {
  return billingMode() === 'razorpay' ? 'razorpay' : 'manual';
}

const fmt = (n: number): string => n.toLocaleString('en-IN');
const day = (d: Date | null): string => (d ? formatDateIST(d) : '-');

function table(rows: string[][]): string[] {
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length))) ?? [];
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i] ?? 0))).join('  ').trimEnd());
}

/** --name value pairs, bare --flags and positional arguments. */
function parseArgs(argv: string[]): { pos: string[]; opts: Map<string, string | true> } {
  const pos: string[] = [];
  const opts = new Map<string, string | true>();
  const bare = new Set(['--force', '--all', '--api']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) pos.push(a);
    else if (bare.has(a) || i + 1 >= argv.length) opts.set(a, true);
    else opts.set(a, argv[++i]!);
  }
  return { pos, opts };
}

function opt(opts: Map<string, string | true>, name: string): string | undefined {
  const v = opts.get(name);
  return typeof v === 'string' ? v : undefined;
}

/** 'YYYY-MM-DD' (00:00 IST) or 'YYYY-MM-DDTHH:MM' (IST). */
function parseIstDate(v: string, flag: string): Date {
  const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(v);
  if (!m) throw new AdminError(`${flag} must look like 2026-12-05 or 2026-12-05T14:30.`);
  const base = istAt(m[1]!, Number(m[2] ?? 0));
  return new Date(base.getTime() + Number(m[3] ?? 0) * 60_000);
}

/** id, owner email, or exact name. Several matches are listed and refused. */
export async function resolveWorkspace(sql: Sql, ref: string): Promise<{ id: string; name: string }> {
  const rows = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)
    ? await sql<{ id: string; name: string }[]>`SELECT id, name FROM workspaces WHERE id = ${ref}`
    : ref.includes('@')
      ? await sql<{ id: string; name: string }[]>`
          SELECT DISTINCT w.id, w.name FROM workspaces w JOIN memberships m ON m.workspace_id = w.id JOIN users u ON u.id = m.user_id
          WHERE lower(u.email) = lower(${ref})`
      : await sql<{ id: string; name: string }[]>`SELECT id, name FROM workspaces WHERE name = ${ref} ORDER BY created_at`;
  if (!rows.length) throw new AdminError(`No workspace matches "${ref}".`);
  if (rows.length > 1) {
    throw new AdminError([`"${ref}" matches ${rows.length} workspaces. Use the id:`, ...rows.map((r) => `  ${r.id}  ${r.name}`)].join('\n'));
  }
  return rows[0]!;
}

async function rowOf(sql: Sql, workspaceId: string): Promise<BillingRow> {
  const row = await loadBillingRow(sql, workspaceId);
  if (!row) throw new AdminError('That workspace was not found.');
  return row;
}

function refuseSample(row: BillingRow): void {
  if (row.isSample) throw new AdminError('The sample workspace has no plan.');
}

function refuseSubscription(row: BillingRow, force: boolean | undefined): void {
  if (row.hasSubscription && !force) {
    throw new AdminError(
      'This workspace pays by Razorpay subscription. Ask the owner to change plan in Plan and billing, or cancel the subscription in the Razorpay Dashboard first. --force sets the plan anyway; the subscription keeps charging its own plan until it is cancelled.',
    );
  }
}

async function markRequestsDone(sql: Sql, workspaceId: string, kind: 'plan' | 'pack' | 'storage', now: Date): Promise<void> {
  await sql`UPDATE plan_requests SET status = 'done', handled_at = ${now} WHERE workspace_id = ${workspaceId} AND status = 'open' AND kind = ${kind}`;
}

async function refresh(ctx: AppContext, workspaceId: string, now: Date): Promise<void> {
  invalidateGate(workspaceId);
  const row = await loadBillingRow(ctx.sql, workspaceId);
  if (row) await currentMonth(ctx.sql, row, now, mode());
}

export async function describeWorkspace(ctx: AppContext, workspaceId: string, now: Date): Promise<string[]> {
  const { sql } = ctx;
  const row = await rowOf(sql, workspaceId);
  const eff = effectiveStatus(row, now, mode());
  const limits = limitsFor({ ...row, status: eff.status });
  const owner = await ownerContact(sql, workspaceId);
  const lines = [
    `${row.name} (${row.id})`,
    `Owner: ${owner?.email ?? '-'}`,
    `Plan: ${row.plan ? `${planById(row.plan).name}, ${row.period ?? '-'}` : row.isSample ? 'none (the sample workspace is exempt)' : 'free trial'}`,
    `Status: ${eff.status}${eff.reason ? ` (${eff.reason})` : ''}`,
  ];
  if (!row.plan) lines.push(`Trial: ${day(row.trialStartedAt)} to ${day(row.trialEndsAt)}`);
  if (row.periodStart) lines.push(`Period: ${day(row.periodStart)} to ${day(row.periodEnd)}`);
  if (eff.pastDueSince) lines.push(`Past due since ${day(eff.pastDueSince)}; pauses on ${day(eff.pauseAfter)}`);
  if (row.pausedAt) lines.push(`Paused on ${day(row.pausedAt)}; kept until ${day(row.deleteAfter)}`);
  if (row.isSample) return lines;
  const month = eff.status === 'paused' ? null : await currentMonth(sql, row, now, mode());
  if (month) {
    const left = await packsLeft(sql, workspaceId, now);
    const st = answerState({ used: month.answers, allowance: month.allowance, carried: month.carried, packsUsed: month.packsDebited, packsLeft: left, grace: month.grace });
    lines.push(
      `Answers: ${fmt(month.answers)} of ${fmt(st.paid)} (allowance ${fmt(month.allowance)}, carried ${fmt(month.carried)}, packs used ${fmt(month.packsDebited)}, packs left ${fmt(left)}, grace ${fmt(month.grace)}; refunds for "not helpful" ${fmt(month.refunds)})`,
      `Month: ${day(month.startsAt)} to ${day(month.endsAt)}`,
      `OCR pages: ${fmt(month.ocrPages)} of ${fmt(limits.ocrPages)}`,
    );
  } else {
    lines.push('Answers: no usage month runs while paused');
  }
  const packBytes = await storagePackBytes(sql, workspaceId, now);
  lines.push(
    `Text pages: ${fmt(await pagesUsed(sql, workspaceId))} of ${fmt(limits.indexedPages)}`,
    `File storage: ${prettyBytes(await storageUsedBytes(sql, workspaceId))} of ${prettyBytes(limits.storageBytes + packBytes)}${packBytes ? ` (packs ${prettyBytes(packBytes)})` : ''}`,
    `Assistants: ${await assistantsUsed(sql, workspaceId)} of ${limits.assistants}`,
    `Seats: ${await seatsUsed(sql, workspaceId)} of ${limits.seats}`,
  );
  const answerPacks = await sql<{ id: number; pack: string; answers: number; used: number; expires_at: Date }[]>`
    SELECT id, pack, answers, used, expires_at FROM answer_packs WHERE workspace_id = ${workspaceId} AND expires_at > ${now} ORDER BY purchased_at`;
  for (const p of answerPacks) lines.push(`Answer pack ${p.id}: ${p.pack}, ${fmt(p.used)} of ${fmt(p.answers)} used, expires ${day(p.expires_at)}`);
  const storage = await sql<{ id: number; pack: string; ends_at: Date }[]>`
    SELECT id, pack, ends_at FROM storage_packs WHERE workspace_id = ${workspaceId} AND starts_at <= ${now} AND ends_at > ${now} ORDER BY ends_at`;
  for (const p of storage) lines.push(`Storage pack ${p.id}: ${p.pack}, until ${day(p.ends_at)}`);
  const reqs = await sql<{ kind: string; plan: string | null; period: string | null; pack: string | null; created_at: Date }[]>`
    SELECT kind, plan, period, pack, created_at FROM plan_requests WHERE workspace_id = ${workspaceId} AND status = 'open' ORDER BY created_at`;
  for (const r of reqs) lines.push(`Open request: ${r.kind} ${r.plan ?? r.pack ?? ''} ${r.period ?? ''} (${day(r.created_at)})`.replace(/\s+\(/, ' ('));
  return lines;
}

function wholeSeconds(d: Date): Date {
  return new Date(Math.floor(d.getTime() / 1000) * 1000);
}

export async function setPlan(
  ctx: AppContext,
  workspaceId: string,
  plan: PlanId,
  period: BillingPeriod,
  opts: { from?: Date; until?: Date; force?: boolean; now: Date },
): Promise<void> {
  const row = await rowOf(ctx.sql, workspaceId);
  refuseSample(row);
  // Whole seconds, like Razorpay's times: a renewal checkout's start_at is this period_end in unix seconds, and the new
  // plan's first month must start exactly where the stub month the old plan opened did, so the two merge (§3.3).
  const start = wholeSeconds(opts.from ?? opts.now);
  if (start.getTime() > opts.now.getTime()) throw new AdminError('--from cannot be in the future.');
  const end = opts.until ? wholeSeconds(opts.until) : periodEndFor(start, period);
  if (end.getTime() <= start.getTime()) throw new AdminError('--until must be after the start.');
  refuseSubscription(row, opts.force);
  // A plan change closes the open month early, so nothing carries into the new plan (§1.5).
  await closeOpenMonth(ctx.sql, workspaceId, opts.now);
  await ctx.sql`
    UPDATE workspaces SET plan = ${plan}, billing_period = ${period}, billing_status = 'active', period_start = ${start}, period_end = ${end},
      past_due_since = NULL, pause_after = NULL, paused_at = NULL, pause_reason = NULL, delete_after = NULL
    WHERE id = ${workspaceId}`;
  await markRequestsDone(ctx.sql, workspaceId, 'plan', opts.now);
  await refresh(ctx, workspaceId, opts.now);
  // set-plan never carries (§1.5). Closing the open month covers the usual case, but a late set-plan whose --from
  // is the old end exactly reopens the stub month that began there, and that month kept the answers carried into it.
  await ctx.sql`UPDATE usage_months SET carried = 0 WHERE workspace_id = ${workspaceId} AND closed_at IS NULL AND carried <> 0`;
  invalidateGate(workspaceId);
}

/** Same plan paid again: period_end = addMonthsIST(old period_end, n × periodMonths(period)); the anchor stays and no
 *  month closes (§1.4). Clears the past-due fields, marks open plan requests done. */
export async function renewPlan(ctx: AppContext, workspaceId: string, opts: { periods: number; period?: BillingPeriod; force?: boolean; now: Date }): Promise<void> {
  const row = await rowOf(ctx.sql, workspaceId);
  refuseSample(row);
  if (!row.plan || !row.period || !row.periodEnd) throw new AdminError('This workspace has no plan. Use set-plan.');
  if (effectiveStatus(row, opts.now, mode()).status === 'paused') throw new AdminError('This workspace is paused. Use set-plan to start a new period.');
  if (!Number.isInteger(opts.periods) || opts.periods < 1 || opts.periods > 12) throw new AdminError('--periods must be between 1 and 12.');
  refuseSubscription(row, opts.force);
  const period = opts.period ?? row.period;
  const end = addMonthsIST(row.periodEnd, opts.periods * periodMonths(period));
  if (end.getTime() <= opts.now.getTime()) throw new AdminError(`The new end, ${day(end)}, has already passed. Use set-plan to start a new period.`);
  await ctx.sql`
    UPDATE workspaces SET billing_period = ${period}, period_end = ${end}, billing_status = 'active', past_due_since = NULL, pause_after = NULL
    WHERE id = ${workspaceId}`;
  await markRequestsDone(ctx.sql, workspaceId, 'plan', opts.now);
  await refresh(ctx, workspaceId, opts.now);
}

/** Workspaces whose secret keys were used in the last 30 days, with plan and status (`billing list --api`). */
export async function listApiWorkspaces(sql: Sql, now: Date): Promise<string[]> {
  const ids = await sql<{ workspace_id: string }[]>`
    SELECT DISTINCT workspace_id FROM secret_keys WHERE revoked_at IS NULL AND last_used_at > ${addDays(now, -30)}`;
  const rows: string[][] = [['Workspace', 'Owner', 'Plan', 'Status', 'Trial ends', 'Server API']];
  for (const { workspace_id } of ids) {
    const row = await loadBillingRow(sql, workspace_id);
    if (!row) continue;
    const eff = effectiveStatus(row, now, mode());
    const limits = limitsFor({ ...row, status: eff.status });
    const api = row.plan
      ? limits.serverApi
        ? 'keeps the server API'
        : 'no server API on this plan'
      : limits.serverApi
        ? `loses the server API on ${day(row.trialEndsAt)}`
        : 'no server API on this plan';
    const owner = await ownerContact(sql, row.id);
    rows.push([row.name, owner?.email ?? '-', row.plan ?? 'trial', eff.status, row.plan ? '-' : day(row.trialEndsAt), api]);
  }
  return rows.length > 1 ? table(rows) : ['No secret keys were used in the last 30 days.'];
}

/** Sets the open month's answer count (corrections and demos), then settles packs again. */
export async function setUsedAnswers(ctx: AppContext, workspaceId: string, answers: number, now: Date): Promise<number> {
  const row = await rowOf(ctx.sql, workspaceId);
  const month = await currentMonth(ctx.sql, row, now, mode());
  if (!month) throw new AdminError('This workspace has no open usage month.');
  await ctx.sql`UPDATE usage_months SET answers = ${answers} WHERE id = ${month.id}`;
  await settlePacks(ctx.sql, workspaceId, month.id, now);
  invalidateGate(workspaceId);
  return answers;
}

export async function addAnswerPack(ctx: AppContext, workspaceId: string, pack: AnswerPackId, note: string, now: Date): Promise<void> {
  const row = await rowOf(ctx.sql, workspaceId);
  refuseSample(row);
  if (!row.plan || effectiveStatus(row, now, mode()).status === 'paused') throw new AdminError('Packs need a paid plan.');
  const def = PLANS.answerPacks.find((p) => p.id === pack)!;
  await ctx.sql`
    INSERT INTO answer_packs (workspace_id, pack, answers, purchased_at, expires_at, source, note)
    VALUES (${workspaceId}, ${pack}, ${def.answers}, ${now}, ${addMonthsIST(now, def.validMonths)}, 'admin', ${note})`;
  await markRequestsDone(ctx.sql, workspaceId, 'pack', now);
  invalidateGate(workspaceId);
}

export async function addStoragePack(ctx: AppContext, workspaceId: string, pack: StoragePackId, until: Date, note: string, now: Date): Promise<void> {
  const row = await rowOf(ctx.sql, workspaceId);
  refuseSample(row);
  if (!row.plan) throw new AdminError('Storage packs need a paid plan.');
  if (until.getTime() <= now.getTime()) throw new AdminError('--until must be in the future.');
  const def = PLANS.storagePacks.find((p) => p.id === pack)!;
  await ctx.sql`
    INSERT INTO storage_packs (workspace_id, pack, bytes, starts_at, ends_at, source, note)
    VALUES (${workspaceId}, ${pack}, ${def.storageBytes}, ${now}, ${until}, 'admin', ${note})`;
  await markRequestsDone(ctx.sql, workspaceId, 'storage', now);
  invalidateGate(workspaceId);
}

export async function endStoragePack(ctx: AppContext, workspaceId: string, packId: number, now: Date): Promise<void> {
  const done = await ctx.sql`
    UPDATE storage_packs SET ends_at = greatest(${now}::timestamptz, starts_at + interval '1 millisecond')
    WHERE id = ${packId} AND workspace_id = ${workspaceId} AND ends_at > ${now} RETURNING id`;
  if (!done.length) throw new AdminError('That storage pack was not found, or has already ended.');
  invalidateGate(workspaceId);
}

export async function resumeWorkspace(ctx: AppContext, workspaceId: string, now: Date): Promise<void> {
  const row = await rowOf(ctx.sql, workspaceId);
  if (effectiveStatus(row, now, mode()).status !== 'paused') throw new AdminError('This workspace is not paused.');
  if (!row.plan && row.pauseReason === 'admin' && row.trialEndsAt.getTime() > now.getTime()) {
    // Paused during its trial (an admin pause): the trial carries on to its end, and its month keeps its answers.
    await ctx.sql`
      UPDATE workspaces SET billing_status = 'trialing', paused_at = NULL, pause_reason = NULL, delete_after = NULL WHERE id = ${workspaceId}`;
    await refresh(ctx, workspaceId, now);
    return;
  }
  if (!row.plan || !row.periodEnd || row.periodEnd.getTime() <= now.getTime()) throw new AdminError('No paid period is running. Use set-plan or extend-trial.');
  await ctx.sql`
    UPDATE workspaces SET billing_status = 'active', paused_at = NULL, pause_reason = NULL, delete_after = NULL, past_due_since = NULL, pause_after = NULL
    WHERE id = ${workspaceId}`;
  // Opens the month that contains now from the same anchor, reopening the row a pause closed.
  await refresh(ctx, workspaceId, now);
}

export async function pauseWorkspace(ctx: AppContext, workspaceId: string, now: Date): Promise<void> {
  const row = await rowOf(ctx.sql, workspaceId);
  if (row.isSample) throw new AdminError('The sample workspace is never paused.');
  if (row.status === 'paused') throw new AdminError('This workspace is already paused.');
  await ctx.sql`
    UPDATE workspaces SET billing_status = 'paused', pause_reason = 'admin', paused_at = ${now}, delete_after = ${addDays(now, PLANS.pausedRetentionDays)}
    WHERE id = ${workspaceId}`;
  await closeOpenMonth(ctx.sql, workspaceId, now);
  invalidateGate(workspaceId);
}

export async function extendTrial(ctx: AppContext, target: { workspaceId: string } | { all: true }, days: number, now: Date): Promise<number> {
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new AdminError('--days must be between 1 and 90.');
  if ('workspaceId' in target) {
    const row = await rowOf(ctx.sql, target.workspaceId);
    if (row.isSample) throw new AdminError('The sample workspace has no trial.');
    if (row.plan) throw new AdminError('This workspace is on a paid plan.');
    if (row.status === 'paused' && row.pauseReason !== 'trial_ended' && row.pauseReason !== 'admin') {
      throw new AdminError('This workspace was not paused by its trial ending.');
    }
  }
  const id = 'workspaceId' in target ? target.workspaceId : null;
  // Adds the days, never shortens: a trial with 12 days left keeps them, plus N (from now, once it has ended). Only a
  // named workspace paused by the admin is brought back; --all leaves admin pauses alone.
  const moved = await ctx.sql<{ id: string }[]>`
    UPDATE workspaces SET trial_ends_at = greatest(trial_ends_at, ${now}::timestamptz) + make_interval(days => ${days}::int),
      billing_status = 'trialing', paused_at = NULL, pause_reason = NULL, delete_after = NULL
    WHERE NOT is_sample AND plan IS NULL
      AND (billing_status = 'trialing' OR (billing_status = 'paused' AND (pause_reason = 'trial_ended' OR (pause_reason = 'admin' AND ${id}::uuid IS NOT NULL))))
      AND (${id}::uuid IS NULL OR id = ${id}::uuid)
    RETURNING id`;
  // The trial's answer count is kept: the trial month is reopened with its new end.
  for (const r of moved) await refresh(ctx, r.id, now);
  return moved.length;
}

function stageLabel(stage: 'normal' | 'alert80' | 'alert100' | 'limited'): string {
  return { normal: 'normal', alert80: '80%', alert100: 'grace', limited: 'taking messages' }[stage];
}

async function listCommand(ctx: AppContext, status: string | undefined, now: Date): Promise<string[]> {
  const rows: string[][] = [['Name', 'Id', 'Owner', 'Plan', 'Period', 'Status', 'Ends', 'Answers']];
  for (const row of await loadBillingRows(ctx.sql, {})) {
    const eff = effectiveStatus(row, now, mode());
    if (status && eff.status !== status) continue;
    const owner = await ownerContact(ctx.sql, row.id);
    let answers = '-';
    const [m] = await ctx.sql<{ answers: number; allowance: number; carried: number; packs_debited: number }[]>`
      SELECT answers, allowance, carried, packs_debited FROM usage_months WHERE workspace_id = ${row.id} AND closed_at IS NULL`;
    if (m && !row.isSample) {
      const left = await packsLeft(ctx.sql, row.id, now);
      answers = `${fmt(m.answers)} / ${fmt(m.allowance + m.carried + m.packs_debited + left)}`;
    }
    const ends = row.isSample ? '-' : row.plan ? day(row.periodEnd) : day(row.trialEndsAt);
    rows.push([row.name, row.id, owner?.email ?? '-', row.isSample ? 'sample' : (row.plan ?? 'trial'), row.period ?? '-', eff.status, ends, answers]);
  }
  return table(rows);
}

async function requestsCommand(ctx: AppContext, now: Date): Promise<string[]> {
  const reqs = await ctx.sql<{ workspace_id: string; name: string; kind: string; plan: string | null; period: string | null; pack: string | null; note: string; created_at: Date; cur_plan: string | null; cur_period: string | null }[]>`
    SELECT r.workspace_id, w.name, r.kind, r.plan, r.period, r.pack, r.note, r.created_at, w.plan AS cur_plan, w.billing_period AS cur_period
    FROM plan_requests r JOIN workspaces w ON w.id = r.workspace_id WHERE r.status = 'open' ORDER BY r.created_at`;
  if (!reqs.length) return ['No open requests.'];
  const lines: string[] = [];
  for (const r of reqs) {
    const what = r.kind === 'plan' && isPlanId(r.plan) && isBillingPeriod(r.period)
      ? `${planById(r.plan).name}, ${r.period}: ${formatRupees(planById(r.plan).price[r.period])}`
      : `${r.pack ?? ''}`;
    const apply =
      r.kind === 'plan'
        ? r.plan === r.cur_plan && r.period === r.cur_period
          ? `billing renew ${r.workspace_id}`
          : `billing set-plan ${r.workspace_id} ${r.plan ?? ''} ${r.period ?? ''}`
        : r.kind === 'pack'
          ? `billing add-pack ${r.workspace_id} ${r.pack ?? ''}`
          : `billing add-storage ${r.workspace_id} ${r.pack ?? ''} --until ${istDateKey(addMonthsIST(now, 1))}`;
    lines.push(`${day(r.created_at)}  ${r.name}  ${what}${r.note ? `  (note: ${r.note})` : ''}`, `  apply: ${apply}`);
  }
  return lines;
}

function needInt(v: string | undefined, what: string): number {
  const n = Number(v);
  if (v === undefined || !Number.isInteger(n)) throw new AdminError(`${what} must be a whole number.`);
  return n;
}

const USAGE = [
  'billing list [--status <status>] | list --api',
  'billing show <workspace>',
  'billing requests',
  'billing set-plan <workspace> <plan> <period> [--from YYYY-MM-DD[THH:MM]] [--until YYYY-MM-DD] [--force]',
  'billing renew <workspace> [--periods N] [--period <period>] [--force]',
  'billing add-pack <workspace> <answers-1000|answers-5000> [--note "…"]',
  'billing add-storage <workspace> <storage-10gb|storage-50gb> --until YYYY-MM-DD [--note "…"]',
  'billing end-storage <workspace> <pack id>',
  'billing resume <workspace> | pause <workspace>',
  'billing extend-trial <workspace>|--all --days N',
  'billing credit <workspace> <answers> | set-used <workspace> <answers>',
];

export async function runAdminCommand(ctx: AppContext, argv: string[], now = new Date()): Promise<{ code: number; lines: string[] }> {
  const [cmd, ...rest] = argv;
  const { pos, opts } = parseArgs(rest);
  const ws = async (): Promise<string> => {
    if (!pos[0]) throw new AdminError('Name the workspace: its id, the owner\'s email or its exact name.');
    return (await resolveWorkspace(ctx.sql, pos[0])).id;
  };
  const changed = async (id: string, extra: string[] = []): Promise<{ code: number; lines: string[] }> => ({
    code: 0,
    lines: [...extra, ...(await describeWorkspace(ctx, id, now)), REACHES_API],
  });
  try {
    switch (cmd) {
      case 'list':
        return { code: 0, lines: opts.has('--api') ? await listApiWorkspaces(ctx.sql, now) : await listCommand(ctx, opt(opts, '--status'), now) };
      case 'show':
        return { code: 0, lines: await describeWorkspace(ctx, await ws(), now) };
      case 'requests':
        return { code: 0, lines: await requestsCommand(ctx, now) };
      case 'set-plan': {
        const id = await ws();
        const [, plan, period] = pos;
        if (!isPlanId(plan)) throw new AdminError('The plan must be starter, growth, pro or business.');
        if (!isBillingPeriod(period)) throw new AdminError('The period must be monthly, quarterly or annual.');
        const from = opt(opts, '--from');
        const until = opt(opts, '--until');
        const untilDate = until ? new Date(parseIstDate(until, '--until').getTime() + 86_400_000) : undefined;
        await setPlan(ctx, id, plan, period, { from: from ? parseIstDate(from, '--from') : undefined, until: untilDate, force: opts.has('--force'), now });
        return changed(id);
      }
      case 'renew': {
        const id = await ws();
        const period = opt(opts, '--period');
        if (period !== undefined && !isBillingPeriod(period)) throw new AdminError('The period must be monthly, quarterly or annual.');
        const periods = opts.has('--periods') ? needInt(opt(opts, '--periods'), '--periods') : 1;
        await renewPlan(ctx, id, { periods, period: period as BillingPeriod | undefined, force: opts.has('--force'), now });
        return changed(id);
      }
      case 'add-pack': {
        const id = await ws();
        if (!isAnswerPackId(pos[1])) throw new AdminError('The pack must be answers-1000 or answers-5000.');
        await addAnswerPack(ctx, id, pos[1], opt(opts, '--note') ?? '', now);
        return changed(id);
      }
      case 'add-storage': {
        const id = await ws();
        if (!isStoragePackId(pos[1])) throw new AdminError('The pack must be storage-10gb or storage-50gb.');
        const until = opt(opts, '--until');
        if (!until) throw new AdminError('Give --until YYYY-MM-DD.');
        await addStoragePack(ctx, id, pos[1], new Date(parseIstDate(until, '--until').getTime() + 86_400_000), opt(opts, '--note') ?? '', now);
        return changed(id);
      }
      case 'end-storage': {
        const id = await ws();
        await endStoragePack(ctx, id, needInt(pos[1], 'The pack id'), now);
        return changed(id);
      }
      case 'resume': {
        const id = await ws();
        await resumeWorkspace(ctx, id, now);
        return changed(id);
      }
      case 'pause': {
        const id = await ws();
        await pauseWorkspace(ctx, id, now);
        return changed(id);
      }
      case 'extend-trial': {
        const days = needInt(opt(opts, '--days'), '--days');
        if (opts.has('--all')) {
          const n = await extendTrial(ctx, { all: true }, days, now);
          return { code: 0, lines: [`Added ${days} ${days === 1 ? 'day' : 'days'} to ${n} ${n === 1 ? 'trial' : 'trials'}.`, REACHES_API] };
        }
        const id = await ws();
        await extendTrial(ctx, { workspaceId: id }, days, now);
        return changed(id);
      }
      case 'credit': {
        const id = await ws();
        const n = needInt(pos[1], 'The number of answers');
        if (n <= 0) throw new AdminError('Give a number of answers above 0.');
        const row = await rowOf(ctx.sql, id);
        if (!(await currentMonth(ctx.sql, row, now, mode()))) throw new AdminError('This workspace has no open usage month.');
        const left = await creditAnswers(ctx.sql, id, n, now);
        return { code: 0, lines: [`Answers this month: ${fmt(left)}.`, REACHES_API] };
      }
      case 'set-used': {
        const id = await ws();
        const n = needInt(pos[1], 'The number of answers');
        if (n < 0) throw new AdminError('The number of answers cannot be below 0.');
        await setUsedAnswers(ctx, id, n, now);
        const row = await rowOf(ctx.sql, id);
        const month = await currentMonth(ctx.sql, row, now, mode());
        const left = await packsLeft(ctx.sql, id, now);
        const st = month ? answerState({ used: month.answers, allowance: month.allowance, carried: month.carried, packsUsed: month.packsDebited, packsLeft: left, grace: month.grace }) : null;
        return { code: 0, lines: [`Answers this month: ${fmt(n)}. Stage: ${st ? stageLabel(st.stage) : '-'}.`, REACHES_API] };
      }
      default:
        return { code: cmd ? 1 : 0, lines: [cmd ? `Unknown command "${cmd}".` : 'Commands:', ...USAGE] };
    }
  } catch (err) {
    if (err instanceof AdminError) return { code: 1, lines: err.message.split('\n') };
    throw err;
  }
}
