/**
 * Plan, pack and storage requests (spec §3.4, §6.7): stored, then emailed to the admin with the line that applies
 * them. Manual mode takes every kind; razorpay mode only what cannot be paid online.
 */
import { PLANS, autoDebitAllowed, formatRupees, planById, type PlanRequestBody, type PlanRequestReply } from '@sutra/shared';
import type { AppContext } from '../../context';
import type { SessionUser } from '../../lib/auth';
import { HttpError } from '../../routes/util';
import { billingOffError } from './checkout';
import { effectiveStatus } from './limits';
import { adminEmail, billingMode } from './mode';
import { billingMail } from './mailer';
import { addMonthsIST, istDateKey } from './periods';
import { loadBillingRow, type BillingRow } from './state';

function billedLabel(period: 'monthly' | 'quarterly' | 'annual'): string {
  return period === 'monthly' ? 'billed monthly' : period === 'quarterly' ? 'billed every 3 months' : 'billed yearly';
}

/** What was asked for, as the email's first line shows it. */
function askedFor(body: PlanRequestBody): string {
  if (body.kind === 'plan') return `${planById(body.plan).name}, ${billedLabel(body.period)}: ${formatRupees(planById(body.plan).price[body.period])}`;
  const pack = [...PLANS.answerPacks, ...PLANS.storagePacks].find((p) => p.id === body.pack);
  return pack ? `${pack.name}: ${formatRupees(pack.price)}${body.kind === 'storage' ? ' a month' : ''}` : body.pack;
}

/** The line `billing requests` prints for the same request (§3.7). */
export function applyLine(row: Pick<BillingRow, 'id' | 'plan' | 'period'>, body: PlanRequestBody, now: Date): string {
  if (body.kind === 'plan') {
    return row.plan === body.plan && row.period === body.period
      ? `sutra-billing renew ${row.id}`
      : `sutra-billing set-plan ${row.id} ${body.plan} ${body.period}`;
  }
  if (body.kind === 'pack') return `sutra-billing add-pack ${row.id} ${body.pack}`;
  return `sutra-billing add-storage ${row.id} ${body.pack} --until ${istDateKey(addMonthsIST(now, 1))}`;
}

export function requestEmail(e: { ownerName: string; ownerEmail: string; workspace: string; workspaceId: string; asked: string; note: string; apply: string }): { subject: string; text: string } {
  return {
    subject: `Plan request: ${e.workspace}`,
    text: [
      `${e.ownerName} <${e.ownerEmail}> asked for:`,
      `  ${e.asked}`,
      `Workspace: ${e.workspace} (${e.workspaceId})`,
      `Note: ${e.note || 'none'}`,
      '',
      'When the payment arrives, apply it with:',
      `  ${e.apply}`,
      '',
      'Open requests: sutra-billing requests',
      '',
    ].join('\n'),
  };
}

/** Which requests the mode takes: razorpay mode refuses what can be paid online (409 not_manual). */
function assertAccepted(body: PlanRequestBody): void {
  const mode = billingMode();
  if (mode === 'off') throw billingOffError();
  if (mode !== 'razorpay') return;
  const byRequest = body.kind === 'storage' || (body.kind === 'plan' && !autoDebitAllowed(body.plan, body.period));
  if (!byRequest) throw new HttpError(409, 'This can be paid online. Choose it in Plan and billing.', 'not_manual');
}

export async function createPlanRequest(ctx: AppContext, user: SessionUser, body: PlanRequestBody, now = new Date()): Promise<PlanRequestReply> {
  assertAccepted(body);
  const row = await loadBillingRow(ctx.sql, user.workspaceId);
  if (!row) throw new HttpError(404, 'That workspace was not found.', 'not_found');
  if (row.isSample) throw new HttpError(409, 'The sample workspace has no plan.', 'sample');
  const status = effectiveStatus(row, now, billingMode() === 'razorpay' ? 'razorpay' : 'manual').status;
  if (body.kind === 'pack' && (status === 'trialing' || status === 'paused')) {
    throw new HttpError(409, 'Answer packs need a paid plan. Choose a plan first.', 'needs_plan');
  }
  const note = (body.note ?? '').trim();
  const plan = body.kind === 'plan' ? body.plan : null;
  const period = body.kind === 'plan' ? body.period : null;
  const pack = body.kind === 'plan' ? null : body.pack;
  const [saved] = await ctx.sql<{ created_at: Date }[]>`
    INSERT INTO plan_requests (workspace_id, user_id, kind, plan, period, pack, note, created_at)
    VALUES (${row.id}, ${user.userId}, ${body.kind}, ${plan}, ${period}, ${pack}, ${note}, ${now}) RETURNING created_at`;
  const mail = requestEmail({
    ownerName: user.name,
    ownerEmail: user.email,
    workspace: row.name,
    workspaceId: row.id,
    asked: askedFor(body),
    note,
    apply: applyLine(row, body, now),
  });
  // After the insert: a failed email leaves the request listed in `billing requests`.
  const sent = await billingMail(ctx)(adminEmail(), mail.subject, mail.text);
  if (!sent) ctx.log.warn({ workspace: row.id, kind: body.kind }, 'plan request email to the admin was not sent');
  return { ok: true, request: { kind: body.kind, plan, period, pack, createdAt: (saved?.created_at ?? now).toISOString() } };
}
