/**
 * Paused workspaces past their 60 days: reported, and deleted only one at a time after the workspace id is typed.
 * Nothing is ever deleted automatically (spec §1.14).
 */
import type { PauseReason } from '@sutra/shared';
import type { Sql, TxSql } from '@sutra/db';
import { deletePrefix } from '@sutra/storage';
import type { AppContext } from '../../context';
import { prettyBytes } from '../../lib/bytes';
import { addDays, formatDateIST } from './periods';

export interface RetentionRow {
  id: string;
  name: string;
  ownerEmail: string | null;
  pausedAt: Date;
  reason: PauseReason | null;
  deleteAfter: Date;
  documents: number;
  fileBytes: number;
  leads: number;
}

/** soon: due within 30 days. */
export async function retentionReport(sql: Sql, now: Date): Promise<{ due: RetentionRow[]; soon: RetentionRow[] }> {
  const rows = await sql<{
    id: string; name: string; owner_email: string | null; paused_at: Date; pause_reason: PauseReason | null; delete_after: Date;
    documents: number; file_bytes: number; leads: number;
  }[]>`
    SELECT w.id, w.name, w.paused_at, w.pause_reason, w.delete_after,
      (SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = w.id AND m.role = 'owner' ORDER BY m.created_at LIMIT 1) AS owner_email,
      (SELECT count(*)::int FROM documents d WHERE d.workspace_id = w.id AND d.deleted_at IS NULL) AS documents,
      (SELECT coalesce(sum(f.stored_bytes + f.thumb_bytes), 0)::bigint FROM files f WHERE f.workspace_id = w.id) AS file_bytes,
      (SELECT count(*)::int FROM leads l WHERE l.workspace_id = w.id) AS leads
    FROM workspaces w
    WHERE NOT w.is_sample AND w.billing_status = 'paused' AND w.paused_at IS NOT NULL AND w.delete_after IS NOT NULL
      AND w.delete_after <= ${addDays(now, 30)}
    ORDER BY w.delete_after`;
  const out = rows.map((r) => ({
    id: r.id,
    name: r.name,
    ownerEmail: r.owner_email,
    pausedAt: r.paused_at,
    reason: r.pause_reason,
    deleteAfter: r.delete_after,
    documents: r.documents,
    fileBytes: Number(r.file_bytes),
    leads: r.leads,
  }));
  return { due: out.filter((r) => r.deleteAfter.getTime() <= now.getTime()), soon: out.filter((r) => r.deleteAfter.getTime() > now.getTime()) };
}

/** A refusal with a message for the operator. */
export class RetentionError extends Error {}

export async function deleteWorkspaceData(
  ctx: AppContext,
  workspaceId: string,
  opts: { confirm: string; now: Date },
): Promise<{ documents: number; bytes: number; users: number }> {
  const { sql, store, log } = ctx;
  const [w] = await sql<{ name: string; is_sample: boolean; billing_status: string; delete_after: Date | null }[]>`
    SELECT name, is_sample, billing_status, delete_after FROM workspaces WHERE id = ${workspaceId}`;
  if (!w) throw new RetentionError('That workspace was not found.');
  if (w.is_sample) throw new RetentionError('The sample workspace is never deleted this way.');
  if (w.billing_status !== 'paused') throw new RetentionError('This workspace is not paused.');
  if (!w.delete_after || w.delete_after.getTime() > opts.now.getTime()) {
    throw new RetentionError(`Not due until ${w.delete_after ? formatDateIST(w.delete_after) : 'it is paused'}.`);
  }
  if (opts.confirm !== workspaceId) throw new RetentionError('Not deleted: the confirmation did not match.');
  // A subscription Razorpay may still charge would be deleted with the workspace, and nothing could cancel it then.
  const [live] = await sql<{ provider_subscription_id: string }[]>`
    SELECT provider_subscription_id FROM billing_subscriptions
    WHERE workspace_id = ${workspaceId}
      AND ((role IN ('next', 'current') AND status NOT IN ('cancelled', 'completed', 'expired'))
        OR (role = 'ended' AND status NOT IN ('cancelled', 'completed', 'expired') AND cancel_requested_at IS NULL))
    LIMIT 1`;
  if (live) {
    throw new RetentionError(
      `Not deleted: Razorpay subscription ${live.provider_subscription_id} may still charge. Cancel it in the Razorpay Dashboard, or run: sutra-razorpay sync ${workspaceId}`,
    );
  }

  // 1. Collect before anything is deleted. Files are found by workspace, never through documents: library
  //    documents point at shared files every workspace uses.
  const files = await sql<{ storage_key: string | null; thumb_key: string | null; bytes: number }[]>`
    SELECT storage_key, thumb_key, (stored_bytes + thumb_bytes)::bigint AS bytes FROM files WHERE workspace_id = ${workspaceId}`;
  const uploads = await sql<{ tmp_key: string; s3_upload_id: string }[]>`
    SELECT tmp_key, s3_upload_id FROM uploads WHERE workspace_id = ${workspaceId} AND s3_upload_id IS NOT NULL`;
  const members = (await sql<{ user_id: string }[]>`SELECT user_id FROM memberships WHERE workspace_id = ${workspaceId}`).map((m) => m.user_id);
  const [docs] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM documents WHERE workspace_id = ${workspaceId}`;

  // 2. The database first, so a failure part-way never leaves a resumable workspace whose originals are gone.
  const users = await sql.begin(async (tx: TxSql) => {
    // The checks again, at the moment of deleting: a payment may have brought the workspace back meanwhile.
    const gone = await tx`
      DELETE FROM workspaces WHERE id = ${workspaceId} AND billing_status = 'paused' AND NOT is_sample AND delete_after <= ${opts.now}
      RETURNING id`;
    if (!gone.length) throw new RetentionError('Not deleted: the workspace is no longer paused and due.');
    const users = await tx`
      DELETE FROM users u WHERE u.id = ANY(${members}::uuid[]) AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id)`;
    return users.count;
  });

  // 3. Best effort after the commit; housekeeping removes anything left behind after a day.
  const safe = (key: string | null): key is string => !!key && !key.startsWith('library/') && !key.startsWith('thumbs/library/');
  for (const u of uploads) await store.abortMultipart(u.tmp_key, u.s3_upload_id).catch((err: Error) => log.warn({ err: err.message }, 'abort upload failed'));
  for (const f of files) {
    for (const key of [f.storage_key, f.thumb_key].filter(safe)) {
      await store.delete(key).catch((err: Error) => log.warn({ err: err.message }, 'object delete failed'));
    }
  }
  for (const prefix of [`ws/${workspaceId}/`, `thumbs/${workspaceId}/`, `uploads/${workspaceId}/`]) {
    await deletePrefix(store, prefix).catch((err: Error) => log.warn({ err: err.message, prefix }, 'prefix delete failed'));
  }
  return { documents: docs?.n ?? 0, bytes: files.reduce((n, f) => n + Number(f.bytes), 0), users };
}

function rowLine(r: RetentionRow): string {
  return `  ${r.name} (${r.id})  owner ${r.ownerEmail ?? '-'}  paused ${formatDateIST(r.pausedAt)} (${r.reason ?? '-'})  delete after ${formatDateIST(r.deleteAfter)}  ${r.documents} documents, ${prettyBytes(r.fileBytes)}, ${r.leads} leads`;
}

export async function runRetentionCommand(
  ctx: AppContext,
  argv: string[],
  io: { isTTY: boolean; ask(prompt: string): Promise<string> },
  now = new Date(),
): Promise<{ code: number; lines: string[] }> {
  const [cmd = 'report', ...rest] = argv;
  if (cmd === 'report') {
    const { due, soon } = await retentionReport(ctx.sql, now);
    return {
      code: 0,
      lines: [
        due.length ? 'Past their 60 days:' : 'Nothing is past its 60 days.',
        ...due.map(rowLine),
        soon.length ? 'Due within 30 days:' : 'Nothing is due within 30 days.',
        ...soon.map(rowLine),
        'Dry run: nothing was deleted.',
      ],
    };
  }
  if (cmd !== 'delete') return { code: 1, lines: [`Unknown command "${cmd}".`, 'billing-retention [report]', 'billing-retention delete <workspace id> [--confirm <workspace id>]'] };
  const id = rest[0];
  if (!id || id.startsWith('--')) return { code: 1, lines: ['Give the workspace id to delete.'] };
  const i = rest.indexOf('--confirm');
  let confirm = i >= 0 ? (rest[i + 1] ?? '') : '';
  const [w] = await ctx.sql<{ name: string }[]>`SELECT name FROM workspaces WHERE id = ${/^[0-9a-f-]{36}$/i.test(id) ? id : '00000000-0000-0000-0000-000000000000'}`;
  if (!w) return { code: 1, lines: ['That workspace was not found.'] };
  if (i < 0) {
    if (!io.isTTY) return { code: 1, lines: ['Not deleted: without a terminal, pass --confirm <workspace id>.'] };
    confirm = (await io.ask(`Type the workspace id to delete "${w.name}" and everything in it: `)).trim();
  }
  try {
    const out = await deleteWorkspaceData(ctx, id, { confirm, now });
    return { code: 0, lines: [`Deleted "${w.name}": ${out.documents} documents, ${prettyBytes(out.bytes)} of files, ${out.users} ${out.users === 1 ? 'user' : 'users'} with no other workspace.`] };
  } catch (err) {
    if (err instanceof RetentionError) return { code: 1, lines: [err.message] };
    throw err;
  }
}
