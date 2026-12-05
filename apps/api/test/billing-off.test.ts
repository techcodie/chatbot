/** BILLING_MODE=off keeps today's behaviour exactly, whatever the billing columns say. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordMode } from '../src/services/billing/mode';
import { runBillingTick } from '../src/services/billing/tick';
import { countOcrPage } from '../src/services/billing/meter';
import { RUN, nextIp } from './helpers';
import { setBillingMode, setWorkspaceBilling, startHarness, type Harness } from './billing-helpers';

let h: Harness;

beforeAll(async () => {
  setBillingMode('off');
  h = await startHarness();
});

afterAll(async () => {
  if (h) await h.close();
});

const ASK_KEYS = ['cached', 'cards', 'confidence', 'didYouMean', 'followUpOf', 'handoff', 'id', 'message', 'ms', 'suggestions'];

describe('billing off', () => {
  it('answers, uploads and creates bots as today, even for a workspace marked paused', async () => {
    const who = await h.signup('off');
    const host = `off-${RUN}.example`;
    const bot = await h.newBot(who, 'Off shop', [host]);
    await h.addFaq(who, bot.id, 'Do you open on Sundays?', 'Yes, from noon.');
    await setWorkspaceBilling(h.ctx.sql, who.workspaceId, { billing_status: 'paused', trial_ends_at: new Date(Date.now() - 86_400_000) });
    const ask = await h.publicAsk(bot.publishableKey, `https://${host}`, 'Do you open on Sundays?');
    expect(ask.statusCode).toBe(200);
    expect(Object.keys(ask.json<Record<string, unknown>>()).sort()).toEqual(ASK_KEYS);
    const config = (await h.app.inject({ method: 'GET', url: '/v1/widget/config', headers: { 'x-sutra-key': bot.publishableKey, origin: `https://${host}` } })).json<{ availability?: string; voice: { engine: string } }>();
    expect(config.availability).toBeUndefined();
    expect(config.voice.engine).toBe('auto');
    expect((await h.upload(who, bot.id, 'notes.txt', 'Notes about Sunday opening.')).statusCode).toBe(200);
    expect((await h.call(who, 'POST', '/api/bots', { name: 'Second' })).statusCode).toBe(200);
    await countOcrPage(h.ctx.sql, who.workspaceId, new Date());
    const [m] = await h.ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM usage_months WHERE workspace_id = ${who.workspaceId}`;
    expect(m?.n).toBe(0);
    const tr = await h.app.inject({ method: 'POST', url: '/v1/transcribe', payload: Buffer.alloc(3200), headers: { 'x-sutra-key': bot.publishableKey, origin: `https://${host}`, 'content-type': 'application/octet-stream' } });
    expect(tr.json<{ availability?: string }>().availability).toBeUndefined();
  });

  it('keeps the storage quota and its message', async () => {
    const who = await h.signup('offquota');
    const bot = await h.newBot(who, 'Quota shop');
    await h.ctx.sql`UPDATE workspaces SET storage_quota_bytes = 10 WHERE id = ${who.workspaceId}`;
    const res = await h.upload(who, bot.id, 'big.txt', 'This file is larger than ten bytes for sure.');
    expect(res.statusCode).toBe(413);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('quota');
  });

  it('reports the mode as off, ticks nothing and moves no trial', async () => {
    const who = await h.signup('offmode');
    expect((await h.app.inject({ method: 'GET', url: '/v1/billing/public' })).json()).toEqual({ mode: 'off' });
    expect((await h.call(who, 'GET', '/api/billing')).json()).toEqual({ mode: 'off' });
    expect(await runBillingTick(h.ctx)).toEqual({ paused: 0, pastDue: 0, monthsOpened: 0, emails: 0, synced: 0 });
    const ends = new Date(Date.now() - 86_400_000);
    await setWorkspaceBilling(h.ctx.sql, who.workspaceId, { trial_ends_at: ends });
    expect(await recordMode(h.ctx.sql, new Date())).toEqual({ switchedOn: false, trialsMoved: 0 });
    const [w] = await h.ctx.sql<{ trial_ends_at: Date }[]>`SELECT trial_ends_at FROM workspaces WHERE id = ${who.workspaceId}`;
    expect(w?.trial_ends_at.getTime()).toBe(ends.getTime());
    const [s] = await h.ctx.sql<{ mode: string }[]>`SELECT mode FROM billing_settings WHERE id = 1`;
    expect(s?.mode).toBe('off');
  });

  it('ignores the lead question, trusts the preview header and does not limit feedback', async () => {
    const who = await h.signup('offlead');
    const host = `offlead-${RUN}.example`;
    const bot = await h.newBot(who, 'Lead shop', [host]);
    const headers = { 'x-sutra-key': bot.publishableKey, origin: `https://${host}` };
    const lead = await h.app.inject({ method: 'POST', url: '/v1/leads', payload: { name: 'Ravi', email: 'ravi@example.test', consent: true, question: 'Do you rent sherwanis?' }, headers, remoteAddress: nextIp() });
    expect(lead.statusCode, lead.body).toBe(200);
    const [q] = await h.ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM questions WHERE bot_id = ${bot.id}`;
    expect(q?.n).toBe(0);
    await h.publicAsk(bot.publishableKey, `https://${host}`, 'anything at all', { 'x-sutra-channel': 'preview' });
    const [after] = await h.ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM questions WHERE bot_id = ${bot.id}`;
    expect(after?.n).toBe(0);
    const ip = nextIp();
    let last = 0;
    for (let i = 0; i < 35; i++) {
      last = (await h.app.inject({ method: 'POST', url: '/v1/feedback', payload: { questionId: '1', value: 1 }, headers, remoteAddress: ip })).statusCode;
    }
    expect(last).toBe(200);
  });
});
