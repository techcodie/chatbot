/** GET /api/billing: the signed-in workspace's plan, usage and alerts (spec §4, §6.4). */
import { istDaysLeft, type AnswerUsage, type Availability, type BillingAlert, type BillingState, type UsageMeter, type WorkspaceBilling } from '@sutra/shared';
import type { Sql } from '@sutra/db';
import { config } from '../../config';
import type { AppContext } from '../../context';
import type { SessionUser } from '../../lib/auth';
import { answerState, effectiveStatus, likelyFullOn, limitsFor, type EffectiveStatus } from './limits';
import { billingMode, contactEmail, razorpayReady } from './mode';
import { currentMonth } from './months';
import { providerPlansReady } from './sync';
import { assistantsUsed, loadBillingRow, pagesUsed, packsLeft, seatsUsed, storagePackBytes, storageUsedBytes, type BillingRow } from './state';

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/** Every alert that applies, highest priority first. The sample workspace never has alerts. */
export function alertsFor(input: {
  row: BillingRow;
  eff: EffectiveStatus;
  answers: AnswerUsage | null;
  storage: UsageMeter;
  pages: UsageMeter;
  availability: Availability;
  now: Date;
}): BillingAlert[] {
  const { row, eff, answers, storage, pages, availability, now } = input;
  if (row.isSample) return [];
  const out: BillingAlert[] = [];
  const deleteAfter = row.deleteAfter ?? (eff.status === 'paused' ? new Date(now.getTime() + 60 * 86_400_000) : null);
  if (eff.status === 'paused') out.push({ kind: 'paused', date: iso(deleteAfter), count: null });
  if (eff.status === 'past_due') out.push({ kind: 'past_due', date: iso(eff.pauseAfter), count: null });
  if (availability === 'limited') out.push({ kind: 'limited', date: row.plan && answers ? answers.monthEndsAt : null, count: null });
  if (storage.limit > 0 && storage.used >= storage.limit) out.push({ kind: 'storage_full', date: null, count: null });
  if (pages.limit > 0 && pages.used >= pages.limit) out.push({ kind: 'pages_full', date: null, count: null });
  if (answers) {
    const stage = answerState({ ...answers, packsUsed: answers.packsUsed }).stage;
    if (stage === 'alert100' && availability !== 'limited') out.push({ kind: 'answers_grace', date: answers.monthEndsAt, count: answers.limitAt - answers.used });
    if (eff.status === 'trialing' && row.trialEndsAt.getTime() - now.getTime() <= 3 * 86_400_000) {
      out.push({ kind: 'trial_ending', date: row.trialEndsAt.toISOString(), count: istDaysLeft(row.trialEndsAt, now) });
    }
    if (stage === 'alert80') out.push({ kind: 'answers_80', date: answers.likelyFullOn, count: Math.floor((answers.used * 100) / Math.max(1, answers.paid)) });
  } else if (eff.status === 'trialing' && row.trialEndsAt.getTime() - now.getTime() <= 3 * 86_400_000) {
    out.push({ kind: 'trial_ending', date: row.trialEndsAt.toISOString(), count: istDaysLeft(row.trialEndsAt, now) });
  }
  return out;
}

/** /api/storage's extra block in billing modes. */
export async function planStorage(
  sql: Sql,
  workspaceId: string,
  now: Date,
): Promise<{ storageUsed: number; storageLimit: number; pagesUsed: number; pagesLimit: number } | null> {
  const row = await loadBillingRow(sql, workspaceId);
  if (!row || row.isSample) return null;
  const eff = effectiveStatus(row, now, billingMode() === 'razorpay' ? 'razorpay' : 'manual');
  const limits = limitsFor({ ...row, status: eff.status });
  return {
    storageUsed: await storageUsedBytes(sql, workspaceId),
    storageLimit: limits.storageBytes + (await storagePackBytes(sql, workspaceId, now)),
    pagesUsed: await pagesUsed(sql, workspaceId),
    pagesLimit: limits.indexedPages,
  };
}

async function packLists(sql: Sql, workspaceId: string, now: Date): Promise<Pick<WorkspaceBilling, 'answerPacks' | 'storagePacks'>> {
  const answers = await sql<{ id: number; pack: 'answers-1000' | 'answers-5000'; answers: number; used: number; expires_at: Date }[]>`
    SELECT id, pack, answers, used, expires_at FROM answer_packs WHERE workspace_id = ${workspaceId} AND expires_at > ${now} ORDER BY purchased_at, id`;
  const storage = await sql<{ id: number; pack: 'storage-10gb' | 'storage-50gb'; bytes: number; ends_at: Date }[]>`
    SELECT id, pack, bytes, ends_at FROM storage_packs WHERE workspace_id = ${workspaceId} AND starts_at <= ${now} AND ends_at > ${now} ORDER BY ends_at, id`;
  return {
    answerPacks: answers.map((p) => ({ id: String(p.id), pack: p.pack, answers: p.answers, used: p.used, expiresAt: p.expires_at.toISOString() })),
    storagePacks: storage.map((p) => ({ id: String(p.id), pack: p.pack, bytes: Number(p.bytes), endsAt: p.ends_at.toISOString() })),
  };
}

/** An authorised change at renewal (razorpay mode): the next subscription and when it starts. */
export async function nextChange(sql: Sql, workspaceId: string): Promise<WorkspaceBilling['next']> {
  const [r] = await sql<{ plan: string; period: string; start_at: Date | null }[]>`
    SELECT plan, period, start_at FROM billing_subscriptions
    WHERE workspace_id = ${workspaceId} AND role = 'next' AND status IN ('authenticated', 'active') AND start_at IS NOT NULL`;
  if (!r?.start_at) return null;
  return { plan: r.plan as NonNullable<WorkspaceBilling['next']>['plan'], period: r.period as NonNullable<WorkspaceBilling['next']>['period'], startsAt: r.start_at.toISOString() };
}

async function openRequest(sql: Sql, workspaceId: string): Promise<WorkspaceBilling['openRequest']> {
  const [r] = await sql<{ kind: 'plan' | 'pack' | 'storage'; plan: string | null; period: string | null; pack: string | null; created_at: Date }[]>`
    SELECT kind, plan, period, pack, created_at FROM plan_requests WHERE workspace_id = ${workspaceId} AND status = 'open'
    ORDER BY created_at DESC LIMIT 1`;
  if (!r) return null;
  return {
    kind: r.kind,
    plan: (r.plan as WorkspaceBilling['plan']) ?? null,
    period: (r.period as WorkspaceBilling['period']) ?? null,
    pack: (r.pack as NonNullable<WorkspaceBilling['openRequest']>['pack']) ?? null,
    createdAt: r.created_at.toISOString(),
  };
}

/** GET /api/billing for the signed-in workspace. contactEmail comes from mode.ts contactEmail(). */
export async function billingState(ctx: AppContext, user: SessionUser, now = new Date()): Promise<BillingState> {
  const mode = billingMode();
  if (mode === 'off') return { mode: 'off' };
  const { sql } = ctx;
  const row = await loadBillingRow(sql, user.workspaceId);
  if (!row) throw new Error('workspace not found');
  const eff = effectiveStatus(row, now, mode);
  const limits = limitsFor({ ...row, status: eff.status });
  const packs = await packLists(sql, row.id, now);
  const common = {
    mode,
    status: eff.status,
    plan: row.plan,
    period: row.period,
    trialEndsAt: row.plan ? null : row.trialEndsAt.toISOString(),
    periodStart: iso(row.periodStart),
    periodEnd: iso(row.periodEnd),
    pastDueSince: iso(eff.pastDueSince),
    pauseAfter: iso(eff.pauseAfter),
    pausedAt: iso(row.pausedAt),
    pauseReason: eff.status === 'paused' ? eff.reason : null,
    deleteAfter: iso(row.deleteAfter),
    hasSubscription: row.hasSubscription,
    ...packs,
    next: mode === 'razorpay' ? await nextChange(sql, row.id) : null,
    manualNote: config.billing.manualNote || null,
    contactEmail: contactEmail(),
    openRequest: await openRequest(sql, row.id),
    canPayOnline: mode === 'razorpay' && razorpayReady() && (await providerPlansReady(sql)),
  } satisfies Partial<WorkspaceBilling>;
  if (row.isSample) {
    return { ...common, exempt: true, status: 'active', availability: 'open', usage: null, alerts: [], pauseReason: null };
  }
  const month = await currentMonth(sql, row, now, mode);
  const left = await packsLeft(sql, row.id, now);
  let answers: AnswerUsage | null = null;
  let availability: Availability = eff.status === 'paused' ? 'paused' : 'open';
  if (month) {
    const st = answerState({ used: month.answers, allowance: month.allowance, carried: month.carried, packsUsed: month.packsDebited, packsLeft: left, grace: month.grace });
    if (st.stage === 'limited' && availability === 'open') availability = 'limited';
    const full = likelyFullOn(month.answers, st.paid, month.startsAt, month.endsAt, now);
    answers = {
      used: month.answers,
      allowance: month.allowance,
      carried: month.carried,
      packsUsed: month.packsDebited,
      packsLeft: left,
      grace: month.grace,
      paid: st.paid,
      limitAt: st.limitAt,
      monthStartsAt: month.startsAt.toISOString(),
      monthEndsAt: month.endsAt.toISOString(),
      likelyFullOn: full ? full.toISOString() : null,
    };
  }
  const storagePacks = await storagePackBytes(sql, row.id, now);
  const storage = { used: await storageUsedBytes(sql, row.id), limit: limits.storageBytes + storagePacks, packs: storagePacks };
  const pages = { used: await pagesUsed(sql, row.id), limit: limits.indexedPages };
  const usage: NonNullable<WorkspaceBilling['usage']> = {
    answers,
    storage,
    pages,
    ocr: month ? { used: month.ocrPages, limit: limits.ocrPages } : null,
    assistants: { used: await assistantsUsed(sql, row.id), limit: limits.assistants },
    seats: { used: await seatsUsed(sql, row.id), limit: limits.seats },
  };
  return { ...common, exempt: false, availability, usage, alerts: alertsFor({ row, eff, answers, storage, pages, availability, now }) };
}
