/**
 * What visitors get (open, limited or paused), cached 30 seconds per workspace in the API process. Off mode costs
 * nothing: billingGate returns { on: false } without touching the database.
 */
import type { Availability, BillingStatus } from '@sutra/shared';
import type { AppContext } from '../../context';
import type { AnswerMeter } from '../ask';
import { answerState, effectiveStatus, limitsFor, type EffectiveLimits } from './limits';
import { billingMode, billingOn } from './mode';
import { currentMonth } from './months';
import { loadBillingRow, packsLeft, type BillingRow } from './state';
import { countAnswer } from './meter';

export type Gate =
  | { on: false }
  | { on: true; workspaceId: string; availability: Availability; status: BillingStatus; limits: EffectiveLimits; monthId: number | null };

const TTL_MS = 30_000;

interface Entry {
  at: number;
  /** The next moment the answer can change by itself (a month, trial or period ending): the entry is stale from then. */
  validUntil: number;
  gate: Gate;
  /** The month's count and where lead-capture starts, so a counted answer can flip the cached gate at once. */
  answers: number;
  limitAt: number;
}

const cache = new Map<string, Entry>();

type GateCtx = Pick<AppContext, 'sql' | 'log'>;

function billingModeOn(): 'manual' | 'razorpay' {
  return billingMode() === 'razorpay' ? 'razorpay' : 'manual';
}

/** The earliest boundary still ahead after which the stored row means something else, so a cached gate is not served
 *  past it. Boundaries already passed are left out, or a workspace past its period end would never be cached. */
function boundary(row: BillingRow, status: BillingStatus, monthEndsAt: Date | null, now: Date): number {
  const ends = [monthEndsAt, status === 'trialing' ? row.trialEndsAt : null, row.periodEnd, status === 'past_due' ? row.pauseAfter : null];
  return Math.min(Number.MAX_SAFE_INTEGER, ...ends.filter((d): d is Date => !!d && d.getTime() > now.getTime()).map((d) => d.getTime()));
}

async function computeGate(ctx: GateCtx, workspaceId: string, now: Date): Promise<Entry> {
  const at = Date.now();
  const row = await loadBillingRow(ctx.sql, workspaceId);
  // The sample workspace is exempt: never counted, limited or paused.
  if (!row || row.isSample) return { at, validUntil: Number.MAX_SAFE_INTEGER, gate: { on: false }, answers: 0, limitAt: 0 };
  const mode = billingModeOn();
  const eff = effectiveStatus(row, now, mode);
  const limits = limitsFor({ ...row, status: eff.status });
  const month = await currentMonth(ctx.sql, row, now, mode);
  const validUntil = boundary(row, eff.status, month?.endsAt ?? null, now);
  if (eff.status === 'paused' || !month) {
    const availability: Availability = eff.status === 'paused' ? 'paused' : 'open';
    return { at, validUntil, gate: { on: true, workspaceId, availability, status: eff.status, limits, monthId: null }, answers: 0, limitAt: Number.MAX_SAFE_INTEGER };
  }
  const left = await packsLeft(ctx.sql, workspaceId, now);
  const state = answerState({ used: month.answers, allowance: month.allowance, carried: month.carried, packsUsed: month.packsDebited, packsLeft: left, grace: month.grace });
  const availability: Availability = state.stage === 'limited' ? 'limited' : 'open';
  return { at, validUntil, gate: { on: true, workspaceId, availability, status: eff.status, limits, monthId: month.id }, answers: month.answers, limitAt: state.limitAt };
}

/** Availability for visitors, cached 30 s per workspace. Off mode and the sample workspace: { on: false }, no query in off mode. */
export async function billingGate(ctx: GateCtx, workspaceId: string, now?: Date): Promise<Gate> {
  if (!billingOn()) return { on: false };
  const hit = cache.get(workspaceId);
  if (hit && Date.now() - hit.at < TTL_MS && Date.now() < hit.validUntil && !now) return hit.gate;
  const entry = await computeGate(ctx, workspaceId, now ?? new Date());
  cache.set(workspaceId, entry);
  return entry.gate;
}

/** Updates the cached count in place, so lead-capture starts with the answer that reaches the limit. */
function noteCount(workspaceId: string, monthId: number, answers: number): void {
  const e = cache.get(workspaceId);
  if (!e || !e.gate.on || e.gate.monthId !== monthId) return;
  e.answers = answers;
  if (answers >= e.limitAt && e.gate.availability === 'open') e.gate = { ...e.gate, availability: 'limited' };
}

/** The meter ask() calls after logging a counted answer; updates the cached count and flips to 'limited' at the limit. */
export function answerMeter(ctx: GateCtx, gate: Gate): AnswerMeter | undefined {
  if (!gate.on || gate.monthId === null) return undefined;
  const { workspaceId, monthId } = gate;
  return {
    monthId,
    async count(questionId: number): Promise<void> {
      let counted = false;
      try {
        const now = new Date();
        const first = await countAnswer(ctx.sql, workspaceId, monthId, now);
        if (first) {
          counted = true;
          noteCount(workspaceId, monthId, first.answers);
          return;
        }
        // The month has ended (a rollover the cache had not seen, or a plan change): count in the new month, and
        // move the question there so a later thumbs-down finds the month it was really counted in.
        invalidateGate(workspaceId);
        const fresh = await billingGate(ctx, workspaceId);
        if (!fresh.on || fresh.monthId === null) return;
        const again = await countAnswer(ctx.sql, workspaceId, fresh.monthId, now);
        if (!again) return;
        counted = true;
        await ctx.sql`UPDATE questions SET usage_month_id = ${fresh.monthId} WHERE id = ${questionId}`;
        noteCount(workspaceId, fresh.monthId, again.answers);
      } catch (err) {
        ctx.log.warn({ workspaceId, err: (err as Error).message }, 'billing meter failed');
      } finally {
        // Counted nowhere (paused meanwhile, or a database error): the question must not point at a month, or a later
        // "not helpful" would take off an answer that was never added.
        if (!counted) {
          await ctx.sql`UPDATE questions SET usage_month_id = NULL WHERE id = ${questionId}`.catch((err: Error) =>
            ctx.log.warn({ workspaceId, err: err.message }, 'billing meter could not clear the month of an uncounted answer'),
          );
        }
      }
    },
  };
}

export function invalidateGate(workspaceId: string): void {
  cache.delete(workspaceId);
}

/** Tests only. */
export function resetBillingCaches(): void {
  cache.clear();
}
