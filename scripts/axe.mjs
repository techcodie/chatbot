#!/usr/bin/env node
/**
 * Accessibility check with axe-core on the landing page, pricing, sign-in, every dashboard page, the share page,
 * the source viewer and the widget (open, and showing an answer), in dark and light. With billing on, it also scans
 * the billing states on a throwaway account (see billingStates below), which it removes at the end.
 *
 *   node scripts/axe.mjs [--theme dark|light] [--verbose]
 *
 * Prints one line per page with the count of serious and critical violations, then the details.
 * Exits with 2 when any serious or critical violation is found.
 */
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { chromium } from '@playwright/test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const WEB = process.env.AXE_WEB ?? 'http://localhost:4800';
const DEMO = process.env.AXE_DEMO ?? 'http://localhost:4802';
const args = process.argv.slice(2);
const themeArg = args.includes('--theme') ? args[args.indexOf('--theme') + 1] : null;
const verbose = args.includes('--verbose');
const themes = themeArg ? [themeArg] : ['dark', 'light'];

// /pricing and /app/billing show their real content only with BILLING_MODE=manual or razorpay on the API;
// with billing off they are the 404 page and the "not switched on" message.
const publicPages = ['/', '/pricing', '/login', '/signup', '/design', '/b/costume-atelier', '/no-such-page'];
const appPages = ['/app', '/app/documents', '/app/categories', '/app/faqs', '/app/unanswered', '/app/inbox', '/app/playground', '/app/appearance', '/app/install', '/app/keys', '/app/settings', '/app/billing', '/app/welcome?new=1'];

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

/** The operator's billing command on the local stack (apps/api: sutra-billing). */
function billingCli(...argv) {
  execFileSync('pnpm', ['--silent', '--filter', '@sutra/api', 'billing', ...argv], { cwd: ROOT, stdio: 'ignore' });
}

/**
 * The billing UI as a customer sees it. The demo session uses the sample workspace, which is exempt from billing, so
 * it never shows the meters, the plan choice, the banner, the Cancel dialog or a paused widget. This signs up a
 * throwaway account and walks it through those states with the billing command:
 *   trial (every section) → taking messages (the banner) → paused (the banner, and the widget on the share page)
 *   → a paid plan (the Cancel dialog open).
 * Needs BILLING_MODE=manual or razorpay on the API; skipped when billing is off.
 */
async function billingStates(context, theme) {
  const mode = await context.request.get(`${WEB.replace('4800', '4801')}/v1/billing/public`).then((r) => r.json()).catch(() => ({}));
  if (mode.mode !== 'manual' && mode.mode !== 'razorpay') {
    console.log('! billing is off on the API: billing states not scanned');
    return 0;
  }
  const stamp = `${Date.now().toString(36)}${theme}`;
  const email = `axe-${stamp}@example.test`;
  const workspace = `Axe Check ${stamp}`;
  let found = 0;
  try {
    const signup = await context.request.post(`${WEB}/api/auth/signup`, {
      headers: { 'x-sutra-csrf': '1' },
      data: { email, password: 'axe-check-password-123', name: 'Axe Check', workspace },
    });
    if (!signup.ok()) throw new Error(`throwaway sign-up failed: ${signup.status()}`);
    const bot = await context.request.post(`${WEB}/api/bots`, { headers: { 'x-sutra-csrf': '1' }, data: { name: 'Axe shop', allowedDomains: [] } });
    const { id } = await bot.json();
    const { slug } = await (await context.request.get(`${WEB}/api/bots/${id}`)).json();
    const page = await context.newPage();
    const visit = async (path, label) => {
      await page.goto(`${WEB}${path}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      found += await scan(page, label);
    };
    await visit('/app/billing', '/app/billing (trial: meters, plans, packs)');
    billingCli('set-used', email, '500');
    await visit('/app', '/app (banner: taking messages)');
    billingCli('pause', email);
    await visit('/app/billing', '/app/billing (banner: paused)');
    await visit(`/b/${slug}`, `share page, widget paused`);
    billingCli('set-plan', email, 'starter', 'monthly');
    await page.goto(`${WEB}/app/billing`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Cancel plan' }).click();
    await page.getByRole('dialog').waitFor();
    await page.waitForTimeout(400);
    found += await scan(page, '/app/billing (Cancel dialog open)');
    await page.close();
  } finally {
    // As e2e/global-teardown.ts does: the throwaway account and everything in its workspace.
    try {
      execFileSync('bash', [join(ROOT, 'scripts/psql.sh'), '-q', '-c', `BEGIN; DELETE FROM workspaces WHERE name = '${workspace}' AND NOT is_sample; DELETE FROM users WHERE email = '${email}'; COMMIT;`], { stdio: 'ignore' });
    } catch {
      console.log(`! could not remove the throwaway account ${email}; remove it by hand`);
    }
  }
  return found;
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

    // A fresh context: the throwaway account's session must not replace the demo one above.
    const billing = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: theme, reducedMotion: 'reduce' });
    await billing.addInitScript((t) => {
      try {
        localStorage.setItem('sutra-theme', t);
      } catch {}
    }, theme);
    total += await billingStates(billing, theme);
    await billing.close();
  }
} finally {
  await browser.close();
}
console.log(`\nTotal serious/critical: ${total}`);
process.exitCode = total ? 2 : 0;
