/** The operator's commands (runAdminCommand and runRetentionCommand), without spawning a process. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { originalKey } from '@sutra/storage';
import { runAdminCommand } from '../src/services/billing/admin';
import { currentMonth } from '../src/services/billing/months';
import { addDaysToKey, addMonthsIST, istAt, istDateKey } from '../src/services/billing/periods';
import { loadBillingRow } from '../src/services/billing/state';
import { runRetentionCommand } from '../src/services/billing/retention';
import { RUN } from './helpers';
import { istDate, setBillingMode, setMonthAnswers, setWorkspaceBilling, startHarness, type Harness } from './billing-helpers';

let h: Harness;

beforeAll(async () => {
  setBillingMode('manual');
  h = await startHarness();
});

afterAll(async () => {
  setBillingMode('off');
  if (h) await h.close();
});

const run = (...argv: string[]) => runAdminCommand(h.ctx, argv);

async function ws(id: string): Promise<{ plan: string | null; billing_status: string; billing_period: string | null; period_start: Date | null; period_end: Date | null }> {
  const [w] = await h.ctx.sql<{ plan: string | null; billing_status: string; billing_period: string | null; period_start: Date | null; period_end: Date | null }[]>`
    SELECT plan, billing_status, billing_period, period_start, period_end FROM workspaces WHERE id = ${id}`;
  return w!;
}

describe('set-plan and renew', () => {
  it('starts a plan with the right dates and marks requests done', async () => {
    const a = await h.signup('aplan');
    await h.ctx.sql`INSERT INTO plan_requests (workspace_id, kind, plan, period) VALUES (${a.workspaceId}, 'plan', 'starter', 'quarterly')`;
    const out = await run('set-plan', a.email, 'starter', 'quarterly', '--from', '2026-12-05');
    expect(out.code, out.lines.join('\n')).toBe(0);
    expect(out.lines.at(-1)).toBe('The change reaches the API within 30 seconds.');
    const w = await ws(a.workspaceId);
    expect(w).toMatchObject({ plan: 'starter', billing_status: 'active', billing_period: 'quarterly' });
    expect(w.period_start?.getTime()).toBe(istDate('2026-12-05T00:00').getTime());
    expect(w.period_end?.getTime()).toBe(istDate('2027-03-05T00:00').getTime());
    const [r] = await h.ctx.sql<{ status: string }[]>`SELECT status FROM plan_requests WHERE workspace_id = ${a.workspaceId}`;
    expect(r?.status).toBe('done');
    // A start in the future is refused; a time of day is read in IST.
    expect((await run('set-plan', a.workspaceId, 'growth', 'monthly', '--from', '2099-01-01')).code).toBe(1);
    expect((await run('set-plan', a.workspaceId, 'growth', 'monthly', '--from', '2026-12-01T14:30', '--until', '2027-01-10')).code).toBe(0);
    const w2 = await ws(a.workspaceId);
    expect(w2.period_start?.getTime()).toBe(istDate('2026-12-01T14:30').getTime());
    expect(w2.period_end?.getTime()).toBe(istDate('2027-01-11T00:00').getTime());
  });

  it('renews from the old end without moving the anchor or the month', async () => {
    const a = await h.signup('arenew');
    await run('set-plan', a.workspaceId, 'starter', 'monthly');
    const before = await ws(a.workspaceId);
    await h.call(a, 'GET', '/api/billing');
    const [m1] = await h.ctx.sql<{ id: number }[]>`SELECT id FROM usage_months WHERE workspace_id = ${a.workspaceId} AND closed_at IS NULL`;
    expect((await run('renew', a.workspaceId)).code).toBe(0);
    const after = await ws(a.workspaceId);
    expect(after.period_start?.getTime()).toBe(before.period_start?.getTime());
    expect(after.period_end?.getTime()).toBe(addMonthsIST(before.period_end!, 1).getTime());
    const [m2] = await h.ctx.sql<{ id: number }[]>`SELECT id FROM usage_months WHERE workspace_id = ${a.workspaceId} AND closed_at IS NULL`;
    expect(m2?.id).toBe(m1?.id);
    expect((await run('renew', a.workspaceId, '--periods', '13')).code).toBe(1);
    await run('pause', a.workspaceId);
    expect((await run('renew', a.workspaceId)).lines.join(' ')).toContain('Use set-plan');
  });

  it('refuses the sample, a trial renewal and a live subscription without --force', async () => {
    const s = await h.signup('asample');
    await setWorkspaceBilling(h.ctx.sql, s.workspaceId, { is_sample: true });
    expect((await run('set-plan', s.workspaceId, 'starter', 'monthly')).code).toBe(1);
    const t = await h.signup('atrial');
    expect((await run('renew', t.workspaceId)).code).toBe(1);
    setBillingMode('razorpay');
    await h.ctx.sql`
      INSERT INTO billing_subscriptions (workspace_id, account_mode, provider_subscription_id, provider_plan_id, plan, period, amount_paise, role, status)
      VALUES (${t.workspaceId}, 'test', ${`sub_test_${RUN}`}, 'plan_test', 'starter', 'monthly', 99900, 'current', 'active')`;
    expect((await run('set-plan', t.workspaceId, 'starter', 'monthly')).lines.join(' ')).toContain('Razorpay subscription');
    expect((await run('set-plan', t.workspaceId, 'starter', 'monthly', '--force')).code).toBe(0);
    setBillingMode('manual');
  });
});

describe('late renewals', () => {
  // A month-long starter period that ended two days ago at 00:00 IST, unpaid, with 1,000 of 3,000 answers used.
  const start = istAt(addDaysToKey(istDateKey(addMonthsIST(istAt(istDateKey(new Date()), 0), -1)), -2), 0);
  const end = addMonthsIST(start, 1);
  async function lapsed(label: string): Promise<string> {
    const a = await h.signup(label);
    await run('set-plan', a.workspaceId, 'starter', 'monthly');
    await setMonthAnswers(h.ctx.sql, a.workspaceId, 1000);
    await h.ctx.sql`UPDATE workspaces SET period_start = ${start}, period_end = ${end} WHERE id = ${a.workspaceId}`;
    await h.ctx.sql`UPDATE usage_months SET starts_at = ${start}, ends_at = ${end} WHERE workspace_id = ${a.workspaceId} AND closed_at IS NULL`;
    // Past due, answers count in a stub month that starts at the old end.
    const stub = await currentMonth(h.ctx.sql, (await loadBillingRow(h.ctx.sql, a.workspaceId))!, new Date(), 'manual');
    expect(stub).toMatchObject({ carried: 2000 });
    expect(stub?.startsAt.getTime()).toBe(end.getTime());
    return a.workspaceId;
  }
  const open = async (id: string) =>
    (await h.ctx.sql<{ starts_at: Date; ends_at: Date; carried: number }[]>`
      SELECT starts_at, ends_at, carried FROM usage_months WHERE workspace_id = ${id} AND closed_at IS NULL`)[0];

  it('renew carries the unused allowance once, into the month that starts at the old end', async () => {
    const id = await lapsed('alate');
    expect((await run('renew', id)).code).toBe(0);
    const m = await open(id);
    expect(m?.starts_at.getTime()).toBe(end.getTime());
    expect(m?.ends_at.getTime()).toBe(addMonthsIST(end, 1).getTime());
    expect(m?.carried).toBe(2000);
    expect((await ws(id)).period_end?.getTime()).toBe(addMonthsIST(end, 1).getTime());
  });

  it('a late set-plan from the old end carries nothing, even on the same plan', async () => {
    const id = await lapsed('alateplan');
    expect((await run('set-plan', id, 'starter', 'monthly', '--from', istDateKey(end))).code).toBe(0);
    const m = await open(id);
    expect(m?.starts_at.getTime()).toBe(end.getTime());
    expect(m?.carried).toBe(0);
  });
});

describe('packs, trials and counts', () => {
  it('adds packs on a plan only, and storage packs change the limit', async () => {
    const a = await h.signup('apack');
    expect((await run('add-pack', a.workspaceId, 'answers-1000')).lines.join(' ')).toContain('Packs need a paid plan.');
    await run('set-plan', a.workspaceId, 'starter', 'monthly');
    expect((await run('add-pack', a.workspaceId, 'answers-1000', '--note', 'paid by UPI')).code).toBe(0);
    const [p] = await h.ctx.sql<{ purchased_at: Date; expires_at: Date }[]>`SELECT purchased_at, expires_at FROM answer_packs WHERE workspace_id = ${a.workspaceId}`;
    expect(p!.expires_at.getTime()).toBe(addMonthsIST(p!.purchased_at, 12).getTime());
    expect((await run('add-storage', a.workspaceId, 'storage-10gb', '--until', '2099-01-01')).code).toBe(0);
    const limit = async () => (await h.call(a, 'GET', '/api/billing')).json<{ usage: { storage: { limit: number } } }>().usage.storage.limit;
    expect(await limit()).toBe(11 * 1024 ** 3);
    const [sp] = await h.ctx.sql<{ id: number }[]>`SELECT id FROM storage_packs WHERE workspace_id = ${a.workspaceId}`;
    expect((await run('end-storage', a.workspaceId, String(sp!.id))).code).toBe(0);
    expect(await limit()).toBe(1024 ** 3);
  });

  it('credits and sets answers, and set-used moves the trial in and out of lead-capture', async () => {
    const a = await h.signup('acount');
    const host = `acount-${RUN}.example`;
    const bot = await h.newBot(a, 'Count shop', [host]);
    await h.call(a, 'GET', '/api/billing');
    await setMonthAnswers(h.ctx.sql, a.workspaceId, 5);
    expect((await run('credit', a.workspaceId, '10')).lines[0]).toBe('Answers this month: 0.');
    expect((await run('set-used', a.workspaceId, '500')).lines[0]).toContain('taking messages');
    const ask = async () => (await h.publicAsk(bot.publishableKey, `https://${host}`, 'anything')).json<{ availability: string }>().availability;
    expect(await ask()).toBe('limited');
    await run('set-used', a.workspaceId, '0');
    expect(await ask()).toBe('open');
    const show = await run('show', a.workspaceId);
    expect(show.lines.join('\n')).toMatch(/Answers: .* of 500/);
    expect(show.lines.join('\n')).toContain('Text pages:');
  });

  it('extends trials, resumes only a running period, and resolves references', async () => {
    const a = await h.signup('aext');
    await setWorkspaceBilling(h.ctx.sql, a.workspaceId, { billing_status: 'paused', pause_reason: 'trial_ended', paused_at: new Date() });
    expect((await run('resume', a.workspaceId)).lines.join(' ')).toContain('Use set-plan or extend-trial.');
    const out = await run('extend-trial', '--all', '--days', '14');
    expect(out.code).toBe(0);
    expect((await ws(a.workspaceId)).billing_status).toBe('trialing');
    expect((await run('extend-trial', a.workspaceId, '--days', '91')).code).toBe(1);
    const b = await h.signup('aname1');
    const c = await h.signup('aname2');
    const name = `__test__ same-name ${RUN}`;
    await h.ctx.sql`UPDATE workspaces SET name = ${name} WHERE id IN (${b.workspaceId}, ${c.workspaceId})`;
    const amb = await run('show', name);
    expect(amb.code).toBe(1);
    expect(amb.lines[0]).toContain('matches 2 workspaces');
    expect((await run('show', b.email)).lines[0]).toContain(b.workspaceId);
  });
});

describe('lists', () => {
  it('lists workspaces by status, the server API users and open requests with the command to apply', async () => {
    const a = await h.signup('alist');
    const t = await h.signup('alisttrial');
    await run('set-plan', a.workspaceId, 'growth', 'monthly');
    const all = await run('list');
    expect(all.code).toBe(0);
    const line = all.lines.find((l) => l.includes(a.workspaceId)) ?? '';
    expect(line).toMatch(/growth +monthly +active/);
    expect(all.lines.find((l) => l.includes(t.workspaceId))).toMatch(/trial +- +trialing/);
    const trials = (await run('list', '--status', 'trialing')).lines;
    expect(trials.some((l) => l.includes(t.workspaceId))).toBe(true);
    expect(trials.some((l) => l.includes(a.workspaceId))).toBe(false);

    await h.ctx.sql`
      INSERT INTO secret_keys (workspace_id, prefix, key_hash, last_used_at)
      VALUES (${t.workspaceId}, 'made-up', ${Buffer.from(`made-up-${RUN}-${t.workspaceId}`)}, now() - interval '2 days')`;
    const api = (await run('list', '--api')).lines.find((l) => l.includes(`__test__ alisttrial ${RUN}`)) ?? '';
    expect(api).toMatch(/loses the server API on|no server API on this plan/);

    await h.ctx.sql`INSERT INTO plan_requests (workspace_id, kind, plan, period, note) VALUES (${a.workspaceId}, 'plan', 'growth', 'monthly', 'Please renew')`;
    await h.ctx.sql`INSERT INTO plan_requests (workspace_id, kind, pack) VALUES (${a.workspaceId}, 'pack', 'answers-1000')`;
    await h.ctx.sql`INSERT INTO plan_requests (workspace_id, kind, plan, period) VALUES (${t.workspaceId}, 'plan', 'starter', 'annual')`;
    const reqs = (await run('requests')).lines;
    expect(reqs.some((l) => l.includes('(note: Please renew)'))).toBe(true);
    expect(reqs).toContain(`  apply: billing renew ${a.workspaceId}`);
    expect(reqs).toContain(`  apply: billing add-pack ${a.workspaceId} answers-1000`);
    expect(reqs).toContain(`  apply: billing set-plan ${t.workspaceId} starter annual`);
  });
});

describe('whole seconds', () => {
  it('stores set-plan periods in whole seconds, as Razorpay times are', async () => {
    const a = await h.signup('asecs');
    expect((await run('set-plan', a.workspaceId, 'starter', 'monthly')).code).toBe(0);
    const w = await ws(a.workspaceId);
    expect(w.period_start!.getTime() % 1000).toBe(0);
    expect(w.period_end!.getTime() % 1000).toBe(0);
  });
});

describe('trials paused and extended', () => {
  it('resumes a trial the admin paused, reopening its month with its answers', async () => {
    const a = await h.signup('apausetrial');
    await h.call(a, 'GET', '/api/billing');
    await setMonthAnswers(h.ctx.sql, a.workspaceId, 42);
    const [before] = await h.ctx.sql<{ id: number }[]>`SELECT id FROM usage_months WHERE workspace_id = ${a.workspaceId} AND closed_at IS NULL`;
    expect((await run('pause', a.workspaceId)).code).toBe(0);
    expect((await ws(a.workspaceId)).billing_status).toBe('paused');
    const out = await run('resume', a.workspaceId);
    expect(out.code, out.lines.join('\n')).toBe(0);
    expect((await ws(a.workspaceId)).billing_status).toBe('trialing');
    const [after] = await h.ctx.sql<{ id: number; answers: number }[]>`SELECT id, answers FROM usage_months WHERE workspace_id = ${a.workspaceId} AND closed_at IS NULL`;
    expect(after).toEqual({ id: before!.id, answers: 42 });
  });

  it('adds days to a trial and never shortens it', async () => {
    const a = await h.signup('anoshorten');
    const twelve = new Date(Date.now() + 12 * 86_400_000);
    await setWorkspaceBilling(h.ctx.sql, a.workspaceId, { trial_ends_at: twelve });
    expect((await run('extend-trial', a.workspaceId, '--days', '7')).code).toBe(0);
    const [w] = await h.ctx.sql<{ trial_ends_at: Date }[]>`SELECT trial_ends_at FROM workspaces WHERE id = ${a.workspaceId}`;
    expect(w!.trial_ends_at.getTime()).toBe(twelve.getTime() + 7 * 86_400_000);
  });
});

describe('billing-retention', () => {
  it('refuses to delete a workspace Razorpay may still charge', async () => {
    const io = { isTTY: false, ask: async () => '' };
    const a = await h.signup('aretsub');
    await setWorkspaceBilling(h.ctx.sql, a.workspaceId, { billing_status: 'paused', pause_reason: 'payment', paused_at: new Date(), delete_after: new Date(Date.now() - 1000) });
    await h.ctx.sql`
      INSERT INTO billing_subscriptions (workspace_id, account_mode, provider_subscription_id, provider_plan_id, plan, period, amount_paise, role, status)
      VALUES (${a.workspaceId}, 'test', ${`sub_test_ret_${RUN}`}, 'plan_test', 'starter', 'monthly', 99900, 'current', 'halted')`;
    const out = await runRetentionCommand(h.ctx, ['delete', a.workspaceId, '--confirm', a.workspaceId], io);
    expect(out.code).toBe(1);
    expect(out.lines[0]).toContain('may still charge');
    const [left] = await h.ctx.sql`SELECT 1 FROM workspaces WHERE id = ${a.workspaceId}`;
    expect(left).toBeDefined();
  });

  it('reports as a dry run and deletes only with the right confirmation', async () => {
    const io = { isTTY: false, ask: async () => '' };
    const report = await runRetentionCommand(h.ctx, ['report'], io);
    expect(report.lines.at(-1)).toBe('Dry run: nothing was deleted.');
    const a = await h.signup('aret');
    const bot = await h.newBot(a, 'Retention shop');
    expect((await h.upload(a, bot.id, 'keep.txt', 'Some words to store.')).statusCode).toBe(200);
    const [f] = await h.ctx.sql<{ storage_key: string }[]>`SELECT storage_key FROM files WHERE workspace_id = ${a.workspaceId}`;
    expect(f?.storage_key).toBe(originalKey(a.workspaceId, f!.storage_key.split('/').pop()!));
    expect((await runRetentionCommand(h.ctx, ['delete', a.workspaceId, '--confirm', a.workspaceId], io)).lines[0]).toBe('This workspace is not paused.');
    await setWorkspaceBilling(h.ctx.sql, a.workspaceId, { billing_status: 'paused', paused_at: new Date(), delete_after: new Date(Date.now() + 86_400_000) });
    expect((await runRetentionCommand(h.ctx, ['delete', a.workspaceId, '--confirm', a.workspaceId], io)).lines[0]).toContain('Not due until');
    await setWorkspaceBilling(h.ctx.sql, a.workspaceId, { delete_after: new Date(Date.now() - 1000) });
    expect((await runRetentionCommand(h.ctx, ['delete', a.workspaceId], io)).code).toBe(1);
    expect((await runRetentionCommand(h.ctx, ['delete', a.workspaceId, '--confirm', 'wrong'], io)).lines[0]).toBe('Not deleted: the confirmation did not match.');
    const done = await runRetentionCommand(h.ctx, ['delete', a.workspaceId, '--confirm', a.workspaceId], io);
    expect(done.code, done.lines.join('\n')).toBe(0);
    const [left] = await h.ctx.sql`SELECT 1 FROM workspaces WHERE id = ${a.workspaceId}`;
    expect(left).toBeUndefined();
    const [user] = await h.ctx.sql`SELECT 1 FROM users WHERE lower(email) = lower(${a.email})`;
    expect(user).toBeUndefined();
    expect(await h.ctx.store.head(f!.storage_key)).toBeNull();
  });
});
