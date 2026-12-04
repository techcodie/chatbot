/**
 * "Match my website" through buildApp + inject: the owner's page is read from a small website served by
 * this test, a page without brand colours gets a plain 422, and the route refuses addresses that are not
 * web pages, private addresses when private reading is off, other workspaces' assistants, requests
 * without the CSRF header, and more than six scans a minute. Every account and workspace is named
 * "__test__…" and removed afterwards.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import type { BrandScan } from '@sutra/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { config } from '../src/config';
import { createContext, type AppContext } from '../src/context';
import { EventHub } from '../src/events';
import { dropStale, dropUsers, dropWorkspace, nextIp, RUN, StubModels, stubBoss } from './helpers';

const GREEN = `<!doctype html><html><head><meta charset="utf-8">
<meta name="theme-color" content="#2F6B3A"><meta property="og:site_name" content="Hariyali Costume Rentals">
<style>
  :root { --primary: #2F6B3A; --paper: #FBF8EE; }
  body { background: var(--paper); color: #1F2A1C; font-family: "Poppins", system-ui, sans-serif; }
  .btn { background: var(--primary); color: #fff; }
  a { color: var(--primary); }
</style></head><body><a class="btn" href="/book">Book a fitting</a></body></html>`;

const GREY = '<!doctype html><html><head><style>body { background: #f5f5f5; color: #222 } .btn { background: #333 }</style></head><body></body></html>';

let ctx: AppContext | null = null;
let app: FastifyInstance;
let site: Server;
let base = '';
const allowedBefore = config.allowPrivateCrawl;
const workspaces: string[] = [];
const emails: string[] = [];

beforeAll(async () => {
  site = createServer((req, res) => {
    const body = req.url === '/green.html' ? GREEN : req.url === '/grey.html' ? GREY : null;
    if (body === null) res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    else res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  // The test website runs on this machine, which only a server allowed to read private addresses can reach.
  config.allowPrivateCrawl = true;
  ctx = await createContext({ role: 'api', models: [], threads: 1, poolSize: 4 });
  ctx.models = new StubModels();
  await dropStale(ctx.sql, ctx.store);
  app = await buildApp({ ctx, boss: stubBoss().boss, hub: new EventHub(ctx.sql, ctx.log) });
  await app.ready();
});

afterAll(async () => {
  config.allowPrivateCrawl = allowedBefore;
  if (app) await app.close();
  if (ctx) {
    for (const ws of workspaces) await dropWorkspace(ctx.sql, ctx.store, ws);
    await dropUsers(ctx.sql, emails);
    await ctx.sql.end();
  }
  if (site) {
    site.closeAllConnections();
    await new Promise<void>((resolve) => site.close(() => resolve()));
  }
});

// ------------------------------------------------------------------------------------- helpers

interface Account {
  cookie: string;
  ip: string;
}

interface ErrorOut {
  error: { code: string; message: string };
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
  const email = `__test__brand-${label}-${RUN}@example.test`;
  const ip = nextIp();
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: { email, password: 'correct horse battery staple', name: `Brand ${label}`, workspace: `__test__ brand ${label} ${RUN}` },
    headers: CSRF,
    remoteAddress: ip,
  });
  expect(res.statusCode, res.body).toBe(200);
  workspaces.push(res.json<{ workspace: { id: string } }>().workspace.id);
  emails.push(email);
  const cookie = res.cookies.find((c) => c.name === 'sutra_session')?.value;
  if (!cookie) throw new Error('no session cookie');
  return { cookie, ip };
}

async function newBot(who: Account, name: string): Promise<string> {
  const res = await call(who, 'POST', '/api/bots', { name });
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{ id: string }>().id;
}

function scan(who: Account | null, botId: string, url: unknown, opts: { csrf?: boolean } = {}): Promise<LightMyRequestResponse> {
  return call(who, 'POST', `/api/bots/${botId}/brand-scan`, { url }, opts);
}

// ------------------------------------------------------------------------------------- tests

describe('POST /api/bots/:id/brand-scan', () => {
  it("reads the brand colour, palette, font and name of the owner's website", async () => {
    const a = await signup('read');
    const bot = await newBot(a, 'Brand bot');
    const res = await scan(a, bot, `${base}/green.html`);
    expect(res.statusCode, res.body).toBe(200);
    const s = res.json<BrandScan>();
    expect(s).toMatchObject({
      url: `${base}/green.html`,
      siteName: 'Hariyali Costume Rentals',
      brand: '#2f6b3a',
      mode: 'light',
      // The page's own cream ground is kept for the chat.
      palette: { mode: 'light', bg: '#fbf8ee', surface: '#ffffff' },
      font: { family: 'Poppins', source: 'your CSS' },
      logoUrl: null,
    });
    expect(s.evidence.slice(0, 3)).toEqual([
      { hex: '#2f6b3a', source: 'theme-color tag' },
      { hex: '#2f6b3a', source: '--primary in your CSS' },
      { hex: '#2f6b3a', source: 'buttons' },
    ]);
  });

  it('answers 422 in plain words for a page without brand colours, or one that cannot be opened', async () => {
    const a = await signup('nocolour');
    const bot = await newBot(a, 'Grey bot');
    const grey = await scan(a, bot, `${base}/grey.html`);
    expect(grey.statusCode).toBe(422);
    expect(grey.json<ErrorOut>().error).toEqual({ code: 'scan', message: 'We could not find brand colours on that page. Pick a fabric or set the accent yourself.' });
    const missing = await scan(a, bot, `${base}/no-such-page.html`);
    expect(missing.statusCode).toBe(422);
    expect(missing.json<ErrorOut>().error).toMatchObject({ code: 'scan', message: expect.stringContaining('404') });
  });

  it('refuses addresses that are not web pages, and private addresses when private reading is off', async () => {
    const a = await signup('refuse');
    const bot = await newBot(a, 'Careful bot');
    for (const url of ['ftp://example.com/', 'javascript:alert(1)', 'not a web address', '', 42, undefined]) {
      const res = await scan(a, bot, url);
      expect(res.statusCode, String(url)).toBe(400);
      expect(res.json<ErrorOut>().error.code).toBe('invalid');
    }
    config.allowPrivateCrawl = false;
    try {
      const res = await scan(a, bot, `${base}/green.html`);
      expect(res.statusCode).toBe(422);
      expect(res.json<ErrorOut>().error).toMatchObject({ code: 'scan', message: expect.stringContaining('private network') });
    } finally {
      config.allowPrivateCrawl = true;
    }
  });

  it("refuses another workspace's assistant, a forged request and a signed-out one", async () => {
    const a = await signup('owner');
    const b = await signup('other');
    const theirs = await scan(a, await newBot(b, 'Not yours'), `${base}/green.html`);
    expect(theirs.statusCode).toBe(404);
    expect(theirs.body).not.toContain('#2f6b3a');
    const mine = await newBot(a, 'Yours');
    expect((await scan(a, mine, `${base}/green.html`, { csrf: false })).statusCode).toBe(403);
    expect((await scan(null, mine, `${base}/green.html`)).statusCode).toBe(401);
  });

  it('reads at most six websites a minute for a workspace', async () => {
    const a = await signup('limit');
    const bot = await newBot(a, 'Busy bot');
    for (let i = 0; i < 6; i++) expect((await scan(a, bot, `${base}/green.html`)).statusCode, `scan ${i + 1}`).toBe(200);
    const limited = await scan(a, bot, `${base}/green.html`);
    expect(limited.statusCode).toBe(429);
    expect(limited.json<ErrorOut>().error.code).toBe('rate_limited');
    // Another workspace is not affected.
    const b = await signup('limit-other');
    expect((await scan(b, await newBot(b, 'Calm bot'), `${base}/green.html`)).statusCode).toBe(200);
  });
});
