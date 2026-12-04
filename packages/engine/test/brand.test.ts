/**
 * "Match my website" against a small website served by this test: the theme-color tag, a CSS custom
 * property, the buttons and the logo each decide the brand in turn, and a grey page, a private address
 * and an oversized page are refused in plain words. Only the private-address tests read with
 * allowPrivate false; the rest need it to reach this local server.
 */
import { EventEmitter } from 'node:events';
import http, { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import { createCanvas } from '@napi-rs/canvas';
import { contrast, deltaOk, parseColor, type Palette, type RGB } from '@sutra/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { scanBrand } from '../src/brand';
import { safeGet } from '../src/extract/crawl';
import { ExtractError } from '../src/extract/types';

const TEAL: RGB = [15, 118, 110];

/** A 180px app icon: a teal disc on white with a small orange square, so teal is its biggest coloured part. */
function iconPng(): Buffer {
  const canvas = createCanvas(180, 180);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 180, 180);
  ctx.fillStyle = '#0F766E';
  ctx.beginPath();
  ctx.arc(90, 90, 70, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#B4530B';
  ctx.fillRect(80, 80, 20, 20);
  return canvas.toBuffer('image/png');
}

/** A JPEG all in teal. */
function tealJpeg(width: number, height: number): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0F766E';
  ctx.fillRect(0, 0, width, height);
  return canvas.encodeSync('jpeg', 92);
}

/**
 * A teal JPEG wider than the 2048 pixels the scan decodes, disguised: a restart marker (RST0, which has
 * no length) straight after the start, then an APP1 segment of the largest size that hides a decoy
 * 16x16 frame header. The decoder steps over RST0 and the APP1 segment and reads the real frame header;
 * a reader that takes the two bytes after RST0 (FF E1) as its length lands on the decoy.
 */
function disguisedJpeg(): Buffer {
  const real = tealJpeg(2100, 4);
  const app1 = Buffer.alloc(4 + 65533);
  app1.writeUInt16BE(0xffe1, 0);
  app1.writeUInt16BE(0xffff, 2);
  // That reader lands 2 + 2 + 0xFFE1 bytes into the file; this segment starts 4 bytes in, after SOI and RST0.
  Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x10, 0x03]).copy(app1, 2 + 2 + 0xffe1 - 4);
  return Buffer.concat([real.subarray(0, 2), Buffer.from([0xff, 0xd0]), app1, real.subarray(2)]);
}

type FakeRoute = { status: number; headers: Record<string, string>; body?: string };

/**
 * A public website at 203.0.113.10 (a documentation address, so there is no DNS lookup) that answers
 * each path from `routes`, standing in for http.request until the test ends. Other addresses get a
 * real request.
 */
function fakePublicSite(routes: Record<string, FakeRoute>): void {
  const real = http.request.bind(http) as (...args: unknown[]) => http.ClientRequest;
  const request = (...args: unknown[]): http.ClientRequest => {
    const [url, , onResponse] = args;
    if (!(url instanceof URL) || url.hostname !== '203.0.113.10') return real(...args);
    const route = routes[url.pathname] ?? { status: 404, headers: { 'content-type': 'text/plain' }, body: 'Not found' };
    const res = Object.assign(new PassThrough(), { statusCode: route.status, headers: route.headers });
    const req = new EventEmitter();
    const fake = Object.assign(req, {
      end() {
        setImmediate(() => {
          (onResponse as (r: http.IncomingMessage) => void)(res as unknown as http.IncomingMessage);
          res.end(route.body ?? '', () => req.emit('close'));
        });
        return fake;
      },
      destroy(err?: Error) {
        if (err) req.emit('error', err);
        req.emit('close');
        return fake;
      },
    });
    return fake as unknown as http.ClientRequest;
  };
  vi.spyOn(http, 'request').mockImplementation(request as typeof http.request);
}

function page(head: string, body = ''): string {
  return `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;
}

/** A stylesheet that makes the most of var(): each of its declarations puts a long run of `word` in sixteen times. */
function amplifiedCss(word: string, declarations: number): string {
  const long = `${word} `.repeat(Math.floor(199 / (word.length + 1)));
  const refs = 'var(--a)'.repeat(16);
  return `:root { --a: ${long} }\n.x { ${Array.from({ length: declarations }, (_, i) => `--z${i}: ${refs}`).join('; ')} }`;
}

const HTML = 'text/html; charset=utf-8';
const CSS = 'text/css; charset=utf-8';

function website(): Record<string, { type: string; body: string | Buffer }> {
  return {
    // theme-color green against a blue custom property: the tag wins.
    '/theme.html': {
      type: HTML,
      body: page(
        '<title>Home · Hariyali Rentals</title><meta name="theme-color" content="#2F6B3A"><meta property="og:site_name" content="Hariyali Rentals">' +
          '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;600&family=Lora&display=swap">' +
          '<link rel="stylesheet" href="/theme.css"><link rel="stylesheet" href="/missing.css">',
        '<a href="/">Home</a>',
      ),
    },
    '/theme.css': { type: CSS, body: ':root { --brand: #1D4ED8; } body { background: #ffffff; color: #222222; font-family: Lora, Georgia, serif; }' },
    // No tag: an orange --color-primary against blue buttons. The dark-mode block must not count.
    '/var.html': { type: HTML, body: page('<title>  Marigold\n   Studio </title><link rel="stylesheet" href="/var.css">', '<button class="cta">Book a fitting</button>') },
    '/var.css': {
      type: CSS,
      body: `/* The brand lives in a custom property { not in this comment } */
        :root { --color-primary: #B4530B; --gap: 4px }
        .button, button { background-color: #1D4ED8; color: #fff }
        body { background: #FFF8EC; font: 400 16px/1.6 "Merriweather", Georgia, serif }
        @media (prefers-color-scheme: dark) { :root { --color-primary: #FDBA74 } body { background: #1a1a1a } }`,
    },
    // Neither: pink buttons (and a pink nav, styled inline) against blue links on a dark page.
    '/button.html': {
      type: HTML,
      body: page(
        `<title>Rani Boutique</title><style>
          body { background: #101418; color: #E8E8E8 }
          .btn-primary { background: #A3215F; color: #fff }
          a { color: #3B82F6 }
          .card { border: 1px solid #0F766E }
          .hero { background: url("data:image/svg+xml;utf8,<svg fill='%23ff0000'>{}</svg>") no-repeat }
        </style>`,
        '<nav style="background-color: #A3215F"><a href="/">Home</a></nav><a class="btn-primary" href="/book">Book</a>',
      ),
    },
    // Greys only in the CSS: the colour comes from the apple-touch-icon.
    '/logo.html': {
      type: HTML,
      body: page(
        '<title>Teal Tailors</title><link rel="apple-touch-icon" sizes="180x180" href="/icon.png">' +
          '<style>body { background: #ffffff; color: #333333 } a { color: #555555 } .btn { background: #222222 }</style>',
      ),
    },
    // The app manifest names the colour, the page's background and the icon.
    '/manifest.html': { type: HTML, body: page('<link rel="manifest" href="/site.webmanifest">') },
    '/site.webmanifest': {
      type: 'application/manifest+json',
      body: JSON.stringify({
        name: 'Peacock Tailors',
        short_name: 'Peacock',
        theme_color: '#7C3AED',
        background_color: '#F6F8EF',
        icons: [
          { src: '/tiny.png', sizes: '48x48', type: 'image/png' },
          { src: '/icon.png', sizes: '180x180', type: 'image/png' },
        ],
      }),
    },
    '/icon.png': { type: 'image/png', body: iconPng() },
    // A manifest without a theme colour still gives the page's background, the name and the icon; the brand comes from the CSS.
    '/plain-manifest.html': { type: HTML, body: page('<link rel="manifest" href="/plain.webmanifest"><style>.btn { background: #A3215F }</style>') },
    '/plain.webmanifest': {
      type: 'application/manifest+json',
      body: JSON.stringify({ name: 'Rani Boutique', background_color: '#101418', icons: [{ src: '/icon.png', sizes: '180x180', type: 'image/png' }] }),
    },
    // A JPEG app icon is read like a PNG one; one too large to decode is left alone, however it is disguised.
    '/jpeg.html': { type: HTML, body: page('<link rel="apple-touch-icon" href="/icon.jpg"><style>body { background: #ffffff }</style>') },
    '/icon.jpg': { type: 'image/jpeg', body: tealJpeg(64, 64) },
    '/disguised.html': { type: HTML, body: page('<link rel="apple-touch-icon" href="/disguised.jpg"><style>.btn { background: #A3215F }</style>') },
    '/disguised.jpg': { type: 'image/jpeg', body: disguisedJpeg() },
    // Hostile pages: green buttons first, then a pink --brand that would win, read only after a flood of work.
    '/many-styles.html': {
      type: HTML,
      body: page(`<style>.btn { background: #2F6B3A }</style>${'<style></style>'.repeat(1000)}<style>:root { --brand: #A3215F }</style>`),
    },
    '/amplified.html': { type: HTML, body: page('<style>.btn { background: #2F6B3A }</style><link rel="stylesheet" href="/amplified.css">') },
    '/amplified.css': { type: CSS, body: `${amplifiedCss('solid', 2000)}\n:root { --brand: #A3215F }` },
    // A font address naming 200,000 families.
    '/font-flood.html': {
      type: HTML,
      body: page(`<meta name="theme-color" content="#2F6B3A"><link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Poppins${'|A'.repeat(200_000)}">`),
    },
    '/grey.html': {
      type: HTML,
      body: page(
        '<meta name="theme-color" content="#ffffff"><style>body { background: #f5f5f5; color: #222 } .btn { background: #333 } a { color: black } header { background: rgba(0, 0, 0, 0.8) }</style>',
      ),
    },
    '/big.html': { type: HTML, body: page('<meta name="theme-color" content="#2F6B3A">', 'x'.repeat(1.6 * 1024 * 1024)) },
  };
}

let server: Server;
let port = 0;
let base = '';
/** Every path the local website was asked for, so a test can show that a refused address was never reached. */
const asked: string[] = [];

beforeAll(async () => {
  const files = website();
  server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    asked.push(path);
    const file = files[path];
    if (!file) res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    else res.writeHead(200, { 'content-type': file.type }).end(file.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Reads a page of the local website, which only a scan allowed to reach private addresses can do. */
const scan = (path: string) => scanBrand(`${base}${path}`, { allowPrivate: true });

function readablePalette(p: Palette): void {
  const [bg, surface, text, muted] = [p.bg, p.surface, p.text, p.muted].map((c) => parseColor(c)!) as [RGB, RGB, RGB, RGB];
  for (const ground of [bg, surface]) {
    expect(contrast(text, ground)).toBeGreaterThanOrEqual(7);
    expect(contrast(muted, ground)).toBeGreaterThanOrEqual(4.5);
  }
}

describe('scanBrand', () => {
  it('takes the theme-color tag over a CSS custom property, and reads the name and the Google font', async () => {
    const s = await scan('/theme.html');
    expect(s.url).toBe(`${base}/theme.html`);
    expect(s.brand).toBe('#2f6b3a');
    expect(s.alternatives).toEqual(['#1d4ed8']);
    expect(s.evidence).toEqual([
      { hex: '#2f6b3a', source: 'theme-color tag' },
      { hex: '#1d4ed8', source: '--brand in your CSS' },
    ]);
    expect(s.siteName).toBe('Hariyali Rentals');
    // Both families are loaded from Google Fonts; the body uses Lora.
    expect(s.font).toEqual({ family: 'Lora', source: 'Google Fonts' });
    expect(s.mode).toBe('light');
    expect(s.palette.surface).toBe('#ffffff');
    readablePalette(s.palette);
    expect(s.logoUrl).toBeNull();
  });

  it('takes a brand custom property over the buttons when there is no tag, leaving the dark-mode look out', async () => {
    const s = await scan('/var.html');
    expect(s.brand).toBe('#b4530b');
    expect(s.alternatives).toEqual(['#1d4ed8']);
    expect(s.evidence).toEqual([
      { hex: '#b4530b', source: '--color-primary in your CSS' },
      { hex: '#1d4ed8', source: 'buttons' },
    ]);
    expect(s.siteName).toBe('Marigold Studio');
    expect(s.font).toEqual({ family: 'Merriweather', source: 'your CSS' });
    // The page's own cream background is kept, not the dark-mode one.
    expect(s).toMatchObject({ mode: 'light', palette: { mode: 'light', bg: '#fff8ec' } });
    readablePalette(s.palette);
  });

  it('takes the button colour when there is neither, and follows a dark page', async () => {
    const s = await scan('/button.html');
    expect(s.brand).toBe('#a3215f');
    expect(s.alternatives).toEqual(['#3b82f6', '#0f766e']);
    expect(s.evidence).toEqual(
      expect.arrayContaining([
        { hex: '#a3215f', source: 'buttons' },
        { hex: '#a3215f', source: 'header' },
        { hex: '#3b82f6', source: 'links' },
      ]),
    );
    expect(s).toMatchObject({ mode: 'dark', palette: { mode: 'dark', bg: '#101418' } });
    readablePalette(s.palette);
  });

  it('takes the colour of the logo when the CSS has none', async () => {
    const s = await scan('/logo.html');
    expect(deltaOk(parseColor(s.brand)!, TEAL)).toBeLessThan(0.01);
    expect(s.evidence).toEqual([{ hex: s.brand, source: 'logo' }]);
    expect(s.alternatives).toEqual([]);
    // The widget shows https logos only, and this test website is plain http.
    expect(s.logoUrl).toBeNull();
    expect(s.mode).toBe('light');
  });

  it("reads the app manifest: its theme colour, the page's background, the name and the large icon", async () => {
    const s = await scan('/manifest.html');
    expect(s.brand).toBe('#7c3aed');
    expect(s.evidence).toContainEqual({ hex: '#7c3aed', source: 'app manifest' });
    // The 180px icon was read (the 48px one is too small to try).
    const logo = s.evidence.find((e) => e.source === 'logo');
    expect(deltaOk(parseColor(logo?.hex ?? '')!, TEAL)).toBeLessThan(0.01);
    expect(s.alternatives).toEqual([logo?.hex]);
    expect(s.siteName).toBe('Peacock Tailors');
    expect(s).toMatchObject({ mode: 'light', palette: { bg: '#f6f8ef' } });
  });

  it('takes the brand from the CSS when the manifest has no theme colour, and still uses its background and name', async () => {
    const s = await scan('/plain-manifest.html');
    expect(s.brand).toBe('#a3215f');
    expect(s.evidence.map((e) => e.source)).not.toContain('app manifest');
    expect(s.siteName).toBe('Rani Boutique');
    expect(s).toMatchObject({ mode: 'dark', palette: { mode: 'dark', bg: '#101418' } });
    readablePalette(s.palette);
  });

  it('reads a JPEG icon, but never decodes one over 2048 pixels, even with its size hidden behind a marker that has no length', async () => {
    const jpeg = await scan('/jpeg.html');
    expect(deltaOk(parseColor(jpeg.brand)!, TEAL)).toBeLessThan(0.02);
    expect(jpeg.evidence).toEqual([{ hex: jpeg.brand, source: 'logo' }]);

    const disguised = await scan('/disguised.html');
    expect(asked).toContain('/disguised.jpg');
    expect(disguised.brand).toBe('#a3215f');
    expect(disguised.evidence).toEqual([{ hex: '#a3215f', source: 'buttons' }]);
  });

  it('says so in plain words when a page has only greys', async () => {
    const err = await scan('/grey.html').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExtractError);
    expect(err).toMatchObject({ friendly: 'We could not find brand colours on that page. Pick a fabric or set the accent yourself.' });
  });

  it('refuses private addresses unless they are allowed', async () => {
    for (const url of [`${base}/theme.html`, `http://localhost:${port}/theme.html`]) {
      await expect(scanBrand(url, { allowPrivate: false }), url).rejects.toMatchObject({ friendly: expect.stringContaining('private network') });
    }
  });

  it('refuses a public page that redirects to a private address, without reaching it', async () => {
    fakePublicSite({ '/': { status: 302, headers: { location: `${base}/theme.html` } } });
    asked.length = 0;
    await expect(scanBrand('http://203.0.113.10/', { allowPrivate: false })).rejects.toMatchObject({ friendly: expect.stringContaining('private network') });
    expect(asked).toEqual([]);
  });

  it("skips a public page's stylesheet and icon that redirect to a private address, without reaching them", async () => {
    fakePublicSite({
      '/': {
        status: 200,
        headers: { 'content-type': HTML },
        body: page('<meta name="theme-color" content="#2F6B3A"><link rel="stylesheet" href="/site.css"><link rel="apple-touch-icon" href="/touch.png">'),
      },
      '/site.css': { status: 301, headers: { location: `${base}/var.css` } },
      '/touch.png': { status: 302, headers: { location: `${base}/icon.png` } },
    });
    asked.length = 0;
    const s = await scanBrand('http://203.0.113.10/', { allowPrivate: false });
    // The local stylesheet (orange and blue) and icon (teal) would have added alternatives.
    expect(s).toMatchObject({ brand: '#2f6b3a', alternatives: [], evidence: [{ hex: '#2f6b3a', source: 'theme-color tag' }] });
    expect(asked).toEqual([]);
  });

  it('bounds the work a hostile page can cause: past a thousand <style> blocks, or once its CSS has cost enough, the rest is left unread', async () => {
    for (const path of ['/many-styles.html', '/amplified.html']) {
      const s = await scan(path);
      expect(s.brand, path).toBe('#2f6b3a');
      expect(s.evidence, path).toEqual([{ hex: '#2f6b3a', source: 'buttons' }]);
    }
  });

  it('names the first font of an address that lists a flood of them', async () => {
    const s = await scan('/font-flood.html');
    expect(s.font).toEqual({ family: 'Poppins', source: 'Google Fonts' });
  });

  it('refuses a page over 1.5 MB', async () => {
    await expect(scan('/big.html')).rejects.toMatchObject({ message: 'page too large', friendly: expect.stringContaining('larger than 1.5 MB') });
  });

  it('refuses addresses that are not web pages, in plain words', async () => {
    await expect(scanBrand('not a web address', { allowPrivate: true })).rejects.toMatchObject({ friendly: 'That web address is not valid.' });
    await expect(scanBrand('ftp://example.com/menu', { allowPrivate: true })).rejects.toMatchObject({ friendly: 'Only http and https web addresses can be read.' });
    await expect(scan('/site.webmanifest')).rejects.toMatchObject({ friendly: expect.stringContaining('not a web page') });
    await expect(scan('/nowhere.html')).rejects.toMatchObject({ friendly: expect.stringContaining('answered 404') });
  });
});

describe('the guarded GET under the scan deadline', () => {
  const options = (signal: AbortSignal) => ({ allowPrivate: true, accept: 'text/html', maxBytes: 1024 * 1024, timeoutMs: 5000, signal });

  it('starts no request once the deadline has passed', async () => {
    asked.length = 0;
    await expect(safeGet(new URL(`${base}/theme.html`), options(AbortSignal.abort()))).rejects.toThrow();
    expect(asked).toEqual([]);
  });

  it('starts no request when the deadline passes while the address is being checked', async () => {
    const deadline = new AbortController();
    asked.length = 0;
    // Queued before safeGet starts, this runs while safeGet waits for the address check, before it sends the request.
    queueMicrotask(() => deadline.abort());
    await expect(safeGet(new URL(`${base}/theme.html`), options(deadline.signal))).rejects.toThrow('aborted');
    expect(asked).toEqual([]);
  });
});
