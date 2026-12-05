/** Stage 2: plan, pack and storage requests (spec §3.4, §6.7), in manual and razorpay mode. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runAdminCommand } from '../src/services/billing/admin';
import { mailRecorder, setBillingMode, setWorkspaceBilling, startHarness, type Account, type Harness } from './billing-helpers';

let h: Harness;
let mail: ReturnType<typeof mailRecorder>;
const DAY = 86400_000;

beforeAll(async () => {
  setBillingMode('manual');
  h = await startHarness();
  mail = mailRecorder();
});

afterAll(async () => {
  mail.stop();
  await h.close();
  setBillingMode('off');
});

beforeEach(() => {
  setBillingMode('manual');
  mail.sent.length = 0;
});

const ask = (who: Account, body: object) => h.call(who, 'POST', '/api/billing/requests', body);

async function paid(label: string): Promise<Account> {
  const t = await h.signup(label);
  await setWorkspaceBilling(h.ctx.sql, t.workspaceId, {
    plan: 'starter',
    billing_period: 'monthly',
    billing_status: 'active',
    period_start: new Date(Date.now() - 2 * DAY),
    period_end: new Date(Date.now() + 28 * DAY),
  });
  return t;
}

async function openRequests(workspaceId: string) {
  return h.ctx.sql<{ kind: string; plan: string | null; period: string | null; pack: string | null; note: string }[]>`
    SELECT kind, plan, period, pack, note FROM plan_requests WHERE workspace_id = ${workspaceId} AND status = 'open' ORDER BY id`;
}

describe('manual mode', () => {
  it('stores a plan request and emails the admin the set-plan line', async () => {
    const t = await h.signup('plan');
    const res = await ask(t, { kind: 'plan', plan: 'growth', period: 'quarterly', note: 'Invoice to our office, please.' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, request: { kind: 'plan', plan: 'growth', period: 'quarterly', pack: null } });
    expect(await openRequests(t.workspaceId)).toEqual([{ kind: 'plan', plan: 'growth', period: 'quarterly', pack: null, note: 'Invoice to our office, please.' }]);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.subject).toMatch(/^Plan request: /);
    expect(mail.sent[0]?.text).toContain(`sutra-billing set-plan ${t.workspaceId} growth quarterly`);
    expect(mail.sent[0]?.text).toContain('Growth, billed every 3 months: ₹');
    expect(mail.sent[0]?.text).toContain('Note: Invoice to our office, please.');
  });

  it('gives the renew line for the current plan and period', async () => {
    const t = await paid('renew');
    expect((await ask(t, { kind: 'plan', plan: 'starter', period: 'monthly' })).statusCode).toBe(200);
    expect(mail.sent[0]?.text).toContain(`sutra-billing renew ${t.workspaceId}`);
    expect(mail.sent[0]?.text).toContain('Note: none');
  });

  it('takes pack requests on a paid plan only, and storage requests with the add-storage line', async () => {
    const trial = await h.signup('pack-trial');
    const refused = await ask(trial, { kind: 'pack', pack: 'answers-1000' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe('needs_plan');

    const t = await paid('pack');
    expect((await ask(t, { kind: 'pack', pack: 'answers-5000' })).statusCode).toBe(200);
    expect(mail.sent.at(-1)?.text).toContain(`sutra-billing add-pack ${t.workspaceId} answers-5000`);
    expect((await ask(t, { kind: 'storage', pack: 'storage-10gb' })).statusCode).toBe(200);
    expect(mail.sent.at(-1)?.text).toMatch(new RegExp(`sutra-billing add-storage ${t.workspaceId} storage-10gb --until \\d{4}-\\d{2}-\\d{2}`));
  });

  it('refuses a note over 500 characters', async () => {
    const t = await h.signup('note');
    const res = await ask(t, { kind: 'plan', plan: 'growth', period: 'monthly', note: 'x'.repeat(501) });
    expect(res.statusCode).toBe(400);
    expect(mail.sent).toHaveLength(0);
  });
});

describe('razorpay mode', () => {
  it('takes plans over the auto-debit limit and storage; refuses what can be paid online', async () => {
    setBillingMode('razorpay');
    const t = await paid('rzp');
    const over = await ask(t, { kind: 'plan', plan: 'pro', period: 'quarterly' });
    expect(over.statusCode).toBe(200);
    expect(mail.sent.at(-1)?.text).toContain(`sutra-billing set-plan ${t.workspaceId} pro quarterly`);
    expect((await ask(t, { kind: 'storage', pack: 'storage-50gb' })).statusCode).toBe(200);

    const t2 = await paid('rzp-online');
    for (const body of [{ kind: 'plan', plan: 'starter', period: 'monthly' }, { kind: 'pack', pack: 'answers-1000' }]) {
      const res = await ask(t2, body);
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('not_manual');
    }
  });
});

describe('off mode, the CLI and the rate', () => {
  it('answers 404 when billing is off', async () => {
    setBillingMode('off');
    const t = await h.signup('off');
    const res = await ask(t, { kind: 'plan', plan: 'growth', period: 'monthly' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('billing_off');
  });

  it('lists the request in `billing requests`, and set-plan closes it', async () => {
    const t = await h.signup('cli');
    await ask(t, { kind: 'plan', plan: 'growth', period: 'monthly' });
    const listed = await runAdminCommand(h.ctx, ['requests']);
    expect(listed.lines.join('\n')).toContain(`billing set-plan ${t.workspaceId} growth monthly`);
    const applied = await runAdminCommand(h.ctx, ['set-plan', t.workspaceId, 'growth', 'monthly']);
    expect(applied.code).toBe(0);
    expect(await openRequests(t.workspaceId)).toEqual([]);
  });

  it('allows three requests a minute', async () => {
    const t = await paid('rate');
    for (let i = 0; i < 3; i++) expect((await ask(t, { kind: 'storage', pack: 'storage-10gb' })).statusCode).toBe(200);
    const fourth = await ask(t, { kind: 'storage', pack: 'storage-10gb' });
    expect(fourth.statusCode).toBe(429);
    expect(fourth.json().error.code).toBe('rate_limited');
  });
});
