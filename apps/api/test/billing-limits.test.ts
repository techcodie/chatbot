/**
 * Plans enforced (BILLING_MODE manual) through the app: counting answers, refunds for "not helpful", packs, the
 * gate's boundary, lead-capture, the trial, pausing, storage, pages, file size, assistants, the server API, the
 * sample workspace, the playground and trial websites.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetBillingCaches } from '../src/services/billing/gate';
import { runBillingTick } from '../src/services/billing/tick';
import { runAdminCommand } from '../src/services/billing/admin';
import { RUN, nextIp } from './helpers';
import { setBillingMode, setMonthAnswers, setSwitchedOnAt, setWorkspaceBilling, startHarness, type Account, type Harness } from './billing-helpers';

let h: Harness;

interface AskOut {
  id: string | null;
  confidence: string;
  message: string;
  cards: { kind: string }[];
  suggestions: string[];
  handoff: boolean;
  availability?: string;
}

beforeAll(async () => {
  setBillingMode('manual');
  h = await startHarness();
});

afterAll(async () => {
  setBillingMode('off');
  if (h) await h.close();
});

beforeEach(() => resetBillingCaches());

let n = 0;
async function shop(label: string): Promise<{ who: Account; bot: { id: string; publishableKey: string }; origin: string; host: string }> {
  const who = await h.signup(`${label}${n++}`);
  const host = `${label}-${n}-${RUN}.example`;
  const bot = await h.newBot(who, `Shop ${label}`, [host]);
  return { who, bot, origin: `https://${host}`, host };
}

async function month(workspaceId: string): Promise<{ id: number; answers: number; refunds: number; packs_debited: number } | undefined> {
  const [m] = await h.ctx.sql<{ id: number; answers: number; refunds: number; packs_debited: number }[]>`
    SELECT id, answers, refunds, packs_debited FROM usage_months WHERE workspace_id = ${workspaceId} AND closed_at IS NULL`;
  return m;
}

describe('counting answers', () => {
  it('counts sourced answers once and nothing else', async () => {
    const s = await shop('count');
    await h.addFaq(s.who, s.bot.id, 'Do you deliver to Pune?', 'Yes, within two days.');
    const faq = await h.publicAsk(s.bot.publishableKey, s.origin, 'Do you deliver to Pune?');
    expect(faq.statusCode, faq.body).toBe(200);
    expect(faq.json<AskOut>().availability).toBe('open');
    expect((await month(s.who.workspaceId))?.answers).toBe(1);
    const none = await h.publicAsk(s.bot.publishableKey, s.origin, 'zxqv blorp frangible');
    expect(none.json<AskOut>().confidence).toBe('none');
    expect((await month(s.who.workspaceId))?.answers).toBe(1);
    // The preview header is not trusted in billing modes: counted like any widget request.
    await h.publicAsk(s.bot.publishableKey, s.origin, 'Do you deliver to Pune?', { 'x-sutra-channel': 'preview' });
    expect((await month(s.who.workspaceId))?.answers).toBe(2);
    // The playground is limited instead, never counted.
    const play = await h.call(s.who, 'POST', `/api/bots/${s.bot.id}/ask`, { question: 'Do you deliver to Pune?' });
    expect(play.statusCode, play.body).toBe(200);
    expect((await month(s.who.workspaceId))?.answers).toBe(2);
    const rows = await h.ctx.sql<{ outcome: string; channel: string; usage_month_id: number | null }[]>`
      SELECT outcome, channel, usage_month_id FROM questions WHERE bot_id = ${s.bot.id} ORDER BY id`;
    expect(rows.map((r) => [r.outcome, r.channel, r.usage_month_id !== null])).toEqual([
      ['faq', 'widget', true],
      ['none', 'widget', false],
      ['faq', 'widget', true],
      ['faq', 'playground', false],
    ]);
  });

  it('refunds "not helpful" only from the visitor who asked, and puts it back', async () => {
    const s = await shop('refund');
    await h.addFaq(s.who, s.bot.id, 'What are your hours?', 'Ten to seven, every day.');
    const visitor = { 'x-sutra-visitor': `visitor-${RUN}-aaaaaaaa` };
    const asked = (await h.publicAsk(s.bot.publishableKey, s.origin, 'What are your hours?', visitor)).json<AskOut>();
    const vote = (value: number, headers: Record<string, string>) =>
      h.app.inject({ method: 'POST', url: '/v1/feedback', payload: { questionId: asked.id, value }, headers: { 'x-sutra-key': s.bot.publishableKey, origin: s.origin, ...headers }, remoteAddress: nextIp() });
    expect((await month(s.who.workspaceId))?.answers).toBe(1);
    expect((await vote(-1, { 'x-sutra-visitor': `someone-else-${RUN}-bbbbbbbb` })).statusCode).toBe(200);
    expect((await month(s.who.workspaceId))?.answers).toBe(1);
    expect((await vote(-1, {})).statusCode).toBe(200);
    expect((await month(s.who.workspaceId))?.answers).toBe(1);
    await vote(-1, visitor);
    expect(await month(s.who.workspaceId)).toMatchObject({ answers: 0, refunds: 1 });
    await vote(1, visitor);
    expect(await month(s.who.workspaceId)).toMatchObject({ answers: 1, refunds: 0 });
    await vote(-1, visitor);
    await vote(0, visitor);
    expect(await month(s.who.workspaceId)).toMatchObject({ answers: 1, refunds: 0 });
    // A vote on an answer over 24 hours old is stored but refunds nothing.
    await h.ctx.sql`UPDATE questions SET created_at = now() - interval '25 hours' WHERE id = ${Number(asked.id)}`;
    await vote(-1, visitor);
    expect(await month(s.who.workspaceId)).toMatchObject({ answers: 1, refunds: 0 });
    const [q] = await h.ctx.sql<{ feedback: number }[]>`SELECT feedback FROM questions WHERE id = ${Number(asked.id)}`;
    expect(q?.feedback).toBe(-1);
  });
});

describe('refunds under pressure', () => {
  it('moves the month once for two votes at once, and keeps a refund against other voters', async () => {
    const s = await shop('refund2');
    await h.addFaq(s.who, s.bot.id, 'Do you ship abroad?', 'Only within India.');
    const visitor = { 'x-sutra-visitor': `visitor-${RUN}-cccccccc` };
    const asked = (await h.publicAsk(s.bot.publishableKey, s.origin, 'Do you ship abroad?', visitor)).json<AskOut>();
    const vote = (value: number, headers: Record<string, string>) =>
      h.app.inject({ method: 'POST', url: '/v1/feedback', payload: { questionId: asked.id, value }, headers: { 'x-sutra-key': s.bot.publishableKey, origin: s.origin, ...headers }, remoteAddress: nextIp() });
    expect((await month(s.who.workspaceId))?.answers).toBe(1);
    await Promise.all([vote(-1, visitor), vote(-1, visitor)]);
    expect(await month(s.who.workspaceId)).toMatchObject({ answers: 0, refunds: 1 });
    // Votes from anyone but the asking visitor leave the refund alone, whatever they say.
    await vote(-1, { 'x-sutra-visitor': `someone-else-${RUN}-dddddddd` });
    await vote(1, { 'x-sutra-visitor': `someone-else-${RUN}-dddddddd` });
    await vote(0, {});
    expect(await month(s.who.workspaceId)).toMatchObject({ answers: 0, refunds: 1 });
    // A repeat "not helpful" a day later keeps it too.
    await h.ctx.sql`UPDATE questions SET created_at = now() - interval '25 hours' WHERE id = ${Number(asked.id)}`;
    await vote(-1, visitor);
    expect(await month(s.who.workspaceId)).toMatchObject({ answers: 0, refunds: 1 });
    await Promise.all([vote(1, visitor), vote(1, visitor)]);
    expect(await month(s.who.workspaceId)).toMatchObject({ answers: 1, refunds: 0 });
  });
});

describe('the limit', () => {
  it('answers up to the limit, then takes messages without counting', async () => {
    const s = await shop('gate');
    await h.addFaq(s.who, s.bot.id, 'Can I return an outfit?', 'Within seven days, unworn.');
    await h.addFaq(s.who, s.bot.id, 'Do you alter sizes?', 'Yes, free of charge.');
    await h.publicAsk(s.bot.publishableKey, s.origin, 'Can I return an outfit?');
    await setMonthAnswers(h.ctx.sql, s.who.workspaceId, 499);
    const last = await h.publicAsk(s.bot.publishableKey, s.origin, 'Can I return an outfit?');
    expect(last.json<AskOut>().availability).toBe('open');
    expect((await month(s.who.workspaceId))?.answers).toBe(500);
    // The trial has no grace: lead-capture starts at exactly 500, at once (the cached gate is updated in place).
    const limited = (await h.publicAsk(s.bot.publishableKey, s.origin, 'what fabrics do you stock')).json<AskOut>();
    expect(limited).toMatchObject({ availability: 'limited', handoff: true, confidence: 'none', cards: [] });
    expect(limited.suggestions.length).toBeGreaterThan(0);
    expect(limited.message).toContain('Pick a common question below');
    // An exact FAQ question (other case and punctuation) is still answered, logged and never counted.
    const exact = (await h.publicAsk(s.bot.publishableKey, s.origin, 'can i RETURN an outfit')).json<AskOut>();
    expect(exact.availability).toBe('limited');
    expect(exact.cards.map((c) => c.kind)).toEqual(['faq']);
    expect((await month(s.who.workspaceId))?.answers).toBe(500);
    const [logged] = await h.ctx.sql<{ outcome: string; usage_month_id: number | null }[]>`
      SELECT outcome, usage_month_id FROM questions WHERE bot_id = ${s.bot.id} ORDER BY id DESC LIMIT 1`;
    expect(logged).toMatchObject({ outcome: 'faq', usage_month_id: null });
    const sugg = await h.app.inject({ method: 'GET', url: '/v1/suggest?q=can%20i%20ret', headers: { 'x-sutra-key': s.bot.publishableKey, origin: s.origin } });
    expect(sugg.json<{ items: string[] }>().items).toEqual(['Can I return an outfit?']);
    const config = await h.app.inject({ method: 'GET', url: '/v1/widget/config', headers: { 'x-sutra-key': s.bot.publishableKey, origin: s.origin } });
    expect(config.json<{ availability: string; suggestions: string[] }>()).toMatchObject({ availability: 'limited' });
    // "Leave your question" files a lead and an unanswered question, even with contact switched off.
    const lead = await h.app.inject({
      method: 'POST',
      url: '/v1/leads',
      payload: { name: 'Asha', email: 'asha@example.test', consent: true, question: 'Do you rent lehengas?' },
      headers: { 'x-sutra-key': s.bot.publishableKey, origin: s.origin },
      remoteAddress: nextIp(),
    });
    expect(lead.statusCode, lead.body).toBe(200);
    const [l] = await h.ctx.sql<{ outcome: string }[]>`
      SELECT q.outcome FROM leads l JOIN questions q ON q.id = l.question_id WHERE l.bot_id = ${s.bot.id}`;
    expect(l?.outcome).toBe('none');
  });

  it('debits answer packs oldest first and raises the limit', async () => {
    const s = await shop('packs');
    await h.addFaq(s.who, s.bot.id, 'Is parking free?', 'Yes, behind the shop.');
    expect((await runAdminCommand(h.ctx, ['set-plan', s.who.workspaceId, 'starter', 'monthly'])).code).toBe(0);
    await h.ctx.sql`
      INSERT INTO answer_packs (workspace_id, pack, answers, purchased_at, expires_at, source) VALUES
        (${s.who.workspaceId}, 'answers-1000', 1000, now() - interval '2 days', now() + interval '300 days', 'admin'),
        (${s.who.workspaceId}, 'answers-5000', 5000, now() - interval '1 day', now() + interval '300 days', 'admin'),
        (${s.who.workspaceId}, 'answers-1000', 1000, now() - interval '400 days', now() - interval '1 day', 'admin')`;
    await setMonthAnswers(h.ctx.sql, s.who.workspaceId, 3000);
    await h.publicAsk(s.bot.publishableKey, s.origin, 'Is parking free?');
    const packs = await h.ctx.sql<{ answers: number; used: number }[]>`SELECT answers, used FROM answer_packs WHERE workspace_id = ${s.who.workspaceId} ORDER BY purchased_at`;
    expect(packs.map((p) => p.used)).toEqual([0, 1, 0]);
    expect((await month(s.who.workspaceId))?.packs_debited).toBe(1);
    const billing = (await h.call(s.who, 'GET', '/api/billing')).json<{ usage: { answers: { paid: number; limitAt: number } } }>();
    expect(billing.usage.answers.paid).toBe(3000 + 6000);
    expect(billing.usage.answers.limitAt).toBe(9000 + 750);
  });
});

describe('the gate between months', () => {
  it('stops serving a cached "limited" once its month has ended', async () => {
    const s = await shop('rollgate');
    await h.addFaq(s.who, s.bot.id, 'Do you alter outfits?', 'Yes, within two days.');
    await runAdminCommand(h.ctx, ['set-plan', s.who.workspaceId, 'starter', 'quarterly']);
    const ask = async () => (await h.publicAsk(s.bot.publishableKey, s.origin, 'Do you alter outfits?')).json<AskOut>();
    await ask();
    const old = await month(s.who.workspaceId);
    // The month now ends in a moment, and is used up to where lead-capture starts.
    const { addMonthsIST } = await import('../src/services/billing/periods');
    const endsAt = new Date(Math.floor((Date.now() + 2500) / 1000) * 1000);
    const start = addMonthsIST(endsAt, -1);
    await h.ctx.sql`UPDATE workspaces SET period_start = ${start}, period_end = ${addMonthsIST(start, 3)} WHERE id = ${s.who.workspaceId}`;
    await h.ctx.sql`UPDATE usage_months SET starts_at = ${start}, ends_at = ${endsAt}, answers = 3750 WHERE id = ${old!.id}`;
    resetBillingCaches();
    expect((await ask()).availability).toBe('limited');
    await new Promise((r) => setTimeout(r, Math.max(0, endsAt.getTime() - Date.now()) + 300));
    // Well inside the cache's 30 seconds: the new month is served at once.
    expect((await ask()).availability).toBe('open');
    const fresh = await month(s.who.workspaceId);
    expect(fresh?.id).not.toBe(old?.id);
    expect(fresh?.answers).toBe(1);
  });

  it('counts in the new month when the cached gate still holds the old one, and refunds there', async () => {
    const s = await shop('stale');
    await h.addFaq(s.who, s.bot.id, 'Do you sell or rent?', 'Both.');
    await runAdminCommand(h.ctx, ['set-plan', s.who.workspaceId, 'starter', 'monthly']);
    const visitor = { 'x-sutra-visitor': `visitor-${RUN}-stalegate` };
    await h.publicAsk(s.bot.publishableKey, s.origin, 'Do you sell or rent?', visitor);
    const old = await month(s.who.workspaceId);
    // The month ran out while the gate was cached: move the period a month back.
    const { addMonthsIST } = await import('../src/services/billing/periods');
    await h.ctx.sql`UPDATE workspaces SET period_start = period_start - interval '1 month' WHERE id = ${s.who.workspaceId}`;
    const [w] = await h.ctx.sql<{ period_start: Date }[]>`SELECT period_start FROM workspaces WHERE id = ${s.who.workspaceId}`;
    await h.ctx.sql`UPDATE usage_months SET starts_at = ${w!.period_start}, ends_at = ${addMonthsIST(w!.period_start, 1)} WHERE id = ${old!.id}`;
    const asked = (await h.publicAsk(s.bot.publishableKey, s.origin, 'Do you sell or rent?', visitor)).json<AskOut>();
    const fresh = await month(s.who.workspaceId);
    expect(fresh?.id).not.toBe(old?.id);
    expect(fresh?.answers).toBe(1);
    const [q] = await h.ctx.sql<{ usage_month_id: number }[]>`SELECT usage_month_id FROM questions WHERE id = ${Number(asked.id)}`;
    expect(q?.usage_month_id).toBe(fresh?.id);
    await h.app.inject({ method: 'POST', url: '/v1/feedback', payload: { questionId: asked.id, value: -1 }, headers: { 'x-sutra-key': s.bot.publishableKey, origin: s.origin, ...visitor }, remoteAddress: nextIp() });
    expect(await month(s.who.workspaceId)).toMatchObject({ answers: 0, refunds: 1 });
  });

  it('shows grace with its count, names the MAIL_FROM address, and rate-limits feedback', async () => {
    const s = await shop('grace');
    await runAdminCommand(h.ctx, ['set-plan', s.who.workspaceId, 'starter', 'monthly']);
    await setMonthAnswers(h.ctx.sql, s.who.workspaceId, 3100);
    const { config } = await import('../src/config');
    const saved = config.billing.adminEmail;
    config.billing.adminEmail = 'owner-inbox@example.test';
    try {
      const b = (await h.call(s.who, 'GET', '/api/billing')).json<{ availability: string; alerts: { kind: string; count: number | null }[]; contactEmail: string }>();
      expect(b.availability).toBe('open');
      expect(b.alerts.find((a) => a.kind === 'answers_grace')?.count).toBe(3750 - 3100);
      expect(b.contactEmail).not.toBe('owner-inbox@example.test');
      expect(config.mailFrom).toContain(b.contactEmail);
    } finally {
      config.billing.adminEmail = saved;
    }
    const ip = nextIp();
    const codes: number[] = [];
    for (let i = 0; i < 31; i++) {
      codes.push((await h.app.inject({ method: 'POST', url: '/v1/feedback', payload: { questionId: '1', value: 1 }, headers: { 'x-sutra-key': s.bot.publishableKey, origin: s.origin }, remoteAddress: ip })).statusCode);
    }
    expect(codes.at(-1)).toBe(429);
  });

  it("allows the plan's seats and no more", async () => {
    const s = await shop('seats');
    await runAdminCommand(h.ctx, ['set-plan', s.who.workspaceId, 'starter', 'monthly']);
    const { assertSeat } = await import('../src/services/billing/enforce');
    await expect(assertSeat(h.ctx.sql, s.who.workspaceId)).resolves.toBeUndefined();
    const [u] = await h.ctx.sql<{ id: string }[]>`INSERT INTO users (email, password_hash) VALUES (${`__test__seat-${RUN}@example.test`}, 'x') RETURNING id`;
    await h.ctx.sql`INSERT INTO memberships (user_id, workspace_id) VALUES (${u!.id}, ${s.who.workspaceId})`;
    await expect(assertSeat(h.ctx.sql, s.who.workspaceId)).rejects.toMatchObject({ code: 'plan_limit' });
    await h.ctx.sql`DELETE FROM users WHERE id = ${u!.id}`;
  });
});

describe('answer packs at the edges', () => {
  it('two answers at once take the last pack answer once; grace after that; a thumbs-down credits the newest pack', async () => {
    const s = await shop('packedge');
    await h.addFaq(s.who, s.bot.id, 'Do you clean outfits?', 'Yes, after every rental.');
    await runAdminCommand(h.ctx, ['set-plan', s.who.workspaceId, 'starter', 'monthly']);
    await h.ctx.sql`
      INSERT INTO answer_packs (workspace_id, pack, answers, used, purchased_at, expires_at, source)
      VALUES (${s.who.workspaceId}, 'answers-1000', 1000, 999, now() - interval '1 day', now() + interval '300 days', 'admin')`;
    await setMonthAnswers(h.ctx.sql, s.who.workspaceId, 3000);
    const visitor = { 'x-sutra-visitor': `visitor-${RUN}-packedge` };
    const replies = await Promise.all([
      h.publicAsk(s.bot.publishableKey, s.origin, 'Do you clean outfits?', visitor),
      h.publicAsk(s.bot.publishableKey, s.origin, 'Do you clean outfits?', visitor),
    ]);
    expect(replies.map((r) => r.statusCode)).toEqual([200, 200]);
    const m = await month(s.who.workspaceId);
    expect(m).toMatchObject({ answers: 3002, packs_debited: 1 });
    const [p] = await h.ctx.sql<{ used: number; answers: number }[]>`SELECT used, answers FROM answer_packs WHERE workspace_id = ${s.who.workspaceId}`;
    expect(p?.used).toBe(p?.answers);
    // In grace now: answers go on without errors, and paid does not move.
    const third = await h.publicAsk(s.bot.publishableKey, s.origin, 'Do you clean outfits?', visitor);
    expect(third.json<AskOut>().availability).toBe('open');
    const billing = (await h.call(s.who, 'GET', '/api/billing')).json<{ usage: { answers: { paid: number } } }>();
    expect(billing.usage.answers.paid).toBe(3001);
    // Three thumbs-down: the first two only take answers out of grace; the third brings answers below
    // included + packs, so the newest pack gets its answer back. A repeated vote changes nothing.
    const ids = (await h.ctx.sql<{ id: number }[]>`SELECT id FROM questions WHERE bot_id = ${s.bot.id} ORDER BY id DESC LIMIT 3`).map((r) => String(r.id));
    const vote = (id: string) =>
      h.app.inject({ method: 'POST', url: '/v1/feedback', payload: { questionId: id, value: -1 }, headers: { 'x-sutra-key': s.bot.publishableKey, origin: s.origin, ...visitor }, remoteAddress: nextIp() });
    await vote(ids[0]!);
    expect(await month(s.who.workspaceId)).toMatchObject({ answers: 3002, packs_debited: 1 });
    await vote(ids[1]!);
    await vote(ids[1]!);
    expect(await month(s.who.workspaceId)).toMatchObject({ answers: 3001, packs_debited: 1 });
    await vote(ids[2]!);
    expect(await month(s.who.workspaceId)).toMatchObject({ answers: 3000, packs_debited: 0 });
    const [credited] = await h.ctx.sql<{ used: number }[]>`SELECT used FROM answer_packs WHERE workspace_id = ${s.who.workspaceId}`;
    expect(credited?.used).toBe(999);
  });
});

describe('refund limits', () => {
  it('refunds at most 10 a month below 100 answers, and moves nothing once the month has closed', async () => {
    const s = await shop('refcap');
    await h.addFaq(s.who, s.bot.id, 'Do you deliver?', 'Yes, across the city.');
    const visitor = { 'x-sutra-visitor': `visitor-${RUN}-refcap` };
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push((await h.publicAsk(s.bot.publishableKey, s.origin, 'Do you deliver?', visitor)).json<AskOut>().id!);
    expect((await month(s.who.workspaceId))?.answers).toBe(12);
    const vote = (id: string, value: number) =>
      h.app.inject({ method: 'POST', url: '/v1/feedback', payload: { questionId: id, value }, headers: { 'x-sutra-key': s.bot.publishableKey, origin: s.origin, ...visitor }, remoteAddress: nextIp() });
    for (const id of ids.slice(0, 11)) expect((await vote(id, -1)).statusCode).toBe(200);
    expect(await month(s.who.workspaceId)).toMatchObject({ answers: 2, refunds: 10 });
    const flags = async (id: string) =>
      (await h.ctx.sql<{ feedback: number | null; refunded: boolean }[]>`SELECT feedback, refunded FROM questions WHERE id = ${Number(id)}`)[0];
    // The 11th thumbs-down is kept as feedback but refunds nothing.
    expect(await flags(ids[10]!)).toMatchObject({ feedback: -1, refunded: false });
    await vote(ids[0]!, 1);
    const open = await month(s.who.workspaceId);
    expect(open).toMatchObject({ answers: 3, refunds: 9 });
    // After the month closes, votes are still stored, but neither a refund nor taking one back moves its counts.
    await h.ctx.sql`UPDATE usage_months SET closed_at = now() WHERE id = ${open!.id}`;
    await vote(ids[11]!, -1);
    await vote(ids[1]!, 1);
    const [after] = await h.ctx.sql<{ answers: number; refunds: number }[]>`SELECT answers, refunds FROM usage_months WHERE id = ${open!.id}`;
    expect(after).toMatchObject({ answers: 3, refunds: 9 });
    expect(await flags(ids[11]!)).toMatchObject({ feedback: -1, refunded: false });
    expect(await flags(ids[1]!)).toMatchObject({ feedback: 1, refunded: true });
  });
});

describe('reply shape', () => {
  it("open, limited and paused replies carry today's keys plus availability", async () => {
    const keys = ['availability', 'cached', 'cards', 'confidence', 'didYouMean', 'followUpOf', 'handoff', 'id', 'message', 'ms', 'suggestions'];
    const s = await shop('shape');
    await h.addFaq(s.who, s.bot.id, 'Do you alter outfits?', 'Yes, in two days.');
    const ask = async (q: string) => (await h.publicAsk(s.bot.publishableKey, s.origin, q)).json<Record<string, unknown>>();
    const open = await ask('Do you alter outfits?');
    expect(open.availability).toBe('open');
    expect(Object.keys(open).sort()).toEqual(keys);
    await setMonthAnswers(h.ctx.sql, s.who.workspaceId, 500);
    resetBillingCaches();
    const limited = await ask('Something nobody has asked');
    expect(limited.availability).toBe('limited');
    expect(Object.keys(limited).sort()).toEqual(keys);
    await setWorkspaceBilling(h.ctx.sql, s.who.workspaceId, { trial_ends_at: new Date(Date.now() - 60_000) });
    const paused = await ask('Do you alter outfits?');
    expect(paused.availability).toBe('paused');
    expect(Object.keys(paused).sort()).toEqual(keys);
  });
});

describe('a trial that has ended', () => {
  it('pauses visitors and new work, keeps reads, and the tick deletes nothing', async () => {
    const s = await shop('paused');
    await h.addFaq(s.who, s.bot.id, 'Where are you?', 'MG Road, Bengaluru.');
    await setWorkspaceBilling(h.ctx.sql, s.who.workspaceId, { trial_ends_at: new Date(Date.now() - 60_000) });
    const ask = (await h.publicAsk(s.bot.publishableKey, s.origin, 'Where are you?')).json<AskOut>();
    expect(ask).toMatchObject({ availability: 'paused', cards: [], suggestions: [] });
    const sugg = await h.app.inject({ method: 'GET', url: '/v1/suggest?q=where%20are', headers: { 'x-sutra-key': s.bot.publishableKey, origin: s.origin } });
    expect(sugg.json<{ items: string[] }>().items).toEqual([]);
    const up = await h.upload(s.who, s.bot.id, 'notes.txt', 'Some text about the shop.');
    expect(up.statusCode).toBe(402);
    expect(up.json<{ error: { code: string } }>().error.code).toBe('paused');
    expect((await h.call(s.who, 'POST', '/api/bots', { name: 'Another' })).statusCode).toBe(402);
    expect((await h.call(s.who, 'POST', `/api/bots/${s.bot.id}/ask`, { question: 'Where are you?' })).statusCode).toBe(402);
    expect((await h.call(s.who, 'POST', `/api/bots/${s.bot.id}/uploads`, { filename: 'a.pdf', size: 1000 })).statusCode).toBe(402);
    const tr = await h.app.inject({ method: 'POST', url: '/v1/transcribe', payload: Buffer.alloc(3200), headers: { 'x-sutra-key': s.bot.publishableKey, origin: s.origin, 'content-type': 'application/octet-stream' } });
    expect(tr.statusCode).toBe(200);
    expect(tr.json()).toEqual({ text: '', availability: 'paused' });
    expect((await h.call(s.who, 'GET', `/api/bots/${s.bot.id}/documents`)).statusCode).toBe(200);
    expect((await h.call(s.who, 'PATCH', `/api/bots/${s.bot.id}`, { name: 'Renamed' })).statusCode).toBe(200);
    expect((await h.call(s.who, 'GET', '/api/export')).statusCode).toBe(200);
    await runBillingTick(h.ctx);
    const [w] = await h.ctx.sql<{ billing_status: string; pause_reason: string; paused_at: Date; delete_after: Date }[]>`
      SELECT billing_status, pause_reason, paused_at, delete_after FROM workspaces WHERE id = ${s.who.workspaceId}`;
    expect(w).toMatchObject({ billing_status: 'paused', pause_reason: 'trial_ended' });
    expect(w!.delete_after.getTime() - w!.paused_at.getTime()).toBe(60 * 86_400_000);
    const [faqs] = await h.ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM faqs WHERE bot_id = ${s.bot.id}`;
    expect(faqs?.n).toBe(1);
  });
});

describe('storage, pages and file size', () => {
  it('ignores the old quota and refuses at the plan limit', async () => {
    const s = await shop('storage');
    await h.ctx.sql`UPDATE workspaces SET storage_quota_bytes = 10 WHERE id = ${s.who.workspaceId}`;
    const ok = await h.upload(s.who, s.bot.id, 'small.txt', 'A small file about opening hours and returns.');
    expect(ok.statusCode, ok.body).toBe(200);
    await h.ctx.sql`UPDATE files SET stored_bytes = 1073741824 WHERE workspace_id = ${s.who.workspaceId}`;
    const full = await h.upload(s.who, s.bot.id, 'more.txt', 'Another file about the shop and its sizes.');
    expect(full.statusCode).toBe(413);
    expect(full.json<{ error: { code: string } }>().error.code).toBe('quota');
    await runAdminCommand(h.ctx, ['set-plan', s.who.workspaceId, 'starter', 'monthly']);
    await runAdminCommand(h.ctx, ['add-storage', s.who.workspaceId, 'storage-10gb', '--until', '2099-01-01']);
    resetBillingCaches();
    expect((await h.upload(s.who, s.bot.id, 'more.txt', 'Another file about the shop and its sizes.')).statusCode).toBe(200);
  });

  it('refuses uploads when the text pages are full, and files over the plan size', async () => {
    const s = await shop('pages');
    const ok = await h.upload(s.who, s.bot.id, 'first.txt', 'The first file of the shop.');
    expect(ok.statusCode).toBe(200);
    await h.ctx.sql`UPDATE files SET text_chars = 500 * 3000 WHERE workspace_id = ${s.who.workspaceId}`;
    const full = await h.upload(s.who, s.bot.id, 'second.txt', 'The second file of the shop.');
    expect(full.statusCode).toBe(413);
    expect(full.json<{ error: { code: string } }>().error.code).toBe('pages_full');
    const big = await h.call(s.who, 'POST', `/api/bots/${s.bot.id}/uploads`, { filename: 'big.pdf', size: 150 * 1024 * 1024 });
    expect(big.statusCode).toBe(413);
    expect(big.json<{ error: { code: string } }>().error.code).toBe('too_large');
    await runAdminCommand(h.ctx, ['set-plan', s.who.workspaceId, 'growth', 'monthly']);
    const growth = await h.call(s.who, 'POST', `/api/bots/${s.bot.id}/uploads`, { filename: 'big.pdf', size: 150 * 1024 * 1024 });
    expect(growth.statusCode, growth.body).toBe(200);
  });
});

describe('text pages while reading', () => {
  it('stops a read past the limit, cleans it up, and reads it again once pages are free', async () => {
    const s = await shop('readpages');
    const first = await h.upload(s.who, s.bot.id, 'first.txt', 'The first file of the shop.');
    expect(first.statusCode).toBe(200);
    // 499 of the trial's 500 pages are used, so a file of 4,000 characters (2 pages) does not fit.
    await h.ctx.sql`UPDATE files SET text_chars = 499 * 3000 WHERE workspace_id = ${s.who.workspaceId}`;
    const words = Array.from({ length: 700 }, (_, i) => `word${i}`).join(' ').slice(0, 4000);
    const up = await h.upload(s.who, s.bot.id, 'second.txt', words);
    expect(up.statusCode, up.body).toBe(200);
    const fileId = up.json<{ document: { fileId: string } }>().document.fileId;
    expect(await h.read(fileId)).toBe('done');
    const [f] = await h.ctx.sql<{ status: string; error: string; meta: { pagesLimit?: boolean }; checkpoint: unknown }[]>`
      SELECT status, error, meta, checkpoint FROM files WHERE id = ${fileId}`;
    expect(f).toMatchObject({ status: 'failed', checkpoint: null });
    expect(f?.meta.pagesLimit).toBe(true);
    expect(f?.error).toContain('would take your plan past its 500 text pages');
    const [c] = await h.ctx.sql<{ chunks: number; terms: number }[]>`
      SELECT (SELECT count(*)::int FROM chunks WHERE file_id = ${fileId}) AS chunks, (SELECT count(*)::int FROM file_terms WHERE file_id = ${fileId}) AS terms`;
    expect(c).toEqual({ chunks: 0, terms: 0 });
    // Still full: the same bytes again are refused.
    await h.ctx.sql`UPDATE files SET text_chars = 500 * 3000 WHERE id <> ${fileId} AND workspace_id = ${s.who.workspaceId}`;
    expect((await h.upload(s.who, s.bot.id, 'second.txt', words)).statusCode).toBe(413);
    // Pages freed: the file is queued again and read from the start.
    await h.ctx.sql`UPDATE files SET text_chars = 0 WHERE id <> ${fileId} AND workspace_id = ${s.who.workspaceId}`;
    const again = await h.upload(s.who, s.bot.id, 'second.txt', words);
    expect(again.statusCode, again.body).toBe(200);
    expect(h.queue.sent).toContain(fileId);
    expect(await h.read(fileId)).toBe('done');
    const [ready] = await h.ctx.sql<{ status: string; text_pages: number }[]>`SELECT status, text_pages FROM files WHERE id = ${fileId}`;
    expect(ready).toMatchObject({ status: 'ready', text_pages: 2 });
  });

  it('refuses to restore a document when its pages no longer fit', async () => {
    const s = await shop('restore');
    const up = await h.upload(s.who, s.bot.id, 'restore.txt', 'A file that will be deleted and restored.');
    const doc = up.json<{ document: { id: string; fileId: string } }>().document;
    await h.read(doc.fileId);
    expect((await h.call(s.who, 'DELETE', `/api/documents/${doc.id}`)).statusCode).toBe(200);
    const other = await h.upload(s.who, s.bot.id, 'other.txt', 'Another file that fills the pages.');
    await h.ctx.sql`UPDATE files SET text_chars = 500 * 3000 WHERE id = ${other.json<{ document: { fileId: string } }>().document.fileId}`;
    const res = await h.call(s.who, 'POST', `/api/documents/${doc.id}/restore`);
    expect(res.statusCode).toBe(413);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('pages_full');
  });
});

describe('assistants, server API and the playground', () => {
  it('allows one assistant in the trial and three on Growth, also when asked at once', async () => {
    const who = await h.signup(`assist${n++}`);
    const both = await Promise.all([h.call(who, 'POST', '/api/bots', { name: 'One' }), h.call(who, 'POST', '/api/bots', { name: 'Two' })]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 403]);
    const [c] = await h.ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM bots WHERE workspace_id = ${who.workspaceId}`;
    expect(c?.n).toBe(1);
    await runAdminCommand(h.ctx, ['set-plan', who.workspaceId, 'growth', 'monthly']);
    resetBillingCaches();
    expect((await h.call(who, 'POST', '/api/bots', { name: 'Three' })).statusCode).toBe(200);
    expect((await h.call(who, 'POST', '/api/bots', { name: 'Four' })).statusCode).toBe(200);
    const fourth = await h.call(who, 'POST', '/api/bots', { name: 'Five' });
    expect(fourth.statusCode).toBe(403);
    expect(fourth.json<{ error: { code: string } }>().error.code).toBe('plan_limit');
  });

  it('gives the server API to Pro and older trials only', async () => {
    const s = await shop('api');
    await h.addFaq(s.who, s.bot.id, 'Do you ship abroad?', 'Not yet.');
    const key = (await h.call(s.who, 'POST', '/api/keys', { name: 'server' })).json<{ key: string }>().key;
    const viaKey = () => h.app.inject({ method: 'POST', url: '/v1/ask', payload: { question: 'Do you ship abroad?' }, headers: { authorization: `Bearer ${key}` }, remoteAddress: nextIp() });
    await setSwitchedOnAt(h.ctx.sql, new Date(Date.now() - 86_400_000));
    const refused = await viaKey();
    expect(refused.statusCode).toBe(403);
    expect(refused.json<{ error: { code: string } }>().error.code).toBe('plan_feature');
    // A workspace that existed before switch-on keeps it for its trial.
    await setWorkspaceBilling(h.ctx.sql, s.who.workspaceId, { created_at: new Date(Date.now() - 2 * 86_400_000) });
    expect((await viaKey()).statusCode).toBe(200);
    await runAdminCommand(h.ctx, ['set-plan', s.who.workspaceId, 'starter', 'monthly']);
    expect((await viaKey()).statusCode).toBe(403);
    await runAdminCommand(h.ctx, ['set-plan', s.who.workspaceId, 'pro', 'monthly']);
    expect((await viaKey()).statusCode).toBe(200);
  });

  it('limits the playground to 20 a minute', async () => {
    const s = await shop('play');
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await h.call(s.who, 'POST', `/api/bots/${s.bot.id}/ask`, { question: `question ${i}` })).statusCode;
    expect(last).toBe(429);
  });
});

describe('the sample workspace and trial websites', () => {
  it('keeps demo sessions read-only and the sample uncounted', async () => {
    const s = await shop('sample');
    await h.addFaq(s.who, s.bot.id, 'Is this the sample?', 'Yes.');
    await setWorkspaceBilling(h.ctx.sql, s.who.workspaceId, { is_sample: true, billing_status: 'paused' });
    const up = await h.upload(s.who, s.bot.id, 'demo.txt', 'Demo text.');
    expect(up.statusCode).toBe(403);
    expect(up.json<{ error: { code: string } }>().error.code).toBe('sample_read_only');
    expect((await h.call(s.who, 'POST', '/api/bots', { name: 'Mine' })).statusCode).toBe(403);
    expect((await h.call(s.who, 'POST', '/api/keys', { name: 'k' })).statusCode).toBe(403);
    expect((await h.call(s.who, 'POST', `/api/bots/${s.bot.id}/ask`, { question: 'Is this the sample?' })).statusCode).toBe(200);
    // Its assistants answer only on our own site and the local demo site.
    expect((await h.publicAsk(s.bot.publishableKey, s.origin, 'Is this the sample?')).statusCode).toBe(403);
    await h.ctx.sql`UPDATE bots SET allowed_domains = ${[s.host, 'localhost:4802']} WHERE id = ${s.bot.id}`;
    const { forgetPublishableKey } = await import('../src/routes/v1');
    forgetPublishableKey(s.bot.publishableKey);
    const local = await h.publicAsk(s.bot.publishableKey, 'http://localhost:4802', 'Is this the sample?');
    expect(local.statusCode, local.body).toBe(200);
    expect(local.json<AskOut>().availability).toBeUndefined();
    const [m] = await h.ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM usage_months WHERE workspace_id = ${s.who.workspaceId}`;
    expect(m?.n).toBe(0);
    const billing = (await h.call(s.who, 'GET', '/api/billing')).json<{ exempt: boolean }>();
    expect(billing.exempt).toBe(true);
    expect((await h.call(s.who, 'POST', '/api/auth/logout')).statusCode).toBe(200);
  });

  it('refuses a website whose free trial has been used', async () => {
    const old = await shop('oldtrial');
    await setWorkspaceBilling(h.ctx.sql, old.who.workspaceId, { trial_ends_at: new Date(Date.now() - 86_400_000) });
    const fresh = await h.signup(`fresh${n++}`);
    for (const host of [old.host, `www.${old.host}`, `*.${old.host}`]) {
      const res = await h.call(fresh, 'POST', '/api/bots', { name: 'Again', allowedDomains: [host] });
      expect(res.statusCode).toBe(409);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('trial_used');
    }
    const bot = await h.newBot(fresh, 'Local', ['localhost:3000']);
    const patch = await h.call(fresh, 'PATCH', `/api/bots/${bot.id}`, { allowedDomains: ['localhost:3000', old.host] });
    expect(patch.statusCode).toBe(409);
    expect((await h.call(fresh, 'PATCH', `/api/bots/${bot.id}`, { name: 'Renamed' })).statusCode).toBe(200);
  });
});

describe('usage months', () => {
  it('rolls over with carry-over, reopens after a pause, and a plan change carries nothing', async () => {
    const s = await shop('months');
    await runAdminCommand(h.ctx, ['set-plan', s.who.workspaceId, 'starter', 'monthly']);
    await setMonthAnswers(h.ctx.sql, s.who.workspaceId, 1000);
    const first = await month(s.who.workspaceId);
    // Move the period back a month, as if it had run: the next read rolls over and carries 2,000. One second more, so the
    // rolled-over month never starts in the same whole second as the set-plan below (periods are whole seconds).
    await h.ctx.sql`UPDATE workspaces SET period_start = period_start - interval '1 month 1 second', period_end = period_end - interval '1 month' + interval '3 months' WHERE id = ${s.who.workspaceId}`;
    const [ws] = await h.ctx.sql<{ period_start: Date }[]>`SELECT period_start FROM workspaces WHERE id = ${s.who.workspaceId}`;
    const { addMonthsIST } = await import('../src/services/billing/periods');
    await h.ctx.sql`UPDATE usage_months SET starts_at = ${ws!.period_start}, ends_at = ${addMonthsIST(ws!.period_start, 1)} WHERE id = ${first!.id}`;
    resetBillingCaches();
    await h.call(s.who, 'GET', '/api/billing');
    const [next] = await h.ctx.sql<{ id: number; carried: number }[]>`SELECT id, carried FROM usage_months WHERE workspace_id = ${s.who.workspaceId} AND closed_at IS NULL`;
    expect(next?.id).not.toBe(first?.id);
    expect(next?.carried).toBe(2000);
    await setMonthAnswers(h.ctx.sql, s.who.workspaceId, 42);
    await runAdminCommand(h.ctx, ['pause', s.who.workspaceId]);
    await runAdminCommand(h.ctx, ['resume', s.who.workspaceId]);
    expect(await month(s.who.workspaceId)).toMatchObject({ id: next!.id, answers: 42 });
    await runAdminCommand(h.ctx, ['set-plan', s.who.workspaceId, 'growth', 'monthly']);
    const [upgraded] = await h.ctx.sql<{ id: number; carried: number; plan: string }[]>`SELECT id, carried, plan FROM usage_months WHERE workspace_id = ${s.who.workspaceId} AND closed_at IS NULL`;
    expect(upgraded).toMatchObject({ carried: 0, plan: 'growth' });
    const [closed] = await h.ctx.sql<{ closed_early: boolean }[]>`SELECT closed_early FROM usage_months WHERE id = ${next!.id}`;
    expect(closed?.closed_early).toBe(true);
  });
});
