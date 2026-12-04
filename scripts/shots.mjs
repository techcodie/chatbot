#!/usr/bin/env node
/**
 * Visual self-check: screenshots of pages at 1440 and 390 px, dark and light, into demo-shots/.
 *
 *   node scripts/shots.mjs [--demo] [--only 1440|390] [--theme dark|light] [--wait ms] [--full] /path[::name] ...
 *
 * --demo signs in to the sample workspace first. Console errors and failed requests are printed.
 */
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.SHOTS_BASE ?? 'http://localhost:4800';
const OUT = join(ROOT, 'demo-shots');
mkdirSync(OUT, { recursive: true });

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return null;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const has = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
};
const demo = has('--demo');
const full = has('--full');
const only = flag('--only');
const onlyTheme = flag('--theme');
const wait = Number(flag('--wait') ?? 600);
const widths = only ? [Number(only)] : [1440, 390];
const themes = onlyTheme ? [onlyTheme] : ['dark', 'light'];
const pages = args.map((a) => {
  const i = a.lastIndexOf('::');
  const path = i >= 0 ? a.slice(0, i) : a;
  const name = i >= 0 ? a.slice(i + 2) : null;
  return { path, name: name ?? (path === '/' ? 'landing' : path.replace(/^\//, '').replace(/[/?=&%]+/g, '-').slice(0, 60)) };
});
if (!pages.length) {
  console.error('Give at least one path.');
  process.exit(1);
}

const browser = await chromium.launch();
let failures = 0;
try {
  for (const theme of themes) {
    for (const width of widths) {
      const context = await browser.newContext({
        viewport: { width, height: width < 600 ? 844 : 900 },
        deviceScaleFactor: width < 600 ? 2 : 1,
        colorScheme: theme,
        reducedMotion: 'reduce',
      });
      await context.addInitScript((t) => {
        try {
          localStorage.setItem('sutra-theme', t);
        } catch {}
      }, theme);
      if (demo) {
        const res = await context.request.post(`${BASE}/api/auth/demo`, { headers: { 'x-sutra-csrf': '1' } });
        if (!res.ok()) throw new Error(`Demo sign-in failed: ${res.status()}`);
      }
      const page = await context.newPage();
      const problems = [];
      page.on('console', (m) => {
        if (m.type() === 'error') problems.push(`console: ${m.text().slice(0, 240)}`);
      });
      page.on('pageerror', (e) => problems.push(`pageerror: ${String(e).slice(0, 240)}`));
      page.on('response', (r) => {
        if (r.status() >= 400 && !r.url().includes('favicon')) problems.push(`HTTP ${r.status()} ${r.url().replace(BASE, '')}`);
      });
      for (const p of pages) {
        problems.length = 0;
        await page.goto(`${BASE}${p.path}`, { waitUntil: 'networkidle', timeout: 45_000 }).catch((e) => problems.push(`goto: ${e.message.split('\n')[0]}`));
        await page.evaluate(() => document.fonts?.ready).catch(() => {});
        await page.waitForTimeout(wait);
        const file = join(OUT, `${p.name}-${width}-${theme}.png`);
        await page.screenshot({ path: file, fullPage: full || width < 600 });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).catch(() => 0);
        if (overflow > 1) problems.push(`horizontal overflow ${overflow}px`);
        console.log(`${problems.length ? '!' : '✓'} ${p.name}-${width}-${theme}.png`);
        for (const pr of problems) console.log(`    ${pr}`);
        if (problems.length) failures++;
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
}
process.exitCode = failures ? 2 : 0;
