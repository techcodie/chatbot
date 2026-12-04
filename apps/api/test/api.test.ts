/**
 * The HTTP API through buildApp + inject: accounts, CSRF, bots and settings, documents, FAQs,
 * secret keys, public answers, the REST API, rate limits, and tenant isolation between workspaces.
 * No real models are loaded: a fake embedder stands in. Ingest jobs are not queued; tests read the
 * uploaded files directly. Every account and workspace is named "__test__…" and removed afterwards.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { createContext, type AppContext } from '../src/context';
import { EventHub } from '../src/events';
import { ingestFile } from '../src/ingest/pipeline';
import { sha256Buf } from '../src/lib/security';
import type { BotSettings } from '../src/services/bots';
import { dropStale, dropUsers, dropWorkspace, multipart, nextIp, prose, RUN, StubModels, stubBoss } from './helpers';

let ctx: AppContext | null = null;
let app: FastifyInstance;
let models: StubModels;
const queue = stubBoss();
const workspaces: string[] = [];
const emails: string[] = [];

function db(): AppContext {
  if (!ctx) throw new Error('no database connection');
  return ctx;
}

beforeAll(async () => {
  ctx = await createContext({ role: 'api', models: [], threads: 1, poolSize: 8 });
  models = new StubModels();
  ctx.models = models;
  await dropStale(ctx.sql, ctx.store);
  app = await buildApp({ ctx, boss: queue.boss, hub: new EventHub(ctx.sql, ctx.log) });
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
  email: string;
  password: string;
  cookie: string;
  workspaceId: string;
  ip: string;
}

interface ErrorOut {
  error: { code: string; message: string };
}

interface BotOut {
  id: string;
  name: string;
  slug: string;
  publishableKey: string;
  allowedDomains: string[];
  settings: BotSettings;
}

interface DocOut {
  id: string;
  title: string;
  fileId: string;
  kind: string;
  status: string;
  chunks: number;
  hasThumb: boolean;
}

interface AskOut {
  id: string | null;
  confidence: string;
  cards: { kind: string; text: string; source: { documentId: string; title: string } }[];
}

const CSRF = { 'x-sutra-csrf': '1' };

function json<T>(res: LightMyRequestResponse): T {
  return res.json<T>();
}

function call(
  who: Account | null,
  method: InjectOptions['method'],
  url: string,
  payload?: InjectOptions['payload'],
  opts: { csrf?: boolean; headers?: Record<string, string>; ip?: string } = {},
): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url,
    ...(payload !== undefined ? { payload } : {}),
    headers: { ...(opts.csrf === false ? {} : CSRF), ...(opts.headers ?? {}) },
    cookies: who ? { sutra_session: who.cookie } : {},
    remoteAddress: opts.ip ?? who?.ip ?? nextIp(),
  });
}

async function signup(label: string): Promise<Account> {
  const email = `__test__${label}-${RUN}@example.test`;
  const password = 'correct horse battery staple';
  const ip = nextIp();
  const res = await call(null, 'POST', '/api/auth/signup', { email, password, name: `Tester ${label}`, workspace: `__test__ ${label} ${RUN}` }, { ip });
  expect(res.statusCode, res.body).toBe(200);
  const out = json<{ workspace: { id: string } }>(res);
  workspaces.push(out.workspace.id);
  emails.push(email);
  const cookie = res.cookies.find((c) => c.name === 'sutra_session');
  if (!cookie) throw new Error('no session cookie');
  expect(cookie.httpOnly).toBe(true);
  return { email, password, cookie: cookie.value, workspaceId: out.workspace.id, ip };
}

async function newBot(who: Account, name: string, allowedDomains: string[] = []): Promise<BotOut> {
  const res = await call(who, 'POST', '/api/bots', { name, allowedDomains });
  expect(res.statusCode, res.body).toBe(200);
  const { id } = json<{ id: string }>(res);
  return json<BotOut>(await call(who, 'GET', `/api/bots/${id}`));
}

function upload(who: Account, botId: string, name: string, content: string | Buffer, fields: Record<string, string> = {}): Promise<LightMyRequestResponse> {
  const mp = multipart(fields, { name, content, type: 'text/plain' });
  return app.inject({ method: 'POST', url: `/api/bots/${botId}/documents`, payload: mp.payload, headers: { ...CSRF, ...mp.headers }, cookies: { sutra_session: who.cookie }, remoteAddress: who.ip });
}

async function read(fileId: string): Promise<void> {
  const { sql, store, log } = db();
  expect(await ingestFile({ sql, store, models, log }, fileId, new AbortController().signal)).toBe('done');
}

async function uploadAndRead(who: Account, botId: string, name: string, content: string, fields: Record<string, string> = {}): Promise<DocOut> {
  const res = await upload(who, botId, name, content, fields);
  expect(res.statusCode, res.body).toBe(200);
  const doc = json<{ document: DocOut }>(res).document;
  await read(doc.fileId);
  return doc;
}

async function addFaq(who: Account, botId: string, question: string, answer: string, categoryId?: string): Promise<string> {
  const res = await call(who, 'POST', `/api/bots/${botId}/faqs`, { question, answer, ...(categoryId ? { categoryId } : {}) });
  expect(res.statusCode, res.body).toBe(200);
  return json<{ id: string }>(res).id;
}

function publicAsk(pk: string | null, origin: string | null, question: string, opts: { ip?: string; extra?: Record<string, unknown> } = {}): Promise<LightMyRequestResponse> {
  const headers: Record<string, string> = {};
  if (pk) headers['x-sutra-key'] = pk;
  if (origin) headers.origin = origin;
  return app.inject({ method: 'POST', url: '/v1/ask', payload: { question, ...(opts.extra ?? {}) }, headers, remoteAddress: opts.ip ?? nextIp() });
}

function withKey(key: string, method: InjectOptions['method'], url: string, payload?: InjectOptions['payload']): Promise<LightMyRequestResponse> {
  return app.inject({ method, url, ...(payload !== undefined ? { payload } : {}), headers: { authorization: `Bearer ${key}` }, remoteAddress: nextIp() });
}

async function newKey(who: Account, name: string): Promise<{ id: string; key: string; prefix: string; name: string }> {
  const res = await call(who, 'POST', '/api/keys', { name });
  expect(res.statusCode, res.body).toBe(200);
  return json<{ id: string; key: string; prefix: string; name: string }>(res);
}

// ------------------------------------------------------------------------------------- accounts

describe('accounts and sessions', () => {
  it('signs up, reads the session, signs out, and signs in again', async () => {
    const a = await signup('auth');
    const me = await call(a, 'GET', '/api/auth/me');
    expect(me.statusCode).toBe(200);
    expect(json<{ user: { email: string }; workspace: { id: string } }>(me)).toMatchObject({ user: { email: a.email }, workspace: { id: a.workspaceId } });

    expect((await call(a, 'POST', '/api/auth/logout')).statusCode).toBe(200);
    // The old session is gone on the server, not only in the browser.
    expect((await call(a, 'GET', '/api/auth/me')).statusCode).toBe(401);

    const wrong = await call(null, 'POST', '/api/auth/login', { email: a.email, password: 'not the password' });
    expect(wrong.statusCode).toBe(401);
    const unknown = await call(null, 'POST', '/api/auth/login', { email: `__test__nobody-${RUN}@example.test`, password: 'not the password' });
    expect(unknown.statusCode).toBe(401);
    // The same answer for an unknown email, so sign-in does not reveal which emails have accounts.
    expect(json<ErrorOut>(unknown).error.message).toBe(json<ErrorOut>(wrong).error.message);

    const good = await call(null, 'POST', '/api/auth/login', { email: a.email.toUpperCase(), password: a.password });
    expect(good.statusCode).toBe(200);
    const cookie = good.cookies.find((c) => c.name === 'sutra_session')?.value ?? '';
    expect(cookie).not.toBe('');
    expect((await call({ ...a, cookie }, 'GET', '/api/auth/me')).statusCode).toBe(200);
  });

  it('refuses a second account with the same email, a bad email and a short password', async () => {
    const a = await signup('dupe');
    const dup = await call(null, 'POST', '/api/auth/signup', { email: a.email.toUpperCase(), password: 'another long password', name: 'Again' });
    expect(dup.statusCode).toBe(409);
    const badEmail = await call(null, 'POST', '/api/auth/signup', { email: 'not-an-email', password: 'a long enough password', name: 'Bad' });
    expect(badEmail.statusCode).toBe(400);
    const shortPw = await call(null, 'POST', '/api/auth/signup', { email: `__test__short-${RUN}@example.test`, password: 'short', name: 'Short' });
    expect(shortPw.statusCode).toBe(400);
  });

  it('asks signed-out requests to sign in', async () => {
    for (const url of ['/api/auth/me', '/api/bots', '/api/keys', '/api/storage']) {
      expect((await call(null, 'GET', url)).statusCode, url).toBe(401);
    }
  });
});

describe('CSRF protection', () => {
  it('requires the custom header on sign-up, sign-in and every dashboard write', async () => {
    const noHeader = { csrf: false };
    const s = await call(null, 'POST', '/api/auth/signup', { email: `__test__csrf-x-${RUN}@example.test`, password: 'a long enough password', name: 'X' }, noHeader);
    expect(s.statusCode).toBe(403);
    expect(json<ErrorOut>(s).error.code).toBe('csrf');
    const a = await signup('csrf');
    expect((await call(null, 'POST', '/api/auth/login', { email: a.email, password: a.password }, noHeader)).statusCode).toBe(403);

    expect((await call(a, 'POST', '/api/bots', { name: 'Forged' }, noHeader)).statusCode).toBe(403);
    expect(json<BotOut[]>(await call(a, 'GET', '/api/bots'))).toHaveLength(0);

    const bot = await newBot(a, 'CSRF bot');
    const forged: [InjectOptions['method'], string, InjectOptions['payload']][] = [
      ['PATCH', `/api/bots/${bot.id}`, { name: 'Renamed by a forged form' }],
      ['POST', `/api/bots/${bot.id}/rotate-key`, {}],
      ['POST', `/api/bots/${bot.id}/faqs`, { question: 'Forged?', answer: 'Yes.' }],
      ['POST', `/api/bots/${bot.id}/categories`, { name: 'Forged' }],
      ['POST', '/api/keys', { name: 'Forged' }],
      ['PATCH', '/api/workspace', { name: 'Forged' }],
      ['DELETE', `/api/documents/${randomUUID()}`, undefined],
    ];
    for (const [method, url, payload] of forged) {
      expect((await call(a, method, url, payload, noHeader)).statusCode, `${method} ${url}`).toBe(403);
    }
    const after = json<BotOut>(await call(a, 'GET', `/api/bots/${bot.id}`));
    expect(after).toMatchObject({ name: 'CSRF bot', publishableKey: bot.publishableKey });
    expect(json<unknown[]>(await call(a, 'GET', '/api/keys'))).toHaveLength(0);
  });
});

// ------------------------------------------------------------------------------------- bots

describe('bots and settings', () => {
  it('creates, lists, reads and renames a bot, keeping only valid allowed websites', async () => {
    const a = await signup('bots');
    const bot = await newBot(a, 'Atelier helper', ['https://www.Shop.example/path', 'not a domain!', 'shop.example:8443']);
    expect(bot.publishableKey).toMatch(/^pk_live_[0-9a-f]{24}$/);
    expect(bot.allowedDomains).toEqual(['www.shop.example', 'shop.example:8443']);
    expect(bot.settings.appearance.botName).toBe('Atelier helper');
    expect(json<BotOut[]>(await call(a, 'GET', '/api/bots')).map((b) => b.id)).toEqual([bot.id]);

    const renamed = await call(a, 'PATCH', `/api/bots/${bot.id}`, { name: 'Renamed helper', allowedDomains: ['*.shop.example', 'bad domain'] });
    expect(renamed.statusCode).toBe(200);
    expect(json<BotOut>(await call(a, 'GET', `/api/bots/${bot.id}`))).toMatchObject({ name: 'Renamed helper', allowedDomains: ['*.shop.example'] });
  });

  it('validates settings: keeps valid values and ignores or cleans the rest', async () => {
    const a = await signup('settings');
    const bot = await newBot(a, 'Settings bot');
    const before = bot.settings;
    const bad = await call(a, 'PATCH', `/api/bots/${bot.id}`, {
      settings: {
        appearance: { accent: 'red', mode: 'neon', botName: '   ', welcome: 'w'.repeat(300), logoUrl: 'javascript:alert(1)', position: 'middle', preset: 'no-such-preset' },
        voice: { lang: 'fr-FR', handsFree: false },
        contact: { notifyEmail: 'not-an-email', prompt: 'p'.repeat(500) },
        quickButtons: [
          { id: 'x', label: 'Evil link', action: 'link', value: 'javascript:alert(1)' },
          { id: 'h', label: 'Hours', action: 'answer', value: 'What are your hours?' },
          { id: 'p', label: 'Person', action: 'handoff', value: '' },
          { id: 's', label: 'Site', action: 'link', value: 'https://shop.example' },
          { id: 'm1', label: 'More 1', action: 'answer', value: 'One?' },
          { id: 'm2', label: 'More 2', action: 'answer', value: 'Two?' },
          { id: 'm3', label: 'More 3', action: 'answer', value: 'Three?' },
          { id: 'e', label: '', action: 'answer', value: 'No label' },
        ],
        suggestions: Array.from({ length: 12 }, (_, i) => `Suggestion ${i}`),
      },
    });
    expect(bad.statusCode).toBe(200);
    const s = json<{ settings: BotSettings }>(bad).settings;
    expect(s.appearance).toMatchObject({ accent: before.appearance.accent, mode: before.appearance.mode, botName: 'Settings bot', logoUrl: null, position: 'right', preset: before.appearance.preset });
    expect(s.appearance.welcome).toHaveLength(160);
    expect(s.voice).toMatchObject({ lang: 'en-IN', handsFree: false });
    expect(s.contact.notifyEmail).toBe('');
    expect(s.contact.prompt).toHaveLength(200);
    expect(s.quickButtons.map((b) => b.label)).toEqual(['Hours', 'Person', 'Site', 'More 1', 'More 2']);
    expect(s.suggestions).toHaveLength(8);

    const good = await call(a, 'PATCH', `/api/bots/${bot.id}`, {
      settings: { appearance: { accent: '#123ABC', mode: 'dark', logoUrl: 'https://cdn.example/logo.png' }, contact: { notifyEmail: 'owner@example.test' } },
    });
    const g = json<{ settings: BotSettings }>(good).settings;
    expect(g.appearance).toMatchObject({ accent: '#123ABC', mode: 'dark', logoUrl: 'https://cdn.example/logo.png' });
    expect(g.contact.notifyEmail).toBe('owner@example.test');
    // Saved, not only echoed.
    expect(json<BotOut>(await call(a, 'GET', `/api/bots/${bot.id}`)).settings.appearance.accent).toBe('#123ABC');
  });

  it('saves the style options, hands them to the widget, and keeps the previous value when one is not valid', async () => {
    const a = await signup('style');
    const bot = await newBot(a, 'Style bot', ['style.example']);
    // A new bot looks exactly as before until the owner opts in.
    expect(bot.settings.appearance).toMatchObject({ palette: null, follow: false, font: 'brand', launcher: 'round', launcherLabel: 'Ask us', nudge: '', corners: 'soft', pattern: 'weave', header: 'plain' });

    const palette = { mode: 'light', bg: '#F6F8EF', surface: '#FFFFFF', text: '#1C2414', muted: '#4E5A44', line: '#DDE5CF' };
    const patch = (appearance: Record<string, unknown>) => call(a, 'PATCH', `/api/bots/${bot.id}`, { settings: { appearance } });
    const good = await patch({
      preset: 'mehendi',
      palette: { ...palette, note: 'not kept' },
      follow: true,
      font: 'site',
      launcher: 'pill',
      launcherLabel: '  Ask the tailor  ',
      nudge: '  Need an outfit for Saturday? Ask me!  ',
      corners: 'round',
      pattern: 'bandhani',
      header: 'band',
    });
    expect(good.statusCode, good.body).toBe(200);
    const want = { preset: 'mehendi', palette, follow: true, font: 'site', launcher: 'pill', launcherLabel: 'Ask the tailor', nudge: 'Need an outfit for Saturday? Ask me!', corners: 'round', pattern: 'bandhani', header: 'band' };
    expect(json<{ settings: BotSettings }>(good).settings.appearance).toMatchObject(want);
    expect(json<{ settings: BotSettings }>(good).settings.appearance.palette).toEqual(palette);
    // Saved, and handed to the widget on the owner's website.
    expect(json<BotOut>(await call(a, 'GET', `/api/bots/${bot.id}`)).settings.appearance).toMatchObject(want);
    const widget = await app.inject({ method: 'GET', url: '/v1/widget/config', headers: { 'x-sutra-key': bot.publishableKey, origin: 'https://style.example' }, remoteAddress: nextIp() });
    expect(widget.statusCode, widget.body).toBe(200);
    expect(json<{ appearance: BotSettings['appearance'] }>(widget).appearance).toMatchObject(want);

    // Every wrong value is ignored on its own; the rest of the look stays as it was.
    const wrong = await patch({ follow: 'yes', font: 'comic-sans', launcher: 'square', launcherLabel: '   ', nudge: 42, corners: 'sharp', pattern: 'paisley', header: 'banner' });
    expect(wrong.statusCode).toBe(200);
    expect(json<{ settings: BotSettings }>(wrong).settings.appearance).toMatchObject(want);
    const badPalettes: unknown[] = [
      'green',
      [],
      { ...palette, mode: 'neon' },
      { ...palette, bg: 'green' },
      { ...palette, text: '#fff' },
      { ...palette, line: '#DDE5CF80' },
      { ...palette, muted: 'url(javascript:alert(1))' },
      { mode: 'light', bg: '#F6F8EF' },
    ];
    for (const p of badPalettes) {
      const res = await patch({ palette: p });
      expect(json<{ settings: BotSettings }>(res).settings.appearance.palette, JSON.stringify(p)).toEqual(palette);
    }

    // Long words are trimmed to their limits; an empty greeting switches it off; null palette goes back to the fabric.
    const long = await patch({ launcherLabel: 'L'.repeat(40), nudge: `  ${'n'.repeat(200)}` });
    expect(json<{ settings: BotSettings }>(long).settings.appearance.launcherLabel).toBe('L'.repeat(24));
    expect(json<{ settings: BotSettings }>(long).settings.appearance.nudge).toBe('n'.repeat(90));
    const off = await patch({ nudge: '', palette: null, follow: false, launcher: 'avatar', corners: 'square', pattern: 'none', header: 'plain', font: 'system' });
    expect(json<{ settings: BotSettings }>(off).settings.appearance).toMatchObject({ nudge: '', palette: null, follow: false, launcher: 'avatar', corners: 'square', pattern: 'none', header: 'plain', font: 'system', launcherLabel: 'L'.repeat(24) });
    expect(json<BotOut>(await call(a, 'GET', `/api/bots/${bot.id}`)).settings.appearance).toMatchObject({ palette: null, launcher: 'avatar', nudge: '' });
  });

  it('fills the style options in for bots saved before they existed, and replaces stored values that are no longer valid', async () => {
    const a = await signup('oldstyle');
    const bot = await newBot(a, 'Old style bot');
    const { sql } = db();
    const old = { ...bot.settings, appearance: { preset: 'marigold', accent: '#B4530B', mode: 'light', botName: 'Old style bot', welcome: 'Hello', logoUrl: null, position: 'left' } };
    await sql`UPDATE bots SET settings = ${sql.json(old as never)} WHERE id = ${bot.id}`;
    const read = json<BotOut>(await call(a, 'GET', `/api/bots/${bot.id}`)).settings.appearance;
    expect(read).toMatchObject({ preset: 'marigold', position: 'left', palette: null, follow: false, font: 'brand', launcher: 'round', launcherLabel: 'Ask us', nudge: '', corners: 'soft', pattern: 'weave', header: 'plain' });

    const odd = { ...old, appearance: { ...old.appearance, preset: 'retired-fabric', palette: { mode: 'light', bg: 'red' }, launcher: 'rocket', pattern: 'paisley', follow: 'often' } };
    await sql`UPDATE bots SET settings = ${sql.json(odd as never)} WHERE id = ${bot.id}`;
    expect(json<BotOut>(await call(a, 'GET', `/api/bots/${bot.id}`)).settings.appearance).toMatchObject({ preset: 'atelier-noir', palette: null, launcher: 'round', pattern: 'weave', follow: false });

    // A name every object has is not a fabric either.
    const inherited = { ...old, appearance: { ...old.appearance, preset: 'toString' } };
    await sql`UPDATE bots SET settings = ${sql.json(inherited as never)} WHERE id = ${bot.id}`;
    expect(json<BotOut>(await call(a, 'GET', `/api/bots/${bot.id}`)).settings.appearance).toMatchObject({ preset: 'atelier-noir', launcher: 'round', follow: false });
  });
});

// ------------------------------------------------------------------------------------- documents

describe('documents', () => {
  it('uploads a file, reads it, lists it with its thumbnail, and refuses unreadable files', async () => {
    const a = await signup('docs');
    const bot = await newBot(a, 'Docs bot');
    const text = prose(11, 12).join('\n\n');
    const up = await upload(a, bot.id, 'care-guide.txt', text, { title: 'Care guide' });
    expect(up.statusCode, up.body).toBe(200);
    const doc = json<{ document: DocOut; reusedFile: boolean; duplicate: boolean }>(up);
    expect(doc).toMatchObject({ reusedFile: false, duplicate: false, document: { title: 'Care guide', kind: 'txt', status: 'queued' } });
    expect(queue.sent).toContain(doc.document.fileId);

    await read(doc.document.fileId);
    const list = json<DocOut[]>(await call(a, 'GET', `/api/bots/${bot.id}/documents`));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: doc.document.id, status: 'ready', hasThumb: true });
    expect(list[0]?.chunks).toBeGreaterThan(0);
    const thumb = await call(a, 'GET', `/api/documents/${doc.document.id}/thumb`);
    expect(thumb.statusCode).toBe(200);
    expect(thumb.headers['content-type']).toBe('image/webp');

    // The same bytes again are recognised, not stored twice.
    expect(json<{ duplicate: boolean }>(await upload(a, bot.id, 'care-guide-copy.txt', text)).duplicate).toBe(true);

    const png = await upload(a, bot.id, 'photo.txt', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
    expect(png.statusCode).toBe(400);
    expect(json<ErrorOut>(png).error.code).toBe('unreadable');
  });

  it('renames, deletes with undo, and restores a document', async () => {
    const a = await signup('docs-undo');
    const bot = await newBot(a, 'Undo bot');
    const doc = await uploadAndRead(a, bot.id, 'policy.txt', prose(12, 6).join('\n\n'));
    expect((await call(a, 'PATCH', `/api/documents/${doc.id}`, { title: 'Rental policy' })).statusCode).toBe(200);
    expect(json<DocOut[]>(await call(a, 'GET', `/api/bots/${bot.id}/documents`))[0]?.title).toBe('Rental policy');

    const del = await call(a, 'DELETE', `/api/documents/${doc.id}`);
    expect(json<{ ok: boolean; undoSeconds: number }>(del)).toEqual({ ok: true, undoSeconds: 60 });
    expect(json<DocOut[]>(await call(a, 'GET', `/api/bots/${bot.id}/documents`))).toHaveLength(0);
    expect((await call(a, 'POST', `/api/documents/${doc.id}/restore`)).statusCode).toBe(200);
    expect(json<DocOut[]>(await call(a, 'GET', `/api/bots/${bot.id}/documents`)).map((d) => d.id)).toEqual([doc.id]);
  });
});

// ------------------------------------------------------------------------------------- FAQs

describe('FAQs', () => {
  it('creates, edits, deletes and restores (undo) an FAQ, and answers with it', async () => {
    const a = await signup('faqs');
    const bot = await newBot(a, 'FAQ bot');
    const list = async () => json<{ id: string; question: string; answer: string }[]>(await call(a, 'GET', `/api/bots/${bot.id}/faqs`));

    expect((await call(a, 'POST', `/api/bots/${bot.id}/faqs`, { question: 'No answer?', answer: '  ' })).statusCode).toBe(400);
    const id = await addFaq(a, bot.id, 'Do you deliver to film sets?', 'Yes, the same day within the city.');
    expect(await list()).toEqual([expect.objectContaining({ id, question: 'Do you deliver to film sets?' })]);

    expect((await call(a, 'PATCH', `/api/faqs/${id}`, { answer: 'Yes, the same day for orders before 1 pm.' })).statusCode).toBe(200);
    expect((await list())[0]?.answer).toBe('Yes, the same day for orders before 1 pm.');

    const asked = await call(a, 'POST', `/api/bots/${bot.id}/ask`, { question: 'Do you deliver to film sets?' });
    expect(asked.statusCode).toBe(200);
    expect(json<AskOut>(asked).cards[0]).toMatchObject({ kind: 'faq', text: 'Yes, the same day for orders before 1 pm.' });

    expect((await call(a, 'DELETE', `/api/faqs/${id}`)).statusCode).toBe(200);
    expect(await list()).toHaveLength(0);
    expect(json<{ ok: boolean }>(await call(a, 'POST', `/api/faqs/${id}/restore`)).ok).toBe(true);
    expect((await list()).map((f) => f.id)).toEqual([id]);
  });
});

// ------------------------------------------------------------------------------------- keys + REST

describe('secret keys and the REST API', () => {
  it('shows a secret key once, stores only its hash, and stops accepting it once revoked', async () => {
    const a = await signup('keys');
    const bot = await newBot(a, 'Keys bot');
    const created = await newKey(a, 'CI server');
    expect(created.key).toMatch(/^sk_live_[A-Za-z0-9_-]{32}$/);
    expect(created.prefix).toBe(created.key.slice(0, 12));

    const listed = await call(a, 'GET', '/api/keys');
    expect(listed.body).not.toContain(created.key);
    expect(json<{ id: string; prefix: string; name: string }[]>(listed)).toEqual([expect.objectContaining({ id: created.id, prefix: created.prefix, name: 'CI server' })]);
    const [row] = await db().sql<{ key_hash: Buffer }[]>`SELECT key_hash FROM secret_keys WHERE id = ${created.id}`;
    expect(row?.key_hash.equals(sha256Buf(created.key))).toBe(true);
    const [plain] = await db().sql<{ n: number }[]>`SELECT count(*)::int AS n FROM secret_keys s WHERE strpos(s::text, ${created.key}) > 0`;
    expect(plain?.n).toBe(0);

    const ok = await withKey(created.key, 'GET', `/v1/documents?botId=${bot.id}`);
    expect(ok.statusCode).toBe(200);
    expect(json<unknown[]>(ok)).toEqual([]);
    expect(json<{ id: string }[]>(await withKey(created.key, 'GET', '/v1/bots')).map((b) => b.id)).toEqual([bot.id]);

    expect((await call(a, 'DELETE', `/api/keys/${created.id}`)).statusCode).toBe(200);
    const revoked = await withKey(created.key, 'GET', `/v1/documents?botId=${bot.id}`);
    expect(revoked.statusCode).toBe(401);
    expect(json<ErrorOut>(revoked).error.code).toBe('invalid_key');
    expect(json<unknown[]>(await call(a, 'GET', '/api/keys'))).toHaveLength(0);

    const missing = await app.inject({ method: 'GET', url: `/v1/documents?botId=${bot.id}`, remoteAddress: nextIp() });
    expect(missing.statusCode).toBe(401);
    expect(json<ErrorOut>(missing).error.code).toBe('missing_key');
    expect((await withKey('sk_live_made-up-key-that-does-not-exist', 'GET', `/v1/documents?botId=${bot.id}`)).statusCode).toBe(401);
  });

  it('uploads, reads, lists, answers from and deletes documents with a secret key', async () => {
    const a = await signup('rest');
    const bot = await newBot(a, 'REST bot');
    const { key } = await newKey(a, 'REST');
    const mp = multipart({ botId: bot.id, title: 'Loom notes' }, { name: 'loom.txt', content: 'The jacquard loom weaves brocade patterns from punched cards, one row at a time.' });
    const up = await app.inject({ method: 'POST', url: '/v1/documents', payload: mp.payload, headers: { ...mp.headers, authorization: `Bearer ${key}` }, remoteAddress: nextIp() });
    expect(up.statusCode, up.body).toBe(200);
    const created = json<{ id: string; status: string; kind: string }>(up);
    expect(created).toMatchObject({ status: 'queued', kind: 'txt' });
    const [doc] = await db().sql<{ file_id: string }[]>`SELECT file_id FROM documents WHERE id = ${created.id}`;
    await read(doc?.file_id ?? '');

    const one = await withKey(key, 'GET', `/v1/documents/${created.id}`);
    expect(json<{ status: string; chunks: number }>(one)).toMatchObject({ status: 'ready', chunks: 1 });
    expect(json<{ id: string; title: string }[]>(await withKey(key, 'GET', `/v1/documents?botId=${bot.id}`))).toEqual([expect.objectContaining({ id: created.id, title: 'Loom notes' })]);

    const asked = await withKey(key, 'POST', '/v1/ask', { question: 'How does the jacquard loom weave brocade?' });
    expect(asked.statusCode).toBe(200);
    expect(json<AskOut>(asked).cards[0]?.text).toContain('punched cards');

    expect((await withKey(key, 'DELETE', `/v1/documents/${created.id}`)).statusCode).toBe(200);
    expect((await withKey(key, 'GET', `/v1/documents/${created.id}`)).statusCode).toBe(404);
  });
});

// ------------------------------------------------------------------------------------- public answers

describe('public answers with a publishable key', () => {
  it('answers from an allowed website and refuses other websites, missing keys and unknown keys', async () => {
    const a = await signup('public');
    const bot = await newBot(a, 'Public bot', ['shop.example']);
    await addFaq(a, bot.id, 'What are your opening hours?', 'We open from 10 am to 7 pm, Monday to Saturday.');
    const q = 'What are your opening hours?';

    const ok = await publicAsk(bot.publishableKey, 'https://shop.example', q);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(json<AskOut>(ok).cards[0]?.text).toBe('We open from 10 am to 7 pm, Monday to Saturday.');
    expect((await publicAsk(bot.publishableKey, 'https://www.shop.example', q)).statusCode).toBe(200);

    for (const origin of ['https://evil.example', 'https://shop.example.evil.example', 'https://evilshop.example', null]) {
      const res = await publicAsk(bot.publishableKey, origin, q);
      expect(res.statusCode, String(origin)).toBe(403);
      expect(json<ErrorOut>(res).error.code).toBe('origin_not_allowed');
    }
    const missing = await publicAsk(null, 'https://shop.example', q);
    expect(missing.statusCode).toBe(401);
    expect(json<ErrorOut>(missing).error.code).toBe('missing_key');
    const unknown = await publicAsk('pk_live_000000000000000000000000', 'https://shop.example', q);
    expect(unknown.statusCode).toBe(401);
    expect(json<ErrorOut>(unknown).error.code).toBe('invalid_key');
  });

  it("answers a follow-up from the earlier question's category, not from a remembered answer for another category", async () => {
    const a = await signup('followcat');
    const bot = await newBot(a, 'Follow-up bot', ['follow.example']);
    const category = async (name: string) => json<{ id: string }>(await call(a, 'POST', `/api/bots/${bot.id}/categories`, { name })).id;
    const bridal = await category('Bridal');
    const theatre = await category('Theatre');
    await addFaq(a, bot.id, 'What is the deposit for a sherwani?', 'Bridal sherwanis take a deposit of 2,000 rupees.', bridal);
    await addFaq(a, bot.id, 'What is the deposit for a sherwani?', 'Theatre sherwanis take a deposit of 500 rupees.', theatre);
    // "And the sherwani?" has no category of its own: it searches the category of the question it follows.
    const followUp = (categoryId: string) =>
      publicAsk(bot.publishableKey, 'https://follow.example', 'And the sherwani?', { extra: { previous: { question: 'What is the deposit for a lehenga?', categoryId } } });
    // Answers are remembered only when every model is ready; an FAQ match is made before the others would be used.
    const ready = models.ready;
    models.ready = () => true;
    try {
      const first = await followUp(bridal);
      expect(first.statusCode, first.body).toBe(200);
      expect(json<AskOut>(first).cards[0]?.text).toBe('Bridal sherwanis take a deposit of 2,000 rupees.');
      const second = await followUp(theatre);
      expect(second.statusCode, second.body).toBe(200);
      expect(json<AskOut>(second).cards[0]?.text).toBe('Theatre sherwanis take a deposit of 500 rupees.');
      expect(json<AskOut>(await followUp(bridal)).cards[0]?.text).toBe('Bridal sherwanis take a deposit of 2,000 rupees.');
    } finally {
      models.ready = ready;
    }
  });

  it('suggests FAQs and questions answered well while typing, but not follow-ups, which make no sense on their own', async () => {
    const a = await signup('typeahead');
    const bot = await newBot(a, 'Type-ahead bot', ['typeahead.example']);
    const origin = 'https://typeahead.example';
    await addFaq(a, bot.id, 'What is the deposit for a sherwani?', 'Sherwanis take a deposit of 2,000 rupees.');
    const followUp = await publicAsk(bot.publishableKey, origin, 'And the sherwani?', { extra: { previous: { question: 'What is the deposit for a lehenga?' } } });
    expect(json<AskOut & { followUpOf: string | null }>(followUp).followUpOf).toBe('What is the deposit for a lehenga?');
    const res = await app.inject({ method: 'GET', url: '/v1/suggest?q=deposit', headers: { 'x-sutra-key': bot.publishableKey, origin }, remoteAddress: nextIp() });
    expect(res.statusCode, res.body).toBe(200);
    expect(json<{ items: string[] }>(res).items).toEqual(['What is the deposit for a sherwani?']);
  });

  it('stops accepting a publishable key as soon as it is rotated', async () => {
    const a = await signup('rotate');
    const bot = await newBot(a, 'Rotate bot', ['rotate.example']);
    const origin = 'https://rotate.example';
    expect((await publicAsk(bot.publishableKey, origin, 'Hello there')).statusCode).toBe(200);
    const rotated = await call(a, 'POST', `/api/bots/${bot.id}/rotate-key`);
    const { publishableKey } = json<{ publishableKey: string }>(rotated);
    expect(publishableKey).not.toBe(bot.publishableKey);
    const old = await publicAsk(bot.publishableKey, origin, 'Hello again');
    expect(old.statusCode).toBe(401);
    expect(json<ErrorOut>(old).error.code).toBe('invalid_key');
    expect((await publicAsk(publishableKey, origin, 'Hello again')).statusCode).toBe(200);
  });

  it('limits how fast one visitor address can ask', async () => {
    const a = await signup('ratelimit');
    const bot = await newBot(a, 'Rate bot', ['rate.example']);
    const ip = nextIp();
    for (let i = 0; i < 15; i++) {
      const res = await publicAsk(bot.publishableKey, 'https://rate.example', `Question number ${i}`, { ip });
      expect(res.statusCode, `request ${i + 1}`).toBe(200);
    }
    // The bucket refills slowly (30 a minute), so allow for a slow machine: one of the next few must be refused.
    let limited: LightMyRequestResponse | null = null;
    for (let i = 0; i < 3 && !limited; i++) {
      const res = await publicAsk(bot.publishableKey, 'https://rate.example', `One too many ${i}`, { ip });
      if (res.statusCode === 429) limited = res;
      else expect(res.statusCode).toBe(200);
    }
    expect(limited?.statusCode).toBe(429);
    expect(json<ErrorOut>(limited ?? (await publicAsk(null, null, 'x'))).error.code).toBe('rate_limited');
    // Another visitor is not affected.
    expect((await publicAsk(bot.publishableKey, 'https://rate.example', 'Someone else', { ip: nextIp() })).statusCode).toBe(200);
  });
});

// ------------------------------------------------------------------------------------- degraded mode

describe('when the models are unavailable', () => {
  it('answers an FAQ on keywords alone', async () => {
    const a = await signup('nomodel-faq');
    const bot = await newBot(a, 'No model FAQ', ['nomodel.example']);
    await addFaq(a, bot.id, 'Do you rent crowns?', 'Yes, crowns and tiaras are rented by the day.');
    models.embedOn = false;
    try {
      const res = await publicAsk(bot.publishableKey, 'https://nomodel.example', 'Do you rent crowns?');
      expect(json<AskOut>(res).cards[0]?.text).toBe('Yes, crowns and tiaras are rented by the day.');
    } finally {
      models.embedOn = true;
    }
  });

  // Reported bug (brief: "If the models cannot be downloaded, keyword search must still work"). With no
  // embedding model the engine still scores with the fused thresholds (answer.ts, "else if (stages.vector
  // && stages.keyword)"), and a keyword-only RRF score (1/61) is always below fusedPartial, so every
  // document question gets "I could not find that".
  it('still answers from documents on keywords alone', async () => {
    const a = await signup('nomodel-doc');
    const bot = await newBot(a, 'No model docs', ['nomodel-doc.example']);
    await uploadAndRead(a, bot.id, 'velvet.txt', 'Velvet must never be pressed flat. Steam the back of the pile and brush it gently in one direction.');
    models.embedOn = false;
    try {
      const res = await publicAsk(bot.publishableKey, 'https://nomodel-doc.example', 'How do I steam velvet pile?');
      expect(res.statusCode).toBe(200);
      const out = json<AskOut>(res);
      expect(out.confidence).not.toBe('none');
      expect(out.cards[0]?.text).toContain('Steam the back of the pile');
    } finally {
      models.embedOn = true;
    }
  });

  // Reported bug: an FAQ saved while the embedding model was unavailable has no vector, and once the model
  // is available the FAQ step only searches FAQs that have one (answer.ts, "embedding IS NOT NULL"), so the
  // FAQ is never matched again, even word for word. Nothing back-fills the missing vectors.
  it('matches an FAQ saved while the model was down, once the model is back', async () => {
    const a = await signup('nomodel-later');
    const bot = await newBot(a, 'FAQ later', ['later.example']);
    models.embedOn = false;
    try {
      await addFaq(a, bot.id, 'Do you rent turbans for weddings?', 'Yes, turbans are rented by the day.');
    } finally {
      models.embedOn = true;
    }
    const res = await publicAsk(bot.publishableKey, 'https://later.example', 'Do you rent turbans for weddings?');
    expect(json<AskOut>(res).cards[0]?.text).toBe('Yes, turbans are rented by the day.');
  });
});

// ------------------------------------------------------------------------------------- tenant isolation

describe('tenant isolation', () => {
  interface Tenant {
    acct: Account;
    bot: BotOut;
    origin: string;
    categoryId: string;
    faqId: string;
    doc: DocOut;
    key: { id: string; key: string };
    questionId: string;
    leadId: string;
  }

  // Strings that appear only in B's answers, never in any question.
  const B_ONLY = ['moonthread', 'checked twice', 'nine days'];
  const B_QUESTIONS = ['What is the quorblax refund rule?', 'How is quorblax fabric made?'];
  let A: Tenant;
  let B: Tenant;

  async function tenant(label: string, word: string, faqAnswer: string, docText: string): Promise<Tenant> {
    const acct = await signup(`iso-${label}`);
    const host = `${label}-shop.example`;
    const bot = await newBot(acct, `Isolation ${label}`, [host]);
    const origin = `https://${host}`;
    const cat = await call(acct, 'POST', `/api/bots/${bot.id}/categories`, { name: `Secret ${label} category` });
    const categoryId = json<{ id: string }>(cat).id;
    const faqId = await addFaq(acct, bot.id, `What is the ${word} refund rule?`, faqAnswer, categoryId);
    const doc = await uploadAndRead(acct, bot.id, `${label}-notes.txt`, docText, { categoryId });
    const key = await newKey(acct, `${label} server`);
    const asked = await publicAsk(bot.publishableKey, origin, `What is the ${word} refund rule?`);
    const questionId = json<AskOut>(asked).id ?? '';
    const lead = await app.inject({
      method: 'POST',
      url: '/v1/leads',
      headers: { 'x-sutra-key': bot.publishableKey, origin },
      payload: { name: `Visitor ${label}`, email: `visitor-${label}@example.test`, consent: true, message: `Please call me about ${word}.` },
      remoteAddress: nextIp(),
    });
    expect(lead.statusCode, lead.body).toBe(200);
    return { acct, bot, origin, categoryId, faqId, doc, key, questionId, leadId: json<{ leadId: string }>(lead).leadId };
  }

  beforeAll(async () => {
    A = await tenant('a', 'zephyrine', 'Zephyrine refunds are paid within three weeks.', 'The zephyrine fabric is spun from sunsilk and every roll is pressed once before it leaves.');
    B = await tenant('b', 'quorblax', 'Quorblax refunds are paid within nine days.', 'The quorblax fabric is woven from moonthread and every bolt is checked twice before it ships.');
    expect(A.questionId).not.toBe('');
    expect(B.questionId).not.toBe('');
  });

  it("does not let A read B's bot, documents, categories, FAQs, questions, leads or thumbnails", async () => {
    const reads = [
      `/api/bots/${B.bot.id}`,
      `/api/bots/${B.bot.id}/documents`,
      `/api/bots/${B.bot.id}/categories`,
      `/api/bots/${B.bot.id}/faqs`,
      `/api/bots/${B.bot.id}/questions?filter=all`,
      `/api/bots/${B.bot.id}/leads`,
      `/api/bots/${B.bot.id}/overview`,
      `/api/bots/${B.bot.id}/install`,
      `/api/bots/${B.bot.id}/qr.svg`,
      `/api/documents/${B.doc.id}/thumb`,
      `/api/leads/${B.leadId}`,
      `/api/questions/${B.questionId}/passages`,
    ];
    for (const url of reads) {
      // B can (so the address is right), A cannot.
      expect((await call(B.acct, 'GET', url)).statusCode, `B ${url}`).toBe(200);
      const res = await call(A.acct, 'GET', url);
      expect(res.statusCode, `A ${url}`).toBe(404);
      for (const s of B_ONLY) expect(res.body).not.toContain(s);
    }
    // The live event stream is refused before it opens.
    expect((await call(A.acct, 'GET', `/api/bots/${B.bot.id}/events`)).statusCode).toBe(404);
    // Lists only ever show A's own things.
    expect(json<BotOut[]>(await call(A.acct, 'GET', '/api/bots')).map((b) => b.id)).toEqual([A.bot.id]);
    expect(json<{ id: string }[]>(await call(A.acct, 'GET', '/api/keys')).map((k) => k.id)).toEqual([A.key.id]);
    const search = json<{ documents: unknown[]; faqs: unknown[]; questions: { bot_id: string }[] }>(await call(A.acct, 'GET', '/api/search?q=quorblax'));
    expect(search.documents).toEqual([]);
    expect(search.faqs).toEqual([]);
    expect(search.questions.every((q) => q.bot_id === A.bot.id)).toBe(true);
  });

  it("does not let A change or delete anything of B's", async () => {
    const attempts: [InjectOptions['method'], string, InjectOptions['payload'], number][] = [
      ['PATCH', `/api/bots/${B.bot.id}`, { name: 'Taken over', allowedDomains: ['evil.example'] }, 404],
      ['POST', `/api/bots/${B.bot.id}/rotate-key`, {}, 404],
      ['POST', `/api/bots/${B.bot.id}/library`, {}, 404],
      ['POST', `/api/bots/${B.bot.id}/ask`, { question: B_QUESTIONS[0] }, 404],
      ['POST', `/api/bots/${B.bot.id}/categories`, { name: 'Planted' }, 404],
      ['POST', `/api/bots/${B.bot.id}/faqs`, { question: 'Planted?', answer: 'Planted.' }, 404],
      ['POST', `/api/bots/${B.bot.id}/send-instructions`, { email: 'dev@example.test', platform: 'html' }, 404],
      ['PATCH', `/api/documents/${B.doc.id}`, { title: 'Taken over' }, 404],
      ['DELETE', `/api/documents/${B.doc.id}`, undefined, 404],
      ['POST', `/api/documents/${B.doc.id}/restore`, {}, 410],
      ['PATCH', `/api/categories/${B.categoryId}`, { name: 'Taken over' }, 404],
      ['DELETE', `/api/categories/${B.categoryId}`, undefined, 404],
      ['PATCH', `/api/faqs/${B.faqId}`, { answer: 'Taken over.' }, 404],
      ['DELETE', `/api/faqs/${B.faqId}`, undefined, 404],
      ['POST', `/api/questions/${B.questionId}/teach`, { answer: 'Planted.' }, 404],
      ['POST', `/api/leads/${B.leadId}/reply`, { body: 'Planted reply' }, 404],
      ['POST', `/api/leads/${B.leadId}/status`, { status: 'closed' }, 404],
    ];
    for (const [method, url, payload, status] of attempts) {
      expect((await call(A.acct, method, url, payload)).statusCode, `${method} ${url}`).toBe(status);
    }
    // These answer 200 but change nothing (checked below).
    expect(json<{ ok: boolean }>(await call(A.acct, 'POST', `/api/categories/${B.categoryId}/restore`)).ok).toBe(false);
    expect(json<{ ok: boolean }>(await call(A.acct, 'POST', `/api/faqs/${B.faqId}/restore`)).ok).toBe(false);
    expect(json<{ ok: boolean }>(await call(A.acct, 'POST', `/api/questions/${B.questionId}/resolve`)).ok).toBe(false);
    expect((await call(A.acct, 'DELETE', `/api/keys/${B.key.id}`)).statusCode).toBe(200);
    const mp = multipart({}, { name: 'planted.txt', content: 'Planted document text.' });
    const planted = await app.inject({ method: 'POST', url: `/api/bots/${B.bot.id}/documents`, payload: mp.payload, headers: { ...CSRF, ...mp.headers }, cookies: { sutra_session: A.acct.cookie }, remoteAddress: A.acct.ip });
    expect(planted.statusCode).toBe(404);

    // B's things are exactly as they were.
    expect(json<BotOut>(await call(B.acct, 'GET', `/api/bots/${B.bot.id}`))).toMatchObject({ name: 'Isolation b', publishableKey: B.bot.publishableKey, allowedDomains: ['b-shop.example'] });
    expect(json<DocOut[]>(await call(B.acct, 'GET', `/api/bots/${B.bot.id}/documents`)).map((d) => [d.id, d.title])).toEqual([[B.doc.id, B.doc.title]]);
    expect(json<{ id: string; name: string }[]>(await call(B.acct, 'GET', `/api/bots/${B.bot.id}/categories`))).toEqual([expect.objectContaining({ id: B.categoryId, name: 'Secret b category' })]);
    expect(json<{ id: string; answer: string }[]>(await call(B.acct, 'GET', `/api/bots/${B.bot.id}/faqs`))).toEqual([expect.objectContaining({ id: B.faqId, answer: 'Quorblax refunds are paid within nine days.' })]);
    const [q] = await db().sql<{ resolved_at: Date | null }[]>`SELECT resolved_at FROM questions WHERE id = ${Number(B.questionId)}`;
    expect(q?.resolved_at).toBeNull();
    const lead = json<{ lead: { status: string }; messages: { sender: string }[] }>(await call(B.acct, 'GET', `/api/leads/${B.leadId}`));
    expect(lead.lead.status).toBe('open');
    expect(lead.messages.map((m) => m.sender)).toEqual(['visitor']);
    expect((await withKey(B.key.key, 'GET', `/v1/documents?botId=${B.bot.id}`)).statusCode).toBe(200);
  });

  it("does not let A's secret key reach B's bot, documents, categories or FAQs", async () => {
    const k = A.key.key;
    const reqs: [InjectOptions['method'], string, InjectOptions['payload'], number][] = [
      ['GET', `/v1/documents?botId=${B.bot.id}`, undefined, 404],
      ['GET', `/v1/documents/${B.doc.id}`, undefined, 404],
      ['DELETE', `/v1/documents/${B.doc.id}`, undefined, 404],
      ['GET', `/v1/categories?botId=${B.bot.id}`, undefined, 404],
      ['POST', '/v1/categories', { botId: B.bot.id, name: 'Planted' }, 404],
      ['DELETE', `/v1/categories/${B.categoryId}`, undefined, 404],
      ['GET', `/v1/faqs?botId=${B.bot.id}`, undefined, 404],
      ['POST', '/v1/faqs', { botId: B.bot.id, question: 'Planted question?', answer: 'Planted.' }, 404],
      ['DELETE', `/v1/faqs/${B.faqId}`, undefined, 404],
      ['POST', '/v1/ask', { botId: B.bot.id, question: B_QUESTIONS[0] }, 400],
    ];
    for (const [method, url, payload, status] of reqs) {
      const res = await withKey(k, method, url, payload);
      expect(res.statusCode, `${method} ${url}`).toBe(status);
      for (const s of B_ONLY) expect(res.body).not.toContain(s);
    }
    const mp = multipart({ botId: B.bot.id }, { name: 'planted.txt', content: 'Planted document text.' });
    const planted = await app.inject({ method: 'POST', url: '/v1/documents', payload: mp.payload, headers: { ...mp.headers, authorization: `Bearer ${k}` }, remoteAddress: nextIp() });
    expect(planted.statusCode).toBe(404);
    expect(json<{ id: string }[]>(await withKey(k, 'GET', '/v1/bots')).map((b) => b.id)).toEqual([A.bot.id]);
    // B's key still lists B's document; A's attempts changed nothing.
    expect(json<{ id: string }[]>(await withKey(B.key.key, 'GET', `/v1/documents?botId=${B.bot.id}`)).map((d) => d.id)).toEqual([B.doc.id]);
  });

  it("never shows B's FAQ or document content in A's answers", async () => {
    // Positive control: B's own bot answers from B's FAQ and from B's document.
    const bFaq = await publicAsk(B.bot.publishableKey, B.origin, B_QUESTIONS[0] ?? '');
    expect(json<AskOut>(bFaq).cards[0]?.text).toContain('nine days');
    const bDoc = await publicAsk(B.bot.publishableKey, B.origin, B_QUESTIONS[1] ?? '');
    expect(json<AskOut>(bDoc).cards.map((c) => c.text).join(' ')).toContain('moonthread');

    // Type-ahead first, while A has asked nothing about B.
    const suggest = await app.inject({ method: 'GET', url: `/v1/suggest?q=${encodeURIComponent('what is the quorblax refund')}`, headers: { 'x-sutra-key': A.bot.publishableKey, origin: A.origin }, remoteAddress: nextIp() });
    expect(suggest.statusCode).toBe(200);
    expect(json<{ items: string[] }>(suggest).items.filter((s) => s.includes('quorblax'))).toEqual([]);

    for (const question of B_QUESTIONS) {
      const answers = [
        await publicAsk(A.bot.publishableKey, A.origin, question),
        await publicAsk(A.bot.publishableKey, A.origin, question, { extra: { categoryId: B.categoryId } }),
        await withKey(A.key.key, 'POST', '/v1/ask', { question }),
        await call(A.acct, 'POST', `/api/bots/${A.bot.id}/ask`, { question }),
      ];
      for (const res of answers) {
        expect(res.statusCode).toBe(200);
        for (const s of B_ONLY) expect(res.body, question).not.toContain(s);
        for (const c of json<AskOut>(res).cards) expect(c.source.documentId === '' || c.source.documentId === A.doc.id).toBe(true);
      }
    }
  });

  // Reported (low severity): the FAQ routes accept any category id without checking that it belongs to the
  // bot (dashboard POST/PATCH /api/faqs, REST POST /v1/faqs), so A can file its FAQ under B's category.
  // Nothing of B's is revealed, but rows of two workspaces end up linked.
  it("does not let A file an FAQ under B's category", async () => {
    const res = await call(A.acct, 'POST', `/api/bots/${A.bot.id}/faqs`, { question: 'Cross-linked?', answer: 'Should be refused.', categoryId: B.categoryId });
    expect(res.statusCode).toBe(400);
  });
});
