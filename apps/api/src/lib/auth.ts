import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Sql } from '@sutra/db';
import { config } from '../config';
import { randomToken, sha256Buf } from './security';

export const SESSION_COOKIE = 'sutra_session';
const SESSION_DAYS = 30;

export interface SessionUser {
  userId: string;
  workspaceId: string;
  email: string;
  name: string;
  isSample: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

export async function createSession(sql: Sql, reply: FastifyReply, userId: string, workspaceId: string): Promise<void> {
  const token = randomToken(32);
  await sql`
    INSERT INTO sessions (token_hash, user_id, workspace_id, expires_at)
    VALUES (${sha256Buf(token)}, ${userId}, ${workspaceId}, now() + make_interval(days => ${SESSION_DAYS}))`;
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.secureCookies,
    path: '/',
    maxAge: SESSION_DAYS * 24 * 3600,
  });
}

export async function readSession(sql: Sql, req: FastifyRequest): Promise<SessionUser | null> {
  const token = req.cookies[SESSION_COOKIE];
  if (!token || token.length > 100) return null;
  const rows = await sql<{ user_id: string; workspace_id: string; email: string; name: string; is_sample: boolean }[]>`
    SELECT s.user_id, s.workspace_id, u.email, u.name, w.is_sample
    FROM sessions s JOIN users u ON u.id = s.user_id JOIN workspaces w ON w.id = s.workspace_id
    WHERE s.token_hash = ${sha256Buf(token)} AND s.expires_at > now()`;
  const r = rows[0];
  return r ? { userId: r.user_id, workspaceId: r.workspace_id, email: r.email, name: r.name, isSample: r.is_sample } : null;
}

export async function destroySession(sql: Sql, req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = req.cookies[SESSION_COOKIE];
  if (token) await sql`DELETE FROM sessions WHERE token_hash = ${sha256Buf(token)}`;
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}
