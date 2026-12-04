import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Sql } from '@sutra/db';
import type { SessionUser } from '../lib/auth';

/** An error whose message is safe to show to the person using the product. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code = 'error',
  ) {
    super(message);
  }
}

export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw new HttpError(401, 'Please sign in again.', 'unauthorized');
  return req.user;
}

/**
 * Dashboard writes must carry a custom header. Browsers cannot add it cross-site without a CORS
 * preflight, which the dashboard API never grants, so a forged form post from another site fails.
 */
export function requireCsrf(req: FastifyRequest): void {
  if (req.headers['x-sutra-csrf'] !== '1') throw new HttpError(403, 'This request was blocked for your safety. Reload the page and try again.', 'csrf');
}

export interface BotRow {
  id: string;
  workspace_id: string;
  name: string;
  slug: string;
  publishable_key: string;
  allowed_domains: string[];
  settings: unknown;
  cache_generation: number;
  created_at: Date;
}

/** Loads a bot only if it belongs to the signed-in workspace. Tenant isolation starts here. */
export async function ownedBot(sql: Sql, user: SessionUser, botId: string): Promise<BotRow> {
  if (!/^[0-9a-f-]{36}$/i.test(botId)) throw new HttpError(404, 'That assistant was not found.', 'not_found');
  const [bot] = await sql<BotRow[]>`SELECT * FROM bots WHERE id = ${botId} AND workspace_id = ${user.workspaceId}`;
  if (!bot) throw new HttpError(404, 'That assistant was not found.', 'not_found');
  return bot;
}

export function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

export function clientIp(req: FastifyRequest): string {
  return req.ip;
}

export function noStore(reply: FastifyReply): void {
  reply.header('cache-control', 'no-store');
}
