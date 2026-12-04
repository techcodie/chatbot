#!/usr/bin/env node
// Copies the pdf.js worker into the web app's public folder, so the source viewer can load it from the same origin.
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'apps/web/node_modules/pdfjs-dist/build/pdf.worker.min.mjs');
const dest = join(root, 'apps/web/public/pdf.worker.min.mjs');
if (!existsSync(src)) {
  console.error('pdfjs-dist is not installed; run pnpm install first.');
  process.exit(1);
}
if (!existsSync(dest) || statSync(dest).mtimeMs < statSync(src).mtimeMs) {
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
}
