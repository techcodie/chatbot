import { lookup } from 'node:dns/promises';
import { createWriteStream } from 'node:fs';
import { isIP } from 'node:net';
import { once } from 'node:events';
import { ExtractError, LIMITS } from './types';

/** True for loopback, private, link-local, CGNAT, multicast and other non-public addresses. */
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
  const v = ip.toLowerCase();
  if (v === '::1' || v === '::') return true;
  if (v.startsWith('fe80') || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('ff')) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (mapped?.[1]) return isPrivateAddress(mapped[1]);
  return false;
}

async function assertPublic(url: URL, allowPrivate: boolean): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ExtractError('bad protocol', 'Only http and https web addresses can be read.');
  if (allowPrivate) return;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) {
    throw new ExtractError(`blocked private address ${host}`, 'That address points to a private network, so Sutra will not read it.');
  }
}

function sameSite(a: URL, b: URL): boolean {
  const strip = (h: string) => h.replace(/^www\./, '');
  return strip(a.hostname) === strip(b.hostname);
}

async function fetchLimited(url: URL, allowPrivate: boolean, signal?: AbortSignal): Promise<{ url: URL; html: string } | null> {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    await assertPublic(current, allowPrivate);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    const onAbort = () => ctrl.abort();
    signal?.addEventListener('abort', onAbort);
    try {
      const res = await fetch(current, {
        redirect: 'manual',
        signal: ctrl.signal,
        headers: { 'user-agent': 'SutraBot/0.1 (+document reader)', accept: 'text/html,application/xhtml+xml' },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) return null;
        current = new URL(loc, current);
        continue;
      }
      if (!res.ok) return null;
      const type = res.headers.get('content-type') ?? '';
      if (!/text\/html|application\/xhtml/.test(type)) return null;
      const reader = res.body?.getReader();
      if (!reader) return null;
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > LIMITS.crawlMaxPageBytes) {
          await reader.cancel();
          break;
        }
        chunks.push(value);
      }
      return { url: current, html: Buffer.concat(chunks).toString('utf8') };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  return null;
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
    await assertPublic(url, allowPrivate);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    signal?.addEventListener('abort', () => ctrl.abort());
    try {
      const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow' });
      if (!res.ok) return null;
      const t = await res.text();
      return t.slice(0, 200_000);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}
