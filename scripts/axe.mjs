#!/usr/bin/env node
/**
 * Accessibility check with axe-core on the landing page, sign-in, every dashboard page, the share page,
 * the source viewer and the widget (open, and showing an answer), in dark and light.
 *
 *   node scripts/axe.mjs [--theme dark|light] [--verbose]
 *
 * Prints one line per page with the count of serious and critical violations, then the details.
 * Exits with 2 when any serious or critical violation is found.
 */
import AxeBuilder from '@axe-core/playwright';
import { chromium } from '@playwright/test';

const WEB = process.env.AXE_WEB ?? 'http://localhost:4800';
const DEMO = process.env.AXE_DEMO ?? 'http://localhost:4802';
const args = process.argv.slice(2);
const themeArg = args.includes('--theme') ? args[args.indexOf('--theme') + 1] : null;
const verbose = args.includes('--verbose');
const themes = themeArg ? [themeArg] : ['dark', 'light'];

const publicPages = ['/', '/login', '/signup', '/design', '/b/costume-atelier', '/no-such-page'];
const appPages = ['/app', '/app/documents', '/app/categories', '/app/faqs', '/app/unanswered', '/app/inbox', '/app/playground', '/app/appearance', '/app/install', '/app/keys', '/app/settings', '/app/welcome?new=1'];

async function sourceLink(context) {
  const res = await context.request.post(`${WEB.replace('4800', '4801')}/v1/ask`, {
    headers: { 'x-sutra-key': 'pk_live_costumeatelier0demo', origin: DEMO, 'content-type': 'application/json' },
    data: { question: 'How should I store a velvet costume?' },
  });
  const body = await res.json().catch(() => ({}));
  const token = body.cards?.[0]?.source?.viewerToken ?? null;
  return token ? `/source/${token}` : null;
}

async function scan(page, label, include) {
  let builder = new AxeBuilder({ page });
  if (include) builder = builder.include(include);
  const r = await builder.analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const minor = r.violations.filter((v) => !(v.impact === 'serious' || v.impact === 'critical'));
  console.log(`${bad.length ? '✗' : '✓'} ${label}: ${bad.length} serious/critical, ${minor.length} moderate/minor, ${r.passes.length} rules passed`);
  for (const v of bad) {
    console.log(`    [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length} element${v.nodes.length === 1 ? '' : 's'})`);
    for (const n of v.nodes.slice(0, verbose ? 10 : 3)) console.log(`        ${n.target.join(' ')} :: ${n.failureSummary?.split('\n').slice(1, 3).join(' ').slice(0, 220)}`);
  }
  if (verbose) for (const v of minor) console.log(`    (${v.impact}) ${v.id}: ${v.help} — ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`);
  return bad.length;
}

const browser = await chromium.launch();
let total = 0;
try {
  for (const theme of themes) {
    console.log(`\n== ${theme}`);
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: theme, reducedMotion: 'reduce' });
    await context.addInitScript((t) => {
      try {
        localStorage.setItem('sutra-theme', t);
      } catch {}
    }, theme);
    const page = await context.newPage();
    for (const p of publicPages) {
      await page.goto(`${WEB}${p}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(p === '/' ? 2500 : 400);
      total += await scan(page, p);
    }
    const src = await sourceLink(context);
    if (src) {
      await page.goto(`${WEB}${src}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1500);
      total += await scan(page, '/source/<token>');
    } else console.log('! no source link from /v1/ask');

    const res = await context.request.post(`${WEB}/api/auth/demo`, { headers: { 'x-sutra-csrf': '1' } });
    if (!res.ok()) throw new Error(`demo sign-in failed: ${res.status()}`);
    for (const p of appPages) {
      await page.goto(`${WEB}${p}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      total += await scan(page, p);
    }

    // The widget on the demo shop: closed, open (welcome), then showing an answer card.
    await page.goto(DEMO, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);
    total += await scan(page, 'demo shop, widget closed');
    await page.getByRole('button', { name: /Open chat with/ }).click();
    await page.waitForTimeout(600);
    total += await scan(page, 'demo shop, widget open');
    const box = page.getByRole('combobox', { name: 'Your question' });
    await box.fill('Price of a silk dupatta');
    await box.press('Enter');
    await page.locator('section.card').first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(800);
    total += await scan(page, 'demo shop, widget answer card');
    await context.close();
  }
} finally {
  await browser.close();
}
console.log(`\nTotal serious/critical: ${total}`);
process.exitCode = total ? 2 : 0;
