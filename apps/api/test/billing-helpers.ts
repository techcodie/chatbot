/** Helpers for the plans and billing tests: the mode, fixed IST times, workspace billing fields and a mail recorder. */
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import type { Sql } from '@sutra/db';
import type { BillingMode } from '@sutra/shared';
import { buildApp } from '../src/app';
import { config } from '../src/config';
import { createContext, type AppContext } from '../src/context';
import { EventHub } from '../src/events';
import { ingestFile } from '../src/ingest/pipeline';
import { resetBillingCaches } from '../src/services/billing/gate';
import { setBillingMailer } from '../src/services/billing/mailer';
import { dropUsers, dropWorkspace, multipart, nextIp, RUN, StubModels, stubBoss } from './helpers';

/** Sets config.billing.mode for the current file; call with 'off' in afterAll. */
export function setBillingMode(mode: BillingMode): void {
  config.billing.mode = mode;
  resetBillingCaches();
}

/** '2026-12-05T09:00' read as Asia/Kolkata time. */
export function istDate(local: string): Date {
  return new Date(`${local.length === 10 ? `${local}T00:00` : local}:00+05:30`);
}

export interface WorkspaceBillingFields {
  plan?: string | null;
  billing_status?: string;
  billing_period?: string | null;
  trial_started_at?: Date;
  trial_ends_at?: Date;
  period_start?: Date | null;
  period_end?: Date | null;
  past_due_since?: Date | null;
  pause_after?: Date | null;
  paused_at?: Date | null;
  pause_reason?: string | null;
  delete_after?: Date | null;
  is_sample?: boolean;
  created_at?: Date;
}

/** Writes billing columns of a workspace directly (the tests' stand-in for time passing or the CLI). */
export async function setWorkspaceBilling(sql: Sql, workspaceId: string, fields: WorkspaceBillingFields): Promise<void> {
  const keys = Object.keys(fields) as (keyof WorkspaceBillingFields)[];
  if (!keys.length) return;
  await sql`UPDATE workspaces SET ${sql(fields as Record<string, unknown>, ...keys)} WHERE id = ${workspaceId}`;
  resetBillingCaches();
}

/** Sets the open usage month's answer count. */
export async function setMonthAnswers(sql: Sql, workspaceId: string, answers: number): Promise<void> {
  await sql`UPDATE usage_months SET answers = ${answers} WHERE workspace_id = ${workspaceId} AND closed_at IS NULL`;
  resetBillingCaches();
}

export async function setSwitchedOnAt(sql: Sql, at: Date | null): Promise<void> {
  await sql`
    INSERT INTO billing_settings (id, mode, switched_on_at) VALUES (1, ${config.billing.mode}, ${at})
    ON CONFLICT (id) DO UPDATE SET switched_on_at = EXCLUDED.switched_on_at`;
}

export interface SentMail {
  to: string;
  subject: string;
  text: string;
}

/** Records billing emails instead of sending them; `fail` makes the next sends report failure. */
export function mailRecorder(): { sent: SentMail[]; fail: { on: boolean }; stop(): void } {
  const sent: SentMail[] = [];
  const fail = { on: false };
  setBillingMailer(async (to, subject, text) => {
    if (fail.on) return false;
    sent.push({ to, subject, text });
    return true;
  });
  return { sent, fail, stop: () => setBillingMailer(null) };
}

// ------------------------------------------------------------------------------ the app, as api.test.ts drives it

export interface Account {
  email: string;
  cookie: string;
  workspaceId: string;
  ip: string;
}

export interface Harness {
  ctx: AppContext;
  app: FastifyInstance;
  models: StubModels;
  queue: ReturnType<typeof stubBoss>;
  signup(label: string): Promise<Account>;
  call(who: Account | null, method: InjectOptions['method'], url: string, payload?: InjectOptions['payload'], headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  newBot(who: Account, name: string, allowedDomains?: string[]): Promise<{ id: string; publishableKey: string; allowedDomains: string[] }>;
  addFaq(who: Account, botId: string, question: string, answer: string): Promise<string>;
  publicAsk(pk: string, origin: string, question: string, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  upload(who: Account, botId: string, name: string, content: string | Buffer): Promise<LightMyRequestResponse>;
  read(fileId: string): Promise<string>;
  close(): Promise<void>;
}

export const CSRF = { 'x-sutra-csrf': '1' };

/** Builds the app with stub models and a stub queue; every account is "__test__…" and removed by close(). */
export async function startHarness(): Promise<Harness> {
  const ctx = await createContext({ role: 'api', models: [], threads: 1, poolSize: 8 });
  const models = new StubModels();
  ctx.models = models;
  const queue = stubBoss();
  const app = await buildApp({ ctx, boss: queue.boss, hub: new EventHub(ctx.sql, ctx.log) });
  await app.ready();
  const workspaces: string[] = [];
  const emails: string[] = [];
  const call: Harness['call'] = (who, method, url, payload, headers = {}) =>
    app.inject({
      method,
      url,
      ...(payload !== undefined ? { payload } : {}),
      headers: { ...CSRF, ...headers },
      cookies: who ? { sutra_session: who.cookie } : {},
      remoteAddress: who?.ip ?? nextIp(),
    });
  const h: Harness = {
    ctx,
    app,
    models,
    queue,
    call,
    async signup(label) {
      const email = `__test__${label}-${RUN}@example.test`;
      const ip = nextIp();
      const res = await call(null, 'POST', '/api/auth/signup', { email, password: 'correct horse battery staple', name: `Tester ${label}`, workspace: `__test__ ${label} ${RUN}` });
      if (res.statusCode !== 200) throw new Error(`signup failed: ${res.body}`);
      const out = res.json<{ workspace: { id: string } }>();
      workspaces.push(out.workspace.id);
      emails.push(email);
      const cookie = res.cookies.find((c) => c.name === 'sutra_session')?.value ?? '';
      return { email, cookie, workspaceId: out.workspace.id, ip };
    },
    async newBot(who, name, allowedDomains = []) {
      const res = await call(who, 'POST', '/api/bots', { name, allowedDomains });
      if (res.statusCode !== 200) throw new Error(`bot not created: ${res.body}`);
      const { id } = res.json<{ id: string }>();
      return (await call(who, 'GET', `/api/bots/${id}`)).json<{ id: string; publishableKey: string; allowedDomains: string[] }>();
    },
    async addFaq(who, botId, question, answer) {
      const res = await call(who, 'POST', `/api/bots/${botId}/faqs`, { question, answer });
      if (res.statusCode !== 200) throw new Error(`faq not added: ${res.body}`);
      return res.json<{ id: string }>().id;
    },
    publicAsk(pk, origin, question, headers = {}) {
      return app.inject({ method: 'POST', url: '/v1/ask', payload: { question }, headers: { 'x-sutra-key': pk, origin, ...headers }, remoteAddress: nextIp() });
    },
    upload(who, botId, name, content) {
      const mp = multipart({}, { name, content, type: 'text/plain' });
      return app.inject({ method: 'POST', url: `/api/bots/${botId}/documents`, payload: mp.payload, headers: { ...CSRF, ...mp.headers }, cookies: { sutra_session: who.cookie }, remoteAddress: who.ip });
    },
    async read(fileId) {
      return ingestFile({ sql: ctx.sql, store: ctx.store, models, log: ctx.log }, fileId, new AbortController().signal);
    },
    async close() {
      await app.close();
      for (const ws of workspaces) await dropWorkspace(ctx.sql, ctx.store, ws);
      await dropUsers(ctx.sql, emails);
      await ctx.sql.end();
    },
  };
  return h;
}
