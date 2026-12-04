#!/usr/bin/env node
/**
 * Fails when TypeScript source uses `any` as a type (`: any`, `as any`, `<any>`, `any[]`, `Array<any>`,
 * `Record<string, any>`). Strict mode catches implicit `any`; this catches the explicit kind.
 *
 *   node scripts/check-no-any.mjs      (pnpm check:any)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const SKIP = new Set(['node_modules', '.next', 'dist', 'build', 'public', '.turbo', 'coverage']);
const PATTERN = /(?::\s*any\b|\bas\s+any\b|<any>|\bany\[\]|<(?:[^<>]*,\s*)?any\s*>)/;

function* files(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (/\.(ts|tsx|mts)$/.test(name) && !name.endsWith('.d.ts')) yield p;
  }
}

const hits = [];
let scanned = 0;
for (const top of ['apps', 'packages', 'e2e', 'scripts']) {
  let dir;
  try {
    dir = join(ROOT, top);
    statSync(dir);
  } catch {
    continue;
  }
  for (const f of files(dir)) {
    scanned++;
    readFileSync(f, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        // Comments and strings say "any" in plain English; only code counts.
        if (/^\s*(?:\*|\/\*)/.test(line)) return;
        const code = line
          .replace(/\/\*.*?\*\//g, '')
          .replace(/\/\/.*$/, '')
          .replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""');
        if (PATTERN.test(code)) hits.push(`${relative(ROOT, f)}:${i + 1}: ${line.trim()}`);
      });
  }
}

if (hits.length) {
  console.error(`Explicit \`any\` found (${hits.length}):\n${hits.join('\n')}`);
  process.exit(1);
}
console.log(`No explicit \`any\` in ${scanned} TypeScript files.`);
