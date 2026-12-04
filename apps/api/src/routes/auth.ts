import { hash, verify } from '@node-rs/argon2';
import { Type } from '@sinclair/typebox';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { createSession, destroySession } from '../lib/auth';
import { limits } from '../lib/ratelimit';
import { HttpError, requireCsrf, requireUser } from './util';

const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1 };
// Verified against when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = await hash('not-a-real-password-sutra', ARGON);

export const DEMO_EMAIL = 'demo@sutra.local';

const Credentials = Type.Object({
  email: Type.String({ minLength: 3, maxLength: 200 }),
  password: Type.String({ minLength: 1, maxLength: 200 }),
});

const Signup = Type.Object({
  email: Type.String({ minLength: 3, maxLength: 200 }),
  password: Type.String({ minLength: 8, maxLength: 200 }),
  name: Type.String({ minLength: 1, maxLength: 80 }),
  workspace: Type.Optional(Type.String({ maxLength: 80 })),
});

export async function authRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { sql } = ctx;

  app.post('/api/auth/signup', { schema: { body: Signup, hide: true } }, async (req, reply) => {
    requireCsrf(req);
    if (limits.signup.take(`ip:${req.ip}`)) throw new HttpError(429, 'Too many sign-ups from here. Please wait a minute.');
    const body = req.body as { email: string; password: string; name: string; workspace?: string };
    const email = body.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new HttpError(400, 'Please enter a valid email address.');
    const [exists] = await sql`SELECT 1 FROM users WHERE lower(email) = ${email}`;
    if (exists) throw new HttpError(409, 'An account with this email already exists. Try signing in.');
    const passwordHash = await hash(body.password, ARGON);
    const name = body.name.trim();
    const wsName = (body.workspace ?? '').trim() || `${name.split(' ')[0]}'s studio`;
    const out = await sql.begin(async (tx) => {
      const [u] = await tx<{ id: string }[]>`INSERT INTO users (email, password_hash, name) VALUES (${email}, ${passwordHash}, ${name}) RETURNING id`;
      const [w] = await tx<{ id: string }[]>`INSERT INTO workspaces (name) VALUES (${wsName}) RETURNING id`;
      await tx`INSERT INTO memberships (user_id, workspace_id) VALUES (${u!.id}, ${w!.id})`;
      return { userId: u!.id, workspaceId: w!.id };
    });
    await createSession(sql, reply, out.userId, out.workspaceId);
    return { ok: true, user: { name, email }, workspace: { id: out.workspaceId, name: wsName } };
  });

  app.post('/api/auth/login', { schema: { body: Credentials, hide: true } }, async (req, reply) => {
    requireCsrf(req);
    const body = req.body as { email: string; password: string };
    const email = body.email.trim().toLowerCase();
    if (limits.login.take(`ip:${req.ip}`) || limits.login.take(`email:${email}`)) {
      throw new HttpError(429, 'Too many attempts. Please wait a minute and try again.');
    }
    const [u] = await sql<{ id: string; password_hash: string }[]>`SELECT id, password_hash FROM users WHERE lower(email) = ${email}`;
    const ok = await verify(u?.password_hash ?? DUMMY_HASH, body.password).catch(() => false);
    if (!u || !ok) throw new HttpError(401, 'That email and password do not match.');
    const [m] = await sql<{ workspace_id: string }[]>`SELECT workspace_id FROM memberships WHERE user_id = ${u.id} ORDER BY created_at LIMIT 1`;
    if (!m) throw new HttpError(403, 'This account has no workspace.');
    await createSession(sql, reply, u.id, m.workspace_id);
    return { ok: true };
  });

  /** One-click sign-in to the clearly marked sample workspace (for the demo). */
  app.post('/api/auth/demo', { schema: { hide: true } }, async (req, reply) => {
    requireCsrf(req);
    const [u] = await sql<{ id: string; workspace_id: string }[]>`
      SELECT u.id, m.workspace_id FROM users u JOIN memberships m ON m.user_id = u.id JOIN workspaces w ON w.id = m.workspace_id
      WHERE lower(u.email) = ${DEMO_EMAIL} AND w.is_sample LIMIT 1`;
    if (!u) throw new HttpError(404, 'The sample workspace has not been created yet. Run "pnpm sutra seed".');
    await createSession(sql, reply, u.id, u.workspace_id);
    return { ok: true };
  });

  app.post('/api/auth/logout', { schema: { hide: true } }, async (req, reply) => {
    await destroySession(sql, req, reply);
    return { ok: true };
  });

  app.get('/api/auth/me', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const [ws] = await sql<{ id: string; name: string; is_sample: boolean; retention_days: number; storage_quota_bytes: number }[]>`
      SELECT id, name, is_sample, retention_days, storage_quota_bytes FROM workspaces WHERE id = ${user.workspaceId}`;
    const bots = await sql<{ id: string; name: string; slug: string }[]>`
      SELECT id, name, slug FROM bots WHERE workspace_id = ${user.workspaceId} ORDER BY created_at`;
    return {
      user: { id: user.userId, email: user.email, name: user.name },
      workspace: ws ? { id: ws.id, name: ws.name, isSample: ws.is_sample, retentionDays: ws.retention_days, quota: ws.storage_quota_bytes } : null,
      bots,
    };
  });
}
