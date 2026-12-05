/**
 * The Appearance preview frame in a real browser, held as the dashboard holds it: a srcdoc frame sharing the page's
 * origin, with the built widget (pnpm build:widget first). Asks a question, rates and saves the answer, opens its
 * source and opens the closed chat, in every view. Fails on any request other than the page and widget.js, on
 * anything written to the page's storage, on speech recognition or a microphone reachable in the frame, on a widget
 * that loads although the storage swap was refused, and on a later 4 s timer that the greeting's short wait shortened.
 *
 *   pnpm --filter @sutra/web check:preview
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { THEME_PRESETS, type Appearance } from '@sutra/shared';
import { STYLE_DEFAULTS } from '../src/lib/appearance';
import { frameDocument, previewConfig, type PreviewView } from '../src/lib/widget-preview';

const BUNDLE = fileURLToPath(new URL('../../api/public/widget.js', import.meta.url));
const ORIGIN = 'http://localhost:4675';
const p = THEME_PRESETS.rani;
const look: Appearance = { preset: p.id, accent: p.accent, mode: p.mode, botName: 'Atelier Assistant', welcome: 'Namaste!', logoUrl: null, position: 'right', ...STYLE_DEFAULTS, nudge: 'Namaste! Looking for a costume?', follow: false };
const input = { appearance: look, quickButtons: [], suggestions: ['How do I care for a silk saree?', 'Price of a silk dupatta'], categories: [{ id: 'c1', name: 'Fabric care', swatch: 'silk' as const }], contact: true, voice: true };
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

readFileSync(BUNDLE); // fails early, with the path, when the widget has not been built
const browser = await chromium.launch();
let failed = 0;
const fail = (m: string) => {
  failed++;
  console.log(`FAIL ${m}`);
};

async function run(view: PreviewView, mode: 'bubble' | 'page', refuse = false): Promise<void> {
  const name = `${mode === 'page' ? 'page' : view}${refuse ? ' (storage swap refused)' : ''}`;
  const doc = frameDocument({ config: previewConfig(input), view, mode, site: null, now: Date.now() });
  const host = `<!doctype html><html><body style="margin:0"><iframe allow="microphone 'none'; camera 'none'" style="border:0;width:858px;height:732px" srcdoc="${esc(doc)}"></iframe></body></html>`;
  const ctx = await browser.newContext({ viewport: { width: 900, height: 760 }, reducedMotion: 'reduce' });
  const left: string[] = [];
  let loads = 0;
  await ctx.route('**/*', (r) => {
    const u = r.request().url();
    if (u === `${ORIGIN}/host.html`) return r.fulfill({ body: host, contentType: 'text/html; charset=utf-8' });
    if (u === `${ORIGIN}/widget.js`) {
      loads++;
      return r.fulfill({ path: BUNDLE, contentType: 'application/javascript; charset=utf-8' });
    }
    left.push(u);
    return r.abort();
  });
  if (refuse)
    await ctx.addInitScript(() => {
      try {
        Object.defineProperty(window, 'localStorage', { configurable: false, value: window.localStorage });
      } catch {
        // already fixed
      }
    });
  const page = await ctx.newPage();
  await page.goto(`${ORIGIN}/host.html`, { waitUntil: 'load' });
  await page.waitForTimeout(1200);
  const frame = page.frames()[1];
  const fl = page.frameLocator('iframe');
  if (!frame) throw new Error('no frame');
  if (refuse) {
    if (loads) fail(`${name}: the widget loaded`);
    if (!(await frame.evaluate(() => document.querySelector('.nope')?.textContent))) fail(`${name}: no line saying the preview cannot run`);
  } else {
    const voice = await frame.evaluate(async () => {
      const w = window as unknown as Record<string, unknown>;
      const gum = await navigator.mediaDevices?.getUserMedia({ audio: true }).then(
        () => 'granted',
        (e: Error) => e.name,
      );
      return { rec: !!(w.SpeechRecognition || w.webkitSpeechRecognition), gum };
    });
    if (voice.rec || voice.gum === 'granted') fail(`${name}: speech recognition or the microphone is reachable`);
    if (view === 'closed') {
      if (!(await fl.locator('.nudge').count())) fail(`${name}: no greeting bubble`);
      const later = await frame.evaluate(() => new Promise<number>((r) => { const t0 = performance.now(); setTimeout(() => r(performance.now() - t0), 4000); }));
      if (later < 3900) fail(`${name}: a later 4 s timer ran after ${Math.round(later)} ms`);
      await fl.locator('.launcher').first().click();
      await page.waitForTimeout(600);
    }
    if (mode !== 'page') {
      const box = fl.getByRole('combobox').first();
      await box.fill('How do I care for a silk saree?');
      await box.press('Enter');
      await page.waitForTimeout(1500);
      if (!(await fl.locator('.card').count())) fail(`${name}: no answer card`);
      for (const sel of ['button[aria-label*="helpful" i]', 'button[aria-label*="save" i]']) {
        const b = fl.locator(sel).first();
        if (await b.count()) await b.click();
      }
      const chip = fl.getByRole('button', { name: /Care Guide/ }).first();
      if (await chip.count()) {
        await chip.click();
        await page.waitForTimeout(900);
      }
    }
  }
  const storage = await page.evaluate(async () => ({ local: Object.keys(localStorage), session: Object.keys(sessionStorage), idb: ((await indexedDB.databases?.()) ?? []).map((d) => d.name) }));
  if (storage.local.length || storage.session.length || storage.idb.length) fail(`${name}: wrote to the page's storage ${JSON.stringify(storage)}`);
  if (left.length) fail(`${name}: requests left the page: ${left.join(', ')}`);
  console.log(`${name}: checked`);
  await ctx.close();
}

for (const view of ['welcome', 'answer', 'closed'] as const) await run(view, 'bubble');
await run('answer', 'page');
await run('welcome', 'bubble', true);
await browser.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exitCode = failed ? 1 : 0;
