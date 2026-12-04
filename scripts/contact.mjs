#!/usr/bin/env node
/**
 * Contact sheets for the visual self-check: for each screenshot name, puts the dark and light versions side by side,
 * one sheet for 1440 px and one for 390 px, in demo-shots/sheets/.
 *
 *   node scripts/contact.mjs landing app-documents ...     (names as written by scripts/shots.mjs)
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = join(ROOT, 'demo-shots');
const OUT = join(SHOTS, 'sheets');
mkdirSync(OUT, { recursive: true });

const names = process.argv.slice(2);
if (!names.length) {
  console.error('Give at least one screenshot name.');
  process.exit(1);
}
const uri = (f) => `data:image/png;base64,${readFileSync(f).toString('base64')}`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1480, height: 600 } });
  for (const name of names) {
    for (const [width, colW, maxH] of [
      [1440, 720, 520],
      [390, 390, 2200],
    ]) {
      const files = ['dark', 'light'].map((t) => join(SHOTS, `${name}-${width}-${t}.png`));
      if (!files.every(existsSync)) {
        console.log(`! ${name}-${width}: missing shots`);
        continue;
      }
      const cells = files
        .map(
          (f, i) => `<figure><figcaption>${name} · ${width} · ${i ? 'light' : 'dark'}</figcaption><div class="clip" style="max-height:${maxH}px"><img src="${uri(f)}" style="width:${colW}px"></div></figure>`,
        )
        .join('');
      await page.setViewportSize({ width: colW * 2 + 60, height: 400 });
      await page.setContent(
        `<style>body{margin:0;padding:12px;background:#777;display:flex;gap:12px;font:12px system-ui;color:#fff;align-items:flex-start}figure{margin:0}figcaption{margin-bottom:4px}.clip{overflow:hidden;outline:1px solid #222}img{display:block}</style>${cells}`,
        { waitUntil: 'load' },
      );
      const file = join(OUT, `${name}-${width === 1440 ? 'desktop' : 'phone'}.png`);
      await page.screenshot({ path: file, fullPage: true });
      console.log(`✓ ${file.replace(ROOT + '/', '')}`);
    }
  }
} finally {
  await browser.close();
}
