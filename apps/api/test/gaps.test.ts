/**
 * Knowledge gaps through buildApp + inject: unanswered and not-helpful visitor questions grouped by meaning
 * (a stand-in embedder whose vectors follow a few topics) and by wording (model off), the owner's own
 * playground questions left out, "Write FAQ" marking a whole group handled with undo, and tenant isolation.
 * Every account and workspace is named "__test__…" and removed afterwards.
 */
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { createContext, type AppContext } from '../src/context';
import { EventHub } from '../src/events';
import { gapKey, greedyGroups, nearby, type Gap, type GapsOut } from '../src/routes/gaps';
import { dropStale, dropUsers, dropWorkspace, fakeVector, nextIp, RUN, StubModels, stubBoss } from './helpers';

const TOPICS: [RegExp, string][] = [
  [/jewel|necklace|earring/, 'jewellery'],
  [/park/, 'parking'],
  [/sunday/, 'sunday'],
  [/hours|open/, 'hours'],
];

/**
 * Stands in for the embedding model: wordings about the same topic get vectors about 0.92 apart in cosine
 * (a shared topic direction plus a little of their own), anything else is unrelated (about 0).
 */
class TopicModels extends StubModels {
  override async embed(texts: string[]): Promise<Float32Array[]> {
    this.calls++;
    this.inputs.push(...texts);
    return texts.map((t) => {
      const own = fakeVector(t);
      const topic = TOPICS.find(([re]) => re.test(t.toLowerCase()))?.[1];
      if (!topic) return own;
      const base = fakeVector(`topic ${topic}`);
      const v = new Float32Array(base.length);
      let norm = 0;
      for (let i = 0; i < v.length; i++) {
        v[i] = base[i]! + 0.3 * own[i]!;
        norm += v[i]! * v[i]!;
      }
      norm = Math.sqrt(norm);
      for (let i = 0; i < v.length; i++) v[i] = v[i]! / norm;
      return v;
    });
  }
}

let ctx: AppContext | null = null;
let app: FastifyInstance;
let models: TopicModels;
const workspaces: string[] = [];
const emails: string[] = [];

function db(): AppContext {
  if (!ctx) throw new Error('no database connection');
  return ctx;
}

beforeAll(async () => {
  ctx = await createContext({ role: 'api', models: [], threads: 1, poolSize: 6 });
  models = new TopicModels();
  ctx.models = models;
  await dropStale(ctx.sql, ctx.store);
  app = await buildApp({ ctx, boss: stubBoss().boss, hub: new EventHub(ctx.sql, ctx.log) });
  await app.ready();
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) {
    for (const ws of workspaces) await dropWorkspace(ctx.sql, ctx.store, ws);
    await dropUsers(ctx.sql, emails);
    await ctx.sql.end();
  }
});

// ------------------------------------------------------------------------------------- helpers

interface Account {
  cookie: string;
  ip: string;
}

interface Bot {
  id: string;
  publishableKey: string;
  origin: string;
}

const CSRF = { 'x-sutra-csrf': '1' };

function call(who: Account | null, method: InjectOptions['method'], url: string, payload?: InjectOptions['payload'], opts: { csrf?: boolean } = {}): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url,
    ...(payload !== undefined ? { payload } : {}),
    headers: opts.csrf === false ? {} : CSRF,
    cookies: who ? { sutra_session: who.cookie } : {},
    remoteAddress: who?.ip ?? nextIp(),
  });
}

async function signup(label: string): Promise<Account> {
  const email = `__test__gaps-${label}-${RUN}@example.test`;
  const ip = nextIp();
  const res = await call(null, 'POST', '/api/auth/signup', { email, password: 'correct horse battery staple', name: `Gaps ${label}`, workspace: `__test__ gaps ${label} ${RUN}` });
  expect(res.statusCode, res.body).toBe(200);
  workspaces.push(res.json<{ workspace: { id: string } }>().workspace.id);
  emails.push(email);
  const cookie = res.cookies.find((c) => c.name === 'sutra_session')?.value;
  if (!cookie) throw new Error('no session cookie');
  return { cookie, ip };
}

async function newBot(who: Account, label: string): Promise<Bot> {
  const host = `gaps-${label}.example`;
  const res = await call(who, 'POST', '/api/bots', { name: `Gaps ${label}`, allowedDomains: [host] });
  expect(res.statusCode, res.body).toBe(200);
  const bot = res.json<{ id: string; publishableKey: string }>();
  return { id: bot.id, publishableKey: bot.publishableKey, origin: `https://${host}` };
}

/** A visitor's question through the public API, each from its own address (as on a real website). */
async function visitorAsks(bot: Bot, question: string): Promise<{ id: string; confidence: string; cards: { text: string }[] }> {
  const res = await app.inject({ method: 'POST', url: '/v1/ask', payload: { question }, headers: { 'x-sutra-key': bot.publishableKey, origin: bot.origin }, remoteAddress: nextIp() });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

async function gaps(who: Account, bot: Bot, days = 7): Promise<GapsOut> {
  const res = await call(who, 'GET', `/api/bots/${bot.id}/gaps?days=${days}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<GapsOut>();
}

const texts = (g: Gap) => g.wordings.map((w) => w.text);
const find = (out: GapsOut, wording: string) => out.gaps.find((g) => texts(g).includes(wording));

async function unresolved(ids: number[]): Promise<number> {
  const [r] = await db().sql<{ n: number }[]>`SELECT count(*)::int AS n FROM questions WHERE id = ANY(${ids}::bigint[]) AND resolved_at IS NULL`;
  return r?.n ?? -1;
}

// ------------------------------------------------------------------------------------- grouping

describe('grouping', () => {
  it('compares wordings without greetings, "please" or text-speak', () => {
    expect(gapKey('Hi, do u hav jewellery on rent pls?')).toBe('do you have jewellery on rent');
    expect(gapKey('Hello sir!! Are you open on Sunday? Thank you')).toBe('are you open on sunday');
    expect(gapKey('Thanks!')).toBe('');
  });

  it('joins a group only when close to every member, so neighbours do not chain', () => {
    // 0 and 1 are close, 1 and 2 are close, 0 and 2 are not: 2 must not join 0's group through 1.
    const m = [
      [1, 0.9, 0.5],
      [0.9, 1, 0.9],
      [0.5, 0.9, 1],
    ];
    expect(greedyGroups([0, 1, 2], (a, b) => m[a]![b]!, 0.8)).toEqual([[0, 1], [2]]);
  });

  it('offers close wordings from outside a group, closest first', () => {
    const m = [
      [1, 0.95, 0.75, 0.72, 0.2],
      [0.95, 1, 0.6, 0.71, 0.1],
      [0.75, 0.6, 1, 0.3, 0.3],
      [0.72, 0.71, 0.3, 1, 0.4],
      [0.2, 0.1, 0.3, 0.4, 1],
    ];
    const sim = (a: number, b: number) => m[a]![b]!;
    // Group {0, 1}: 2 (0.75 with 0) and 3 (0.72) come close; 4 does not; members are never offered.
    expect(nearby([0, 1], 5, sim, 0.7)).toEqual([2, 3]);
    expect(nearby([0, 1], 5, sim, 0.7, 1)).toEqual([2]);
  });
});

describe('knowledge gaps', () => {
  let owner: Account;
  let bot: Bot;

  beforeAll(async () => {
    owner = await signup('main');
    bot = await newBot(owner, 'main');
    for (const q of [
      'Do you rent jewellery?',
      'Do you rent jewellery?',
      'Can I hire necklaces and earrings?',
      'jewellery on rent available?',
      'Is there parking near the shop?',
      'Where can I park my car?',
      'Are you open on Sundays?',
    ]) {
      expect((await visitorAsks(bot, q)).confidence).toBe('none');
    }
  });

  it('groups similar wordings by meaning and keeps different ones apart', async () => {
    const out = await gaps(owner, bot);
    expect(out.method).toBe('meaning');
    // Labels: the most asked wording; between two asked once (equally central), the more recent.
    expect(out.gaps.map((g) => [g.label, g.count])).toEqual([
      ['Do you rent jewellery?', 4],
      ['Where can I park my car?', 2],
      ['Are you open on Sundays?', 1],
    ]);
    const [jewellery, parking] = out.gaps as [Gap, Gap];
    // The most asked wording leads; the others follow.
    expect(jewellery.wordings[0]).toMatchObject({ text: 'Do you rent jewellery?', count: 2 });
    expect(texts(jewellery).slice(1).sort()).toEqual(['Can I hire necklaces and earrings?', 'jewellery on rent available?']);
    expect(jewellery.questionIds).toHaveLength(4);
    expect(jewellery.notFound).toBe(4);
    expect(new Date(jewellery.lastAsked).getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(texts(parking).sort()).toEqual(['Is there parking near the shop?', 'Where can I park my car?']);
    // Nothing outside the jewellery group comes close to it.
    expect(jewellery.related).toEqual([]);
  });

  it('groups by wording alone while the model is not ready', async () => {
    models.embedOn = false;
    try {
      const out = await gaps(owner, bot);
      expect(out.method).toBe('wording');
      // Same words in another order still group; a synonym ("hire necklaces") or "park" for "parking" does not.
      expect(out.gaps[0]).toMatchObject({ label: 'Do you rent jewellery?', count: 3 });
      expect(texts(out.gaps[0]!)).toEqual(['Do you rent jewellery?', 'jewellery on rent available?']);
      expect(find(out, 'Can I hire necklaces and earrings?')?.count).toBe(1);
      for (const g of out.gaps) expect(texts(g).some((t) => /park/i.test(t)) && texts(g).some((t) => /jewel/i.test(t))).toBe(false);
    } finally {
      models.embedOn = true;
    }
  });

  it("leaves out the owner's playground questions, answered ones, handled ones and older ones", async () => {
    // The owner's own tests in "Why this answer?" are not visitor gaps.
    const played = await call(owner, 'POST', `/api/bots/${bot.id}/ask`, { question: 'Do you rent jewellery?' });
    expect(played.statusCode).toBe(200);
    // An answered question is not a gap, unless the visitor marks the answer as not helpful.
    const faq = await call(owner, 'POST', `/api/bots/${bot.id}/faqs`, { question: 'What are your opening hours?', answer: 'Ten to seven, Monday to Saturday.' });
    expect(faq.statusCode).toBe(200);
    expect((await visitorAsks(bot, 'What are your opening hours?')).cards[0]?.text).toBe('Ten to seven, Monday to Saturday.');
    const disliked = await visitorAsks(bot, 'What are your opening hours?');
    const fb = await app.inject({ method: 'POST', url: '/v1/feedback', payload: { questionId: disliked.id, value: -1 }, headers: { 'x-sutra-key': bot.publishableKey, origin: bot.origin }, remoteAddress: nextIp() });
    expect(fb.statusCode).toBe(200);
    // A question from ten days ago belongs to "this month", not "this week".
    await db().sql`
      INSERT INTO questions (bot_id, text, norm, outcome, channel, created_at)
      VALUES (${bot.id}, 'Do you rent jewellery?', 'do you rent jewellery', 'none', 'widget', now() - interval '10 days')`;

    const week = await gaps(owner, bot);
    expect(find(week, 'Do you rent jewellery?')?.count).toBe(4);
    expect(find(week, 'What are your opening hours?')).toMatchObject({ count: 1, notHelpful: 1, notFound: 0 });
    expect((await gaps(owner, bot, 30)).gaps.find((g) => g.label === 'Do you rent jewellery?')?.count).toBe(5);

    // A question marked handled on the Unanswered page leaves its group.
    const sunday = find(week, 'Are you open on Sundays?')!;
    expect((await call(owner, 'POST', `/api/questions/${sunday.questionIds[0]}/resolve`)).statusCode).toBe(200);
    expect(find(await gaps(owner, bot), 'Are you open on Sundays?')).toBeUndefined();
  });

  it('writes one FAQ for a whole group, marks every question in it handled, and undo reopens them', async () => {
    const before = await gaps(owner, bot);
    const group = find(before, 'Do you rent jewellery?')!;
    const answer = 'Yes. Necklaces, earrings and maang tikkas are rented with any costume, from ₹300 a day.';
    const res = await call(owner, 'POST', `/api/bots/${bot.id}/gaps/faq`, { question: group.label, answer, questionIds: group.questionIds });
    expect(res.statusCode, res.body).toBe(200);
    const made = res.json<{ faqId: string; resolved: number }>();
    // The group's four, plus the same wording asked ten days ago.
    expect(made.resolved).toBe(5);
    expect(await unresolved(group.questionIds)).toBe(0);

    const after = await gaps(owner, bot);
    expect(find(after, 'Do you rent jewellery?')).toBeUndefined();
    expect(find(after, 'Is there parking near the shop?')?.count).toBe(2);
    const faqs = (await call(owner, 'GET', `/api/bots/${bot.id}/faqs`)).json<{ id: string; question: string; origin: string }[]>();
    expect(faqs).toContainEqual(expect.objectContaining({ id: made.faqId, question: 'Do you rent jewellery?', origin: 'gap' }));
    const open = (await call(owner, 'GET', `/api/bots/${bot.id}/questions?filter=unanswered`)).json<{ text: string }[]>();
    expect(open.map((q) => q.text).filter((t) => /jewel|necklace/i.test(t))).toEqual([]);
    // The next visitor gets the new answer.
    expect((await visitorAsks(bot, 'Do you rent jewellery?')).cards[0]?.text).toBe(answer);

    const undo = await call(owner, 'POST', `/api/bots/${bot.id}/gaps/undo`, { faqId: made.faqId });
    expect(undo.statusCode, undo.body).toBe(200);
    expect(undo.json<{ reopened: number }>().reopened).toBe(5);
    expect(await unresolved(group.questionIds)).toBe(4);
    expect((await call(owner, 'GET', `/api/bots/${bot.id}/faqs`)).json<{ id: string }[]>().map((f) => f.id)).not.toContain(made.faqId);
    expect(find(await gaps(owner, bot), 'Do you rent jewellery?')?.count).toBe(4);
    expect((await call(owner, 'POST', `/api/bots/${bot.id}/gaps/undo`, { faqId: made.faqId })).statusCode).toBe(410);
  });

  it('marks only the wordings the owner kept', async () => {
    const group = find(await gaps(owner, bot), 'Do you rent jewellery?')!;
    const kept = group.wordings.filter((w) => !/necklaces/.test(w.text)).flatMap((w) => w.ids);
    const res = await call(owner, 'POST', `/api/bots/${bot.id}/gaps/faq`, { question: 'Do you rent jewellery?', answer: 'Yes, with any costume.', questionIds: kept });
    expect(res.statusCode, res.body).toBe(200);
    const left = find(await gaps(owner, bot), 'Can I hire necklaces and earrings?');
    expect(left).toMatchObject({ count: 1, label: 'Can I hire necklaces and earrings?' });
  });

  it('checks what it is given', async () => {
    const group = find(await gaps(owner, bot), 'Where can I park my car?')!;
    const url = `/api/bots/${bot.id}/gaps/faq`;
    expect((await call(owner, 'POST', url, { question: 'Parking?', answer: '  ', questionIds: group.questionIds })).statusCode).toBe(400);
    expect((await call(owner, 'POST', url, { question: 'Parking?', answer: 'Yes.', questionIds: [] })).statusCode).toBe(400);
    expect((await call(owner, 'POST', url, { question: 'Parking?', answer: 'Yes.', questionIds: [987654321012] })).statusCode).toBe(404);
    expect((await call(owner, 'POST', url, { question: 'Parking?', answer: 'Yes.', questionIds: group.questionIds }, { csrf: false })).statusCode).toBe(403);
    expect((await call(null, 'GET', `/api/bots/${bot.id}/gaps`)).statusCode).toBe(401);
    // Nothing above changed the group.
    expect(await unresolved(group.questionIds)).toBe(2);
  });
});

// ------------------------------------------------------------------------------------- tenant isolation

describe('tenant isolation', () => {
  it("never shows or changes another workspace's gaps", async () => {
    const a = await signup('iso-a');
    const b = await signup('iso-b');
    const botA = await newBot(a, 'iso-a');
    const botB = await newBot(b, 'iso-b');
    await visitorAsks(botA, 'Is there parking near the shop?');
    await visitorAsks(botB, 'Do you rent quorblax turbans?');
    await visitorAsks(botB, 'Do you rent quorblax turbans?');
    await visitorAsks(botB, 'Is quorblax silk washable?');
    const before = await gaps(b, botB);
    expect(before.gaps.map((g) => [g.label, g.count])).toEqual([
      ['Do you rent quorblax turbans?', 2],
      ['Is quorblax silk washable?', 1],
    ]);
    const [answered, open] = before.gaps as [Gap, Gap];
    // B answers one gap, so A can try to undo it; the other stays open, so A can try to close it.
    const madeB = await call(b, 'POST', `/api/bots/${botB.id}/gaps/faq`, { question: 'Do you rent turbans?', answer: 'Yes.', questionIds: answered.questionIds });
    expect(madeB.statusCode).toBe(200);
    const faqB = madeB.json<{ faqId: string }>().faqId;

    const read = await call(a, 'GET', `/api/bots/${botB.id}/gaps`);
    expect(read.statusCode).toBe(404);
    expect(read.body).not.toContain('quorblax');
    expect((await gaps(a, botA)).gaps.flatMap(texts)).toEqual(['Is there parking near the shop?']);

    const attempts: [string, Record<string, unknown>, number][] = [
      [`/api/bots/${botB.id}/gaps/faq`, { question: 'Planted?', answer: 'Planted.', questionIds: open.questionIds }, 404],
      // B's question ids through A's own bot are not found either.
      [`/api/bots/${botA.id}/gaps/faq`, { question: 'Planted?', answer: 'Planted.', questionIds: open.questionIds }, 404],
      [`/api/bots/${botB.id}/gaps/undo`, { faqId: faqB }, 404],
      [`/api/bots/${botA.id}/gaps/undo`, { faqId: faqB }, 410],
    ];
    for (const [url, payload, status] of attempts) expect((await call(a, 'POST', url, payload)).statusCode, url).toBe(status);
    // A forged write without the CSRF header is refused before anything else.
    expect((await call(a, 'POST', `/api/bots/${botB.id}/gaps/faq`, { question: 'x', answer: 'y', questionIds: open.questionIds }, { csrf: false })).statusCode).toBe(403);

    // B's questions, FAQ and gaps are exactly as B left them.
    expect(await unresolved(open.questionIds)).toBe(1);
    expect(await unresolved(answered.questionIds)).toBe(0);
    expect((await call(b, 'GET', `/api/bots/${botB.id}/faqs`)).json<{ id: string }[]>().map((f) => f.id)).toEqual([faqB]);
    expect((await gaps(b, botB)).gaps.map((g) => g.label)).toEqual(['Is quorblax silk washable?']);
    expect((await call(a, 'GET', `/api/bots/${botA.id}/faqs`)).json<unknown[]>()).toEqual([]);
  });
});
