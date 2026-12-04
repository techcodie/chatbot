// Builds the widget into one minified file served by the API at /widget.js, plus a pre-gzipped copy.
// Fails if the gzipped size is 60 KB or more (the brief's budget).
import { build, context } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const outfile = resolve(here, '../../apps/api/public/widget.js');
const LIMIT = 60 * 1024;
mkdirSync(dirname(outfile), { recursive: true });

const options = {
  entryPoints: [resolve(here, 'src/index.tsx')],
  outfile,
  bundle: true,
  format: 'iife',
  minify: true,
  target: ['es2019', 'chrome80', 'firefox78', 'safari15', 'edge88'],
  jsx: 'automatic',
  jsxImportSource: 'preact',
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
};

function report() {
  const js = readFileSync(outfile);
  const gz = gzipSync(js, { level: 9 });
  writeFileSync(`${outfile}.gz`, gz);
  const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
  console.log(`widget.js: ${kb(js.length)} minified, ${kb(gz.length)} gzipped (budget ${kb(LIMIT)})`);
  if (gz.length >= LIMIT) {
    console.error('widget.js is over the 60 KB gzipped budget');
    process.exitCode = 1;
  }
}

if (process.argv.includes('--watch')) {
  const ctx = await context({ ...options, plugins: [{ name: 'report', setup: (b) => b.onEnd((r) => { if (!r.errors.length) report(); }) }] });
  await ctx.watch();
  console.log('watching widget sources…');
} else {
  await build(options);
  report();
}
