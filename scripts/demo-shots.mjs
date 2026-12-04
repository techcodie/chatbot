#!/usr/bin/env node
/**
 * Screenshots for DEMO.md that need a few steps first: "Why this answer?" with a question asked, a contact card,
 * and a follow-up question in the sample shop's widget. Dark theme, 1440 px, into demo-shots/demo-*.png.
 *
 *   node scripts/demo-shots.mjs        (web app on 4800, sample shop on 4802)
 */
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.SHOTS_BASE ?? 'http://localhost:4800';
const SHOP = process.env.SHOP_BASE ?? 'http://localhost:4802';
const OUT = join(ROOT, 'demo-shots');

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });
await context.addInitScript(() => {
  try {
    localStorage.setItem('sutra-theme', 'dark');
  } catch {}
});
const page = await context.newPage();
const shot = async (name, opts = {}) => {
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(OUT, `demo-${name}.png`), ...opts });
  console.log(`✓ demo-${name}.png`);
};

try {
  // "Why this answer?": the answer a visitor gets, then every step behind it.
  const res = await context.request.post(`${BASE}/api/auth/demo`, { headers: { 'x-sutra-csrf': '1' } });
  if (!res.ok()) throw new Error(`Demo sign-in failed: HTTP ${res.status()}`);
  await page.goto(`${BASE}/app/playground`, { waitUntil: 'networkidle' });
  await page.getByPlaceholder('Ask anything your visitors might ask…').fill('How do I get candle wax out of a costume?');
  await page.getByPlaceholder('Ask anything your visitors might ask…').press('Enter');
  await page.getByRole('heading', { name: 'What the visitor sees' }).waitFor({ timeout: 30_000 });
  await shot('why-this-answer', { fullPage: true });

  // The sample shop: a contact card, then a follow-up.
  await page.goto(SHOP, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /Open chat with/ }).click();
  const box = page.getByRole('combobox', { name: 'Your question' });
  const ask = async (q) => {
    const before = await page.locator('section.card').count();
    await box.fill(q);
    await box.press('Enter');
    await page.waitForFunction((n) => document.querySelectorAll('section.card').length > n || !!document.querySelector('[data-sutra-root]')?.shadowRoot?.querySelectorAll('section.card').length, before, { timeout: 30_000 }).catch(() => {});
    await page.locator('section.card').nth(before).waitFor({ timeout: 30_000 });
  };
  await ask('What is your phone number?');
  await shot('widget-contact-card');
  await ask('How much is the bridal lehenga rent?');
  await ask('and the sherwani?');
  await page.getByText(/Following up on/).last().waitFor({ timeout: 10_000 });
  await shot('widget-follow-up');
} finally {
  await browser.close();
}
