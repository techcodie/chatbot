import { lookup as dnsLookupCb, type LookupAddress } from 'node:dns';
import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { createWriteStream } from 'node:fs';
import { isIP } from 'node:net';
import { once } from 'node:events';
import { ExtractError, LIMITS } from './types';

/** Expands an IPv6 address to 8 hextets (an embedded dotted IPv4 tail counts as two). Null if malformed. */
function ipv6Hextets(ip: string): number[] | null {
  let v = ip.toLowerCase().replace(/%.*$/, '');
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (dotted?.[1]) {
    const q = dotted[1].split('.').map(Number);
    if (q.length !== 4 || q.some((n) => !(n >= 0 && n <= 255))) return null;
    v = v.slice(0, -dotted[1].length) + `${((q[0]! << 8) | q[1]!).toString(16)}:${((q[2]! << 8) | q[3]!).toString(16)}`;
  }
  const halves = v.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const parts = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  const out = parts.map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN));
  return out.length === 8 && out.every((n) => Number.isFinite(n)) ? out : null;
}

/** True for loopback, private, link-local, CGNAT, multicast and other non-public addresses, in any spelling. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const p = ip.split('.').map(Number) as [number, number, number, number];
    const [a, b] = p;
    return (
      a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const h = ipv6Hextets(ip);
  if (!h) return true; // unparseable: refuse
  const v4 = () => `${h[6]! >> 8}.${h[6]! & 255}.${h[7]! >> 8}.${h[7]! & 255}`;
  const zeros = (n: number) => h.slice(0, n).every((x) => x === 0);
  // ::, ::1 and IPv4-compatible ::a.b.c.d
  if (zeros(6)) return h[6] === 0 && h[7]! <= 1 ? true : isPrivateAddress(v4());
  // IPv4-mapped ::ffff:a.b.c.d (also written ::ffff:7f00:1) and SIIT ::ffff:0:a.b.c.d
  if (zeros(5) && h[5] === 0xffff) return isPrivateAddress(v4());
  if (zeros(4) && h[4] === 0xffff && h[5] === 0) return isPrivateAddress(v4());
  // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
  if (h[0] === 0x64 && h[1] === 0xff9b) return isPrivateAddress(v4());
  const first = h[0]!;
  if ((first & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((first & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((first & 0xff00) === 0xff00) return true; // multicast
  if (first === 0x2001 && h[1] === 0x0db8) return true; // documentation
  return false;
}

async function assertPublic(url: URL, allowPrivate: boolean): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ExtractError('bad protocol', 'Only http and https web addresses can be read.');
  if (allowPrivate) return;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [{ address: host }] : await dnsLookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) {
    throw new ExtractError(`blocked private address ${host}`, 'That address points to a private network, so Sutra will not read it.');
  }
}

/**
 * DNS lookup used for the actual connection: refuses private addresses at connect time, so a
 * name that resolves differently the second time (DNS rebinding) cannot reach the private network.
 */
function guardedLookup(allowPrivate: boolean): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookupCb(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, '', 4);
      const list = (addresses as unknown as LookupAddress[]).filter((a) => allowPrivate || !isPrivateAddress(a.address));
      if (!list.length) return callback(Object.assign(new Error(`blocked private address ${hostname}`), { code: 'EPRIVATE' }), '', 4);
      if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
      callback(null, list[0]!.address, list[0]!.family);
    });
  };
}

export interface Got {
  status: number;
  location: string | null;
  type: string;
  body: Buffer;
  /** The response was longer than maxBytes: `body` holds only its start, so a caller can refuse it. */
  truncated: boolean;
}

export interface GetOptions {
  allowPrivate: boolean;
  accept: string;
  maxBytes: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** One GET without following redirects, with a time limit, a size limit and the connect-time address guard. */
function getOnce(url: URL, opts: GetOptions): Promise<Got> {
  return new Promise((resolve, reject) => {
    // A signal that is already aborted never calls the listener added below, so the request would run to its own time limit.
    if (opts.signal?.aborted) return reject(new Error('aborted'));
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request(
      url,
      {
        method: 'GET',
        headers: { 'user-agent': 'SutraBot/0.1 (+document reader)', accept: opts.accept },
        lookup: guardedLookup(opts.allowPrivate),
        timeout: opts.timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let truncated = false;
        res.on('data', (c: Buffer) => {
          total += c.length;
          if (total > opts.maxBytes) {
            truncated = true;
            res.destroy();
            return;
          }
          chunks.push(c);
        });
        const done = () =>
          resolve({
            status: res.statusCode ?? 0,
            location: typeof res.headers.location === 'string' ? res.headers.location : null,
            type: String(res.headers['content-type'] ?? ''),
            body: Buffer.concat(chunks),
            truncated,
          });
        res.on('end', done);
        res.on('close', done);
        res.on('error', reject);
      },
    );
    const timer = setTimeout(() => req.destroy(new Error('timeout')), opts.timeoutMs);
    const onAbort = () => req.destroy(new Error('aborted'));
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.on('close', () => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    });
    req.end();
  });
}

/**
 * GET with up to 5 redirects, checking every hop. Null when the redirects run out or point nowhere.
 * Also used by the brand scan (../brand.ts) for a page and its stylesheets, manifest and icon.
 */
export async function safeGet(url: URL, opts: GetOptions): Promise<{ url: URL; got: Got } | null> {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    // The caller's deadline may pass between hops: stop rather than start another request.
    opts.signal?.throwIfAborted();
    await assertPublic(current, opts.allowPrivate);
    const got = await getOnce(current, opts);
    if (got.status >= 300 && got.status < 400) {
      if (!got.location) return null;
      current = new URL(got.location, current);
      continue;
    }
    return { url: current, got };
  }
  return null;
}

async function fetchLimited(url: URL, allowPrivate: boolean, signal?: AbortSignal): Promise<{ url: URL; html: string } | null> {
  try {
    const r = await safeGet(url, { allowPrivate, accept: 'text/html,application/xhtml+xml', maxBytes: LIMITS.crawlMaxPageBytes, timeoutMs: 10_000, signal });
    if (!r || r.got.status < 200 || r.got.status >= 300) return null;
    if (!/text\/html|application\/xhtml/.test(r.got.type)) return null;
    return { url: r.url, html: r.got.body.toString('utf8') };
  } catch {
    return null;
  }
}

function sameSite(a: URL, b: URL): boolean {
  const strip = (h: string) => h.replace(/^www\./, '');
  return strip(a.hostname) === strip(b.hostname);
}

function robotsDisallows(robots: string): string[] {
  const out: string[] = [];
  let applies = false;
  for (const raw of robots.split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const val = m[2]!.trim();
    if (key === 'user-agent') applies = val === '*' || /sutra/i.test(val);
    else if (applies && key === 'disallow' && val) out.push(val);
  }
  return out;
}

function stripHeavy(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
}

function links(html: string, base: URL): URL[] {
  const out: URL[] = [];
  const re = /<a\s[^>]*href\s*=\s*["']([^"'#]+)[^"']*["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    try {
      const u = new URL(m[1]!, base);
      u.hash = '';
      if (/\.(pdf|jpe?g|png|gif|webp|svg|zip|mp4|mp3|docx?|xlsx?|pptx?|css|js|ico)$/i.test(u.pathname)) continue;
      out.push(u);
    } catch {
      // ignore malformed links
    }
  }
  return out;
}

export interface CrawlResult {
  pages: number;
  title: string;
  pageList: { url: string; title: string }[];
}

/**
 * Same-domain crawl, breadth first, up to `maxPages`. Writes a JSON-lines snapshot to `outPath`.
 * Refuses private addresses unless `allowPrivate` (local development only).
 */
export async function crawlSite(
  start: string,
  outPath: string,
  opts: { maxPages?: number; allowPrivate?: boolean; signal?: AbortSignal; onPage?: (n: number, url: string) => void } = {},
): Promise<CrawlResult> {
  let startUrl: URL;
  try {
    startUrl = new URL(start);
  } catch {
    throw new ExtractError('bad url', 'That web address is not valid.');
  }
  const maxPages = Math.min(opts.maxPages ?? LIMITS.crawlMaxPages, 200);
  const allowPrivate = opts.allowPrivate ?? false;
  await assertPublic(startUrl, allowPrivate);
  let disallow: string[] = [];
  const robots = await fetchText(new URL('/robots.txt', startUrl), allowPrivate, opts.signal);
  if (robots) disallow = robotsDisallows(robots);
  const out = createWriteStream(outPath, { encoding: 'utf8' });
  const seen = new Set<string>();
  const queue: URL[] = [startUrl];
  const pageList: { url: string; title: string }[] = [];
  let siteTitle = '';
  while (queue.length && pageList.length < maxPages) {
    opts.signal?.throwIfAborted();
    const u = queue.shift()!;
    const key = u.origin + u.pathname.replace(/\/$/, '') + u.search;
    if (seen.has(key)) continue;
    seen.add(key);
    if (disallow.some((d) => u.pathname.startsWith(d))) continue;
    const got = await fetchLimited(u, allowPrivate, opts.signal);
    if (!got || !sameSite(got.url, startUrl)) continue;
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(got.html);
    const title = (titleMatch?.[1] ?? '').replace(/\s+/g, ' ').trim();
    if (!siteTitle) siteTitle = title;
    const html = stripHeavy(got.html);
    if (!out.write(JSON.stringify({ url: got.url.href, title, html }) + '\n')) await once(out, 'drain');
    pageList.push({ url: got.url.href, title });
    opts.onPage?.(pageList.length, got.url.href);
    for (const l of links(got.html, got.url)) {
      if (sameSite(l, startUrl) && !seen.has(l.origin + l.pathname.replace(/\/$/, '') + l.search)) queue.push(l);
    }
  }
  out.end();
  await once(out, 'finish');
  if (!pageList.length) throw new ExtractError('no pages', 'No readable pages were found at that address.');
  return { pages: pageList.length, title: siteTitle || startUrl.hostname, pageList };
}

async function fetchText(url: URL, allowPrivate: boolean, signal?: AbortSignal): Promise<string | null> {
  try {
    const r = await safeGet(url, { allowPrivate, accept: 'text/plain', maxBytes: 200_000, timeoutMs: 5000, signal });
    if (!r || r.got.status < 200 || r.got.status >= 300) return null;
    return r.got.body.toString('utf8');
  } catch {
    return null;
  }
}
