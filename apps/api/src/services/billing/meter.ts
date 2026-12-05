/** Counting answers and OCR pages, answer packs, and refunds for "not helpful" (spec §1.1, §1.5). */
import type { Sql, TxSql } from '@sutra/db';
import { sha256Buf } from '../../lib/security';
import { limitsFor, effectiveStatus } from './limits';
import { billingMode, billingOn } from './mode';
import { currentMonth } from './months';
import { loadBillingRow } from './state';
import { invalidateGate } from './gate';

const DAY_MS = 86_400_000;

/** +1 answer on an open, unexpired month; debits packs when past `included`. Null if the month has ended (caller re-resolves). */
export async function countAnswer(sql: Sql, workspaceId: string, monthId: number, now: Date): Promise<{ answers: number } | null> {
  const [r] = await sql<{ answers: number; included: number; packs_debited: number; packs_left: number }[]>`
    UPDATE usage_months SET answers = answers + 1
    WHERE id = ${monthId} AND closed_at IS NULL AND ends_at > ${now}
    RETURNING answers, allowance + carried AS included, packs_debited,
      (SELECT coalesce(sum(p.answers - p.used), 0)::int FROM answer_packs p
       WHERE p.workspace_id = ${workspaceId} AND p.expires_at > ${now}) AS packs_left`;
  if (!r) return null;
  // In grace after the packs are used up, nothing more happens.
  if (r.answers > r.included + r.packs_debited && r.packs_left > 0) await settlePacks(sql, workspaceId, monthId, now);
  return { answers: r.answers };
}

/** Makes packs_debited equal min(max(0, answers − included), packs_debited + packs left): debits oldest-first, or
 *  credits newest-first; moves only the difference. The month is locked before the packs, always, so two answers
 *  crossing `included` at once cannot both debit. */
export async function settlePacks(sql: Sql, workspaceId: string, monthId: number, now: Date): Promise<void> {
  await sql.begin(async (tx: TxSql) => {
    const [m] = await tx<{ answers: number; included: number; packs_debited: number }[]>`
      SELECT answers, allowance + carried AS included, packs_debited FROM usage_months
      WHERE id = ${monthId} AND closed_at IS NULL FOR UPDATE`;
    if (!m) return;
    const packs = await tx<{ id: number; answers: number; used: number }[]>`
      SELECT id, answers, used FROM answer_packs WHERE workspace_id = ${workspaceId} AND expires_at > ${now}
      ORDER BY purchased_at, id FOR UPDATE`;
    const left = packs.reduce((n, p) => n + (p.answers - p.used), 0);
    const target = Math.min(Math.max(0, m.answers - m.included), m.packs_debited + left);
    if (target === m.packs_debited) return;
    if (target > m.packs_debited) {
      let debit = target - m.packs_debited;
      for (const p of packs) {
        if (debit <= 0) break;
        const take = Math.min(debit, p.answers - p.used);
        if (take <= 0) continue;
        await tx`UPDATE answer_packs SET used = used + ${take} WHERE id = ${p.id}`;
        debit -= take;
      }
    } else {
      let credit = m.packs_debited - target;
      for (const p of [...packs].reverse()) {
        if (credit <= 0) break;
        const give = Math.min(credit, p.used);
        if (give <= 0) continue;
        await tx`UPDATE answer_packs SET used = used - ${give} WHERE id = ${p.id}`;
        credit -= give;
      }
    }
    await tx`UPDATE usage_months SET packs_debited = ${target} WHERE id = ${monthId}`;
  });
}

/** The /v1/feedback update in billing modes: stores the vote, and moves the count only as §1.1 rule 5 allows. One
 *  transaction holds the question row from the read to the flag change, so two votes at once (a double click) cannot
 *  both see the old flag and move the month twice. */
export async function adjustForFeedback(
  sql: Sql,
  q: { questionId: number; botId: string; value: 1 | -1 | 0 },
  from: { viaSecretKey: boolean; visitor: string | null },
  now: Date,
): Promise<void> {
  const moved = await sql.begin(async (tx: TxSql) => {
    const [old] = await tx<{ usage_month_id: number | null; refunded: boolean; created_at: Date; visitor_hash: Buffer | null }[]>`
      SELECT q.usage_month_id, q.refunded, q.created_at, c.visitor_hash
      FROM questions q LEFT JOIN conversations c ON c.id = q.conversation_id
      WHERE q.id = ${q.questionId} AND q.bot_id = ${q.botId} FOR UPDATE OF q`;
    if (!old) return null;
    await tx`UPDATE questions SET feedback = ${q.value === 0 ? null : q.value}, feedback_at = now() WHERE id = ${q.questionId}`;
    if (old.usage_month_id === null) return null;
    const sameVisitor = !!from.visitor && !!old.visitor_hash && sha256Buf(`${q.botId}:${from.visitor}`).equals(old.visitor_hash);
    const asker = !from.viaSecretKey && sameVisitor;
    // A refund is kept unless the asking visitor changes the vote to helpful or clears it; votes from anyone else, a
    // secret key, or a repeat "not helpful" move nothing either way.
    const want = old.refunded ? !(asker && q.value !== -1) : q.value === -1 && asker && now.getTime() - old.created_at.getTime() < DAY_MS;
    if (want === old.refunded) return null;
    const monthId = old.usage_month_id;
    const [month] = want
      ? await tx<{ workspace_id: string }[]>`
          UPDATE usage_months SET answers = answers - 1, refunds = refunds + 1
          WHERE id = ${monthId} AND closed_at IS NULL AND answers > 0 AND refunds < greatest(10, (answers + refunds) / 10)
          RETURNING workspace_id`
      : await tx<{ workspace_id: string }[]>`
          UPDATE usage_months SET answers = answers + 1, refunds = greatest(refunds - 1, 0)
          WHERE id = ${monthId} AND closed_at IS NULL RETURNING workspace_id`;
    if (!month) return null;
    await tx`UPDATE questions SET refunded = ${want} WHERE id = ${q.questionId}`;
    return { workspaceId: month.workspace_id, monthId };
  });
  if (!moved) return;
  await settlePacks(sql, moved.workspaceId, moved.monthId, now);
  invalidateGate(moved.workspaceId);
}

/** The month OCR pages count against, or null when they are not counted (off, the sample, the library, paused). */
async function ocrMonth(sql: Sql, workspaceId: string | null, now: Date): Promise<{ id: number; used: number; limit: number } | null> {
  if (!billingOn() || !workspaceId) return null;
  const row = await loadBillingRow(sql, workspaceId);
  if (!row || row.isSample) return null;
  const mode = billingMode() === 'razorpay' ? 'razorpay' : 'manual';
  const month = await currentMonth(sql, row, now, mode);
  if (!month) return null;
  const limits = limitsFor({ ...row, status: effectiveStatus(row, now, mode).status });
  return { id: month.id, used: month.ocrPages, limit: limits.ocrPages };
}

/** False when off, exempt or a library file. */
export async function ocrOverAllowance(sql: Sql, workspaceId: string | null, now: Date): Promise<boolean> {
  const m = await ocrMonth(sql, workspaceId, now);
  return !!m && m.used >= m.limit;
}

/** No-op when off, exempt or a library file. */
export async function countOcrPage(sql: Sql, workspaceId: string | null, now: Date): Promise<void> {
  const m = await ocrMonth(sql, workspaceId, now);
  if (m) await sql`UPDATE usage_months SET ocr_pages = ocr_pages + 1 WHERE id = ${m.id}`;
}

/** The CLI's "credit": takes answers off the current month (bot spikes), never below 0. Returns the new count. The
 *  month is rolled over first, so a credit given just after a month ended lowers the new month, not the ended one. */
export async function creditAnswers(sql: Sql, workspaceId: string, n: number, now: Date): Promise<number> {
  const row = await loadBillingRow(sql, workspaceId);
  const current = row ? await currentMonth(sql, row, now, billingMode() === 'razorpay' ? 'razorpay' : 'manual') : null;
  if (!current) throw new Error('This workspace has no open usage month.');
  const [m] = await sql<{ id: number; answers: number }[]>`
    UPDATE usage_months SET answers = greatest(answers - ${n}, 0) WHERE id = ${current.id} RETURNING id, answers`;
  if (!m) throw new Error('This workspace has no open usage month.');
  await settlePacks(sql, workspaceId, m.id, now);
  invalidateGate(workspaceId);
  return m.answers;
}
