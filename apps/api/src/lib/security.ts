import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { PK_PREFIX, SK_PREFIX } from '@sutra/shared';
import { config } from '../config';

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Buf(s: string): Buffer {
  return createHash('sha256').update(s).digest();
}

export function newPublishableKey(): string {
  return PK_PREFIX + randomBytes(12).toString('hex');
}

export function newSecretKey(): string {
  return SK_PREFIX + randomBytes(24).toString('base64url');
}

/** Signs a small JSON payload (viewer links, visitor channels). Not encrypted: never put secrets inside. */
export function sign(payload: object, ttlSeconds: number): string {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString('base64url');
  const mac = createHmac('sha256', config.sessionSecret).update(body).digest('base64url').slice(0, 32);
  return `${body}.${mac}`;
}

export function verify<T extends object>(token: string): (T & { exp: number }) | null {
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const expect = createHmac('sha256', config.sessionSecret).update(body).digest('base64url').slice(0, 32);
  const a = Buffer.from(mac);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T & { exp: number };
    if (typeof data.exp !== 'number' || data.exp < Date.now() / 1000) return null;
    return data;
  } catch {
    return null;
  }
}

/** Normalises an allowed-domain entry: "https://www.shop.in/" -> "www.shop.in". Ports are kept. */
export function normalizeDomain(d: string): string {
  return d
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/\/.*$/, '');
}

/** True if a browser Origin is on the bot's allowed list ("*.shop.in" covers subdomains). */
/** localhost or 127.0.0.1, with any port: every developer tests there, and no visitor can reach it. */
export function isLoopbackDomain(d: string): boolean {
  return /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalizeDomain(d));
}

export function originAllowed(origin: string | undefined, allowed: string[]): boolean {
  if (!origin) return false;
  let host: string;
  try {
    host = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const own = new URL(config.publicUrl).host.toLowerCase();
  if (host === own) return true;
  for (const raw of allowed) {
    const d = normalizeDomain(raw);
    if (!d) continue;
    if (d === host) return true;
    if (d.startsWith('*.') && (host.endsWith(d.slice(1)) || host === d.slice(2))) return true;
    // "shop.in" also allows "www.shop.in".
    if (!d.includes(':') && host === `www.${d}`) return true;
  }
  return false;
}
