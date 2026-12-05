/**
 * The limits other than answers (spec §1.9). Every function returns at once, without a query, when billing is off,
 * so off mode keeps today's behaviour exactly.
 */
import type { AnySql, Sql } from '@sutra/db';
import { ExtractError, LIMITS } from '@sutra/engine/extract/index';
import type { DocKind } from '@sutra/shared';
import type { AppContext } from '../../context';
import type { SessionUser } from '../../lib/auth';
import { prettyBytes } from '../../lib/bytes';
import { limits as rateLimits } from '../../lib/ratelimit';
import { isLoopbackDomain, normalizeDomain } from '../../lib/security';
import { HttpError } from '../../routes/util';
import { effectiveStatus, limitsFor, pagesForChars, playgroundDailyCap, type EffectiveLimits, type EffectiveStatus } from './limits';
import { billingMode, billingOn } from './mode';
import { istAt, istDateKey } from './periods';
import { assistantsUsed, loadBillingRow, pagesUsed, seatsUsed, storagePackBytes, storageUsedBytes, type BillingRow } from './state';

const PAUSED = 'Your workspace is paused, so you cannot add documents or assistants, or test in the playground. Choose a plan in Plan and billing to bring it back.';
const PLAN_FEATURE = 'The server API comes with the Pro and Business plans.';

function count(n: number): string {
  return n.toLocaleString('en-IN');
}

interface Resolved {
  row: BillingRow;
  eff: EffectiveStatus;
  limits: EffectiveLimits;
}

/** The workspace's billing row with its effective status and limits; null for an unknown workspace. */
async function resolve(sql: AnySql, workspaceId: string, now = new Date()): Promise<Resolved | null> {
  const row = await loadBillingRow(sql, workspaceId);
  if (!row) return null;
  const eff = effectiveStatus(row, now, billingMode() === 'razorpay' ? 'razorpay' : 'manual');
  return { row, eff, limits: limitsFor({ ...row, status: eff.status }) };
}

function pausedError(): HttpError {
  return new HttpError(402, PAUSED, 'paused');
}

/** 402 paused. The sample workspace is never paused. */
export async function assertNotPaused(ctx: Pick<AppContext, 'sql' | 'log'>, workspaceId: string): Promise<void> {
  if (!billingOn()) return;
  const r = await resolve(ctx.sql, workspaceId);
  if (r && !r.row.isSample && r.eff.status === 'paused') throw pausedError();
}

/** Takes pg_advisory_xact_lock(hashtext('bots:' || workspaceId)), then counts. Call it inside the transaction that
 *  inserts the bot, so two requests at once cannot both pass. */
export async function assertCanAddAssistant(tx: AnySql, workspaceId: string): Promise<void> {
  if (!billingOn()) return;
  await tx`SELECT pg_advisory_xact_lock(hashtext(${'bots:' + workspaceId}))`;
  const r = await resolve(tx, workspaceId);
  if (!r || r.row.isSample) return;
  if (r.eff.status === 'paused') throw pausedError();
  const n = r.limits.assistants;
  if ((await assistantsUsed(tx, workspaceId)) >= n) {
    throw new HttpError(403, `Your plan includes ${count(n)} ${n === 1 ? 'assistant' : 'assistants'}. Move to a bigger plan to add another.`, 'plan_limit');
  }
}

function pagesFullError(used: number, limit: number): HttpError {
  return new HttpError(413, `Your plan's text pages are full: ${count(used)} of ${count(limit)}. Remove a document, or move to a bigger plan to add more.`, 'pages_full');
}

/** Billing modes only (files.ts assertRoom delegates here, except for the sample): pages full → 413 pages_full;
 *  storage (kind ≠ url) → 413 quota against plan storage plus active storage packs. */
export async function assertPlanRoom(sql: Sql, workspaceId: string, bytes: number, kind: DocKind | null): Promise<void> {
  const r = await resolve(sql, workspaceId);
  if (!r || r.row.isSample) return;
  const pages = await pagesUsed(sql, workspaceId);
  if (pages >= r.limits.indexedPages) throw pagesFullError(pages, r.limits.indexedPages);
  // Web pages count as pages, not storage (plans.md §5).
  if (kind === 'url') return;
  const used = await storageUsedBytes(sql, workspaceId);
  const limit = r.limits.storageBytes + (await storagePackBytes(sql, workspaceId, new Date()));
  if (used + bytes > limit) {
    throw new HttpError(
      413,
      `Your file storage is full: ${prettyBytes(used)} of ${prettyBytes(limit)} used. Remove a document, use "Save space" on large PDFs, or add storage in Plan and billing.`,
      'quota',
    );
  }
}

/** Restoring a deleted document: 413 pages_full when its file's pages (unless another live document uses the file)
 *  would pass the limit. Otherwise delete, upload, restore within the undo window would pass it again and again. */
export async function assertRestoreRoom(sql: Sql, workspaceId: string, documentId: string): Promise<void> {
  if (!billingOn()) return;
  const r = await resolve(sql, workspaceId);
  if (!r || r.row.isSample) return;
  const [f] = await sql<{ file_id: string; pages: number; workspace_id: string | null; shared: boolean }[]>`
    SELECT f.id AS file_id, f.text_pages AS pages, f.workspace_id,
           EXISTS (SELECT 1 FROM documents o WHERE o.file_id = f.id AND o.deleted_at IS NULL AND o.id <> d.id) AS shared
    FROM documents d JOIN files f ON f.id = d.file_id
    WHERE d.id = ${documentId} AND d.workspace_id = ${workspaceId}`;
  // Library files never count, and a file another live document uses is counted already.
  if (!f || f.workspace_id === null || f.shared) return;
  const used = await pagesUsed(sql, workspaceId, f.file_id);
  if (used + f.pages > r.limits.indexedPages) throw pagesFullError(used, r.limits.indexedPages);
}

/** The largest file the workspace's plan takes; off mode and the sample: the engine's own limit. */
export async function maxFileBytesFor(sql: Sql, workspaceId: string): Promise<number> {
  if (!billingOn()) return LIMITS.maxFileBytes;
  const r = await resolve(sql, workspaceId);
  if (!r || r.row.isSample) return LIMITS.maxFileBytes;
  return Math.min(LIMITS.maxFileBytes, r.limits.maxFileBytes);
}

export function tooLargeError(size: number, limit: number): HttpError {
  return new HttpError(413, `This file is ${prettyBytes(size)}. Your plan takes files up to ${prettyBytes(limit)}.`, 'too_large');
}

/** 403 plan_limit. Built for the coming invites: nothing but sign-up adds members today. */
export async function assertSeat(sql: Sql, workspaceId: string): Promise<void> {
  if (!billingOn()) return;
  const r = await resolve(sql, workspaceId);
  if (!r || r.row.isSample) return;
  const n = r.limits.seats;
  if ((await seatsUsed(sql, workspaceId)) >= n) throw new HttpError(403, `Your plan includes ${count(n)} ${n === 1 ? 'seat' : 'seats'}.`, 'plan_limit');
}

/** Plans without the feature, the sample, and trials of workspaces created after switch-on → 403 plan_feature (§1.9). */
export async function assertServerApi(ctx: Pick<AppContext, 'sql' | 'log'>, workspaceId: string): Promise<void> {
  if (!billingOn()) return;
  const r = await resolve(ctx.sql, workspaceId);
  if (!r || !r.limits.serverApi) throw new HttpError(403, PLAN_FEATURE, 'plan_feature');
}

/** Billing modes: a demo session's (user.isSample) POST, PATCH, PUT or DELETE → 403 sample_read_only, except routes
 *  under /api/auth/ and POST /api/bots/:id/ask. Otherwise a visitor could use the sample as a free plan. No query. */
export function assertWritable(user: SessionUser | null, method: string, route: string | undefined): void {
  if (!billingOn() || !user?.isSample) return;
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return;
  if (route?.startsWith('/api/auth/')) return;
  if (m === 'POST' && route === '/api/bots/:id/ask') return;
  throw new HttpError(403, 'The sample workspace is read-only. Sign up free to try this with your own documents.', 'sample_read_only');
}

/** "*.www.shop.in" and "www.shop.in" compare as "shop.in". */
function bareHost(d: string): string {
  return normalizeDomain(d).replace(/^(\*\.)?(www\.)?/, '');
}

/** Allowed websites a trial may not take: 409 trial_used when one belongs to a workspace whose trial ended without a
 *  plan. Stops one shop from running on fresh trials for ever (there is no email verification). */
export async function assertTrialWebsites(sql: Sql, workspaceId: string, domains: string[]): Promise<void> {
  if (!billingOn()) return;
  const hosts = [...new Set(domains.filter((d) => !isLoopbackDomain(d)).map(bareHost).filter(Boolean))];
  if (!hosts.length) return;
  const r = await resolve(sql, workspaceId);
  if (!r || r.row.isSample || r.row.plan || r.eff.status !== 'trialing') return;
  const [hit] = await sql`
    SELECT 1 FROM bots b JOIN workspaces w ON w.id = b.workspace_id, unnest(b.allowed_domains) a
    WHERE w.id <> ${workspaceId} AND NOT w.is_sample AND w.plan IS NULL AND w.trial_ends_at <= now()
      AND regexp_replace(lower(a), '^(\\*\\.)?(www\\.)?', '') = ANY(${hosts}::text[])
    LIMIT 1`;
  if (hit) throw new HttpError(409, 'This website has already had a free trial. Choose a plan in Plan and billing to add it.', 'trial_used');
}

/** Playground answers are never counted, so they are limited instead: limits.playground per workspace, then the
 *  daily cap from 00:00 IST → 429. The sample: no limit (it answers only from its own documents). */
export async function assertPlaygroundRoom(ctx: Pick<AppContext, 'sql' | 'log'>, workspaceId: string, now: Date): Promise<void> {
  if (!billingOn()) return;
  const r = await resolve(ctx.sql, workspaceId, now);
  if (!r || r.row.isSample) return;
  const wait = rateLimits.playground.take(`ws:${workspaceId}`);
  if (wait > 0) throw new HttpError(429, `You are testing very quickly. Try again in ${wait} seconds.`, 'rate_limited');
  const cap = playgroundDailyCap(r.limits);
  const [c] = await ctx.sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM questions q JOIN bots b ON b.id = q.bot_id
    WHERE b.workspace_id = ${workspaceId} AND q.channel = 'playground' AND q.created_at >= ${istAt(istDateKey(now), 0)}`;
  if ((c?.n ?? 0) >= cap) {
    throw new HttpError(429, `You have used today's ${count(cap)} playground answers. You can test again after midnight, India time.`, 'rate_limited');
  }
}

export interface PagesBudget {
  other: number;
  limit: number;
  workspaceId: string;
}

/** Null: off, exempt, library. */
export async function pagesBudget(sql: Sql, workspaceId: string | null, fileId: string): Promise<PagesBudget | null> {
  if (!billingOn() || !workspaceId) return null;
  const r = await resolve(sql, workspaceId);
  if (!r || r.row.isSample) return null;
  return { other: await pagesUsed(sql, workspaceId, fileId), limit: r.limits.indexedPages, workspaceId };
}

/** other + pagesForChars(chars) > limit */
export function pagesExceeded(b: PagesBudget, charsSoFar: number): boolean {
  return b.other + pagesForChars(charsSoFar) > b.limit;
}

/** A read that would pass the plan's text pages; its message is shown on the failed document. */
export class PagesLimitError extends ExtractError {}

export function pagesLimitError(limit: number): PagesLimitError {
  return new PagesLimitError(
    'pages limit',
    `This document would take your plan past its ${count(limit)} text pages, so it was not added. Remove a document or move to a bigger plan, then upload it again.`,
  );
}
