#!/usr/bin/env node
/**
 * Heavy-load test (brief, Tier B2 item 9): a synthetic 500-page PDF is read while 10 visitors ask questions back
 * to back. Prints pages read per minute, answer latency while the file is being read, the reader's memory, and
 * the storage the document takes per page, with half-precision vectors (as stored) and with full ones.
 *
 *   node scripts/heavy-load.mjs [--pages 500] [--concurrency 10] [--base http://localhost:4801] [--keep]
 *
 * The test document is deleted at the end (purged after the undo window) unless --keep is given.
 *
 * Uses the "Load test" account and assistant of scripts/load.mjs (run that once first). For honest numbers start
 * the API with SUTRA_ANSWER_CACHE=off and SUTRA_RATE_LIMITS=off, as for load.mjs.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, createWriteStream } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const PAGES = Number(opt('pages', 500));
const CONCURRENCY = Number(opt('concurrency', 10));
const BASE = opt('base', 'http://localhost:4801');
const ORIGIN = 'http://localhost:4802';
// Measured on the library passages before switching to halfvec (RUN-REPORT, B2 item 4): bytes per passage.
const FULL = { vector: 1540, index: 2727936 / 1229 };

// 1. A synthetic 500-page PDF: a heading and about 350 words of costume-house prose per page, different on every page.
// A new text on every run (--seed to repeat one): the same text would be a duplicate or reuse stored vectors.
const SEED = Number(opt('seed', Date.now() % 2147483647));
let seed = SEED;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const FABRIC = ['silk', 'velvet', 'brocade', 'cotton', 'linen', 'georgette', 'chiffon', 'wool', 'taffeta', 'organza', 'khadi', 'satin'];
const GARMENT = ['lehenga', 'sherwani', 'doublet', 'bodice', 'cloak', 'gown', 'kurta', 'angrakha', 'waistcoat', 'petticoat', 'cape', 'jacket'];
const ERA = ['Mughal', 'Victorian', 'Edwardian', 'Tudor', 'Regency', 'Art Deco', 'Rajput', 'Georgian', 'Baroque', 'Elizabethan'];
const ACT = ['steam', 'brush', 'air', 'press lightly', 'fold in tissue', 'hang on padded hangers', 'spot-clean', 'store flat', 'line with muslin', 'darn'];
const sentence = (n) => {
  const f = pick(FABRIC), g = pick(GARMENT), e = pick(ERA), a = pick(ACT);
  return pick([
    `A ${e} ${g} in ${f} needs ${1 + Math.floor(rnd() * 5)} fittings before the stage run of costume ${n}.`,
    `For ${f}, ${a} after every performance and keep the ${g} away from strong light.`,
    `The workroom lines each ${g} with ${pick(FABRIC)} so the ${f} outer layer keeps its shape under lights.`,
    `Hire of a ${e} ${g} is charged by the day, and the deposit is returned after inspection of the ${f}.`,
    `Seam allowances on a ${g} are left at ${2 + Math.floor(rnd() * 3)} centimetres so it can be let out for another actor.`,
    `Embroidery on ${f} is backed with interfacing before any ${a} is attempted on the ${g}.`,
  ]);
};
const pdfPath = join(ROOT, '.tmp', `heavy-${PAGES}-${SEED}.pdf`);
{
  const PDFDocument = createRequire(join(ROOT, 'apps/api/package.json'))('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margin: 56, autoFirstPage: false });
  const out = createWriteStream(pdfPath);
  doc.pipe(out);
  for (let p = 1; p <= PAGES; p++) {
    doc.addPage();
    doc.fontSize(15).text(`Workroom note ${p}: the ${pick(ERA)} ${pick(GARMENT)} in ${pick(FABRIC)}`);
    doc.moveDown(0.6).fontSize(10.5);
    for (let para = 0; para < 5; para++) {
      doc.text(Array.from({ length: 4 }, (_, i) => sentence(p * 100 + para * 10 + i)).join(' '), { align: 'left' });
      doc.moveDown(0.5);
    }
  }
  doc.end();
  await new Promise((r) => out.on('finish', r));
}
const pdfBytes = readFileSync(pdfPath);

// 2. Sign in to the load-test account (made by scripts/load.mjs) and find its assistant.
const acctFile = join(ROOT, '.tmp', 'loadtest-account.json');
if (!existsSync(acctFile)) throw new Error('Run scripts/load.mjs once first: it creates the load-test account.');
const acct = JSON.parse(readFileSync(acctFile, 'utf8'));
const h = { 'content-type': 'application/json', 'x-sutra-csrf': '1' };
const login = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: h, body: JSON.stringify(acct) });
if (!login.ok) throw new Error(`Sign-in failed: HTTP ${login.status}`);
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const bots = await (await fetch(`${BASE}/api/bots`, { headers: { cookie } })).json();
const bot = bots.find((b) => b.name === 'Load test');
if (!bot) throw new Error('No "Load test" assistant: run scripts/load.mjs once first.');

// 3. The reader's process, for memory samples.
const workerPid = (() => {
  try {
    const pids = execFileSync('pgrep', ['-f', 'src/worker.ts']).toString().trim().split('\n').map(Number);
    // tsx starts node as a child: the child (higher pid) is the reader itself.
    return Math.max(...pids);
  } catch {
    return null;
  }
})();
const footprintMb = (pid) => {
  try {
    const m = /phys_footprint:\s+([\d.]+)\s*([KMG])B/.exec(execFileSync('footprint', [String(pid)]).toString());
    return m ? Number(m[1]) * { K: 1 / 1024, M: 1, G: 1024 }[m[2]] : null;
  } catch {
    return null;
  }
};

// 4. Upload, then ask while it is read.
const t0 = Date.now();
const form = new FormData();
form.append('file', new Blob([pdfBytes], { type: 'application/pdf' }), `heavy-load-${PAGES}-pages-${Date.now().toString(36)}.pdf`);
const up = await fetch(`${BASE}/api/bots/${bot.id}/documents`, { method: 'POST', headers: { cookie, 'x-sutra-csrf': '1' }, body: form });
if (!up.ok) throw new Error(`Upload failed: HTTP ${up.status} ${await up.text()}`);
const { document } = await up.json();
const uploadedMs = Date.now() - t0;

let reading = true;
const samples = [];
const errors = new Map();
const questions = [
  ...JSON.parse(readFileSync(join(ROOT, 'eval/questions.json'), 'utf8')).map((q) => q.question),
  'How do I store a velvet costume?', 'What is zari?', 'How do I remove candle wax?', 'How many fittings does a gown need?',
];
async function visitor(n) {
  let i = n * 7;
  while (reading) {
    const question = questions[i++ % questions.length];
    const t = performance.now();
    try {
      const res = await fetch(`${BASE}/v1/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sutra-key': bot.publishableKey, origin: ORIGIN, 'x-forwarded-for': `10.1.0.${n + 1}` },
        body: JSON.stringify({ question }),
      });
      await res.json().catch(() => ({}));
      if (res.ok) samples.push(performance.now() - t);
      else errors.set(res.status, (errors.get(res.status) ?? 0) + 1);
    } catch (e) {
      const k = String(e.cause?.code ?? e.message);
      errors.set(k, (errors.get(k) ?? 0) + 1);
    }
  }
}
const visitors = Array.from({ length: CONCURRENCY }, (_, n) => visitor(n));

const progress = [];
const memory = [];
let final = null;
let lastMem = 0;
while (true) {
  await new Promise((r) => setTimeout(r, 1000));
  const list = await (await fetch(`${BASE}/api/bots/${bot.id}/documents`, { headers: { cookie } })).json();
  const d = (Array.isArray(list) ? list : list.documents ?? []).find((x) => x.id === document.id);
  if (!d) continue;
  progress.push({ s: (Date.now() - t0) / 1000, status: d.status, done: d.progress?.done ?? null, total: d.progress?.total ?? null });
  if (workerPid && Date.now() - lastMem > 5000) {
    lastMem = Date.now();
    const mb = footprintMb(workerPid);
    if (mb) memory.push(mb);
  }
  if (['ready', 'failed', 'error'].includes(d.status) || Date.now() - t0 > 20 * 60 * 1000) {
    final = d;
    break;
  }
}
reading = false;
await Promise.all(visitors);
const totalS = (Date.now() - t0) / 1000;

// 5. Results.
const lat = samples.sort((a, b) => a - b);
const pct = (p) => Math.round(lat[Math.min(lat.length - 1, Math.ceil((p / 100) * lat.length) - 1)] ?? NaN);
const firstPage = progress.find((p) => (p.done ?? 0) > 0);
const readS = firstPage ? totalS - firstPage.s : totalS;
const pages = final?.pageCount ?? PAGES;
const sql = (q) => execFileSync('bash', [join(ROOT, 'scripts/psql.sh'), '-At', '-F', '|', '-c', q]).toString().trim();
const [chunks, vecBytes, tsvBytes, textBytes] = sql(
  `SELECT count(*), coalesce(sum(pg_column_size(c.embedding)),0), coalesce(sum(pg_column_size(c.tsv)),0), coalesce(sum(pg_column_size(c.text)),0) FROM chunks c JOIN documents d ON d.file_id = c.file_id WHERE d.id = '${document.id}'`,
).split('|').map(Number);
const [allVec, allChunks, vecIdx, tsvIdx] = sql(
  `SELECT (SELECT count(*) FROM chunks WHERE embedding IS NOT NULL), (SELECT count(*) FROM chunks), pg_relation_size('chunks_embedding_idx'), pg_relation_size('chunks_tsv_idx')`,
).split('|').map(Number);
const original = final?.storedBytes ?? 0;
const thumb = final?.thumbBytes ?? 0;
const vecIdxShare = (vecIdx / allVec) * chunks;
const tsvIdxShare = (tsvIdx / allChunks) * chunks;
const half = original + thumb + textBytes + tsvBytes + tsvIdxShare + vecBytes + vecIdxShare;
const full = original + thumb + textBytes + tsvBytes + tsvIdxShare + chunks * FULL.vector + chunks * FULL.index;
const kb = (b) => (b / 1024).toFixed(2);

console.log(`Heavy-load test: a ${pages}-page PDF (${(pdfBytes.length / 1048576).toFixed(1)} MB) read while ${CONCURRENCY} visitors asked back to back, via ${BASE}`);
console.log(`  status ${final?.status}; uploaded in ${(uploadedMs / 1000).toFixed(1)} s; ready after ${totalS.toFixed(0)} s; pages read per minute: ${((pages / readS) * 60).toFixed(0)} (from the first page read: ${readS.toFixed(0)} s)`);
console.log(`  answers while reading: ${lat.length} (${(lat.length / totalS).toFixed(2)}/s), errors ${JSON.stringify(Object.fromEntries(errors))}`);
console.log(`  latency  p50 ${pct(50)} ms · p90 ${pct(90)} ms · p95 ${pct(95)} ms · p99 ${pct(99)} ms · max ${Math.round(lat[lat.length - 1] ?? NaN)} ms`);
console.log(`  reader memory (footprint, sampled every 5 s): ${memory.length ? `start ${memory[0].toFixed(0)} MB, peak ${Math.max(...memory).toFixed(0)} MB, end ${memory[memory.length - 1].toFixed(0)} MB` : 'not measured'}`);
console.log(`  passages ${chunks} (${(chunks / pages).toFixed(2)} a page); per page: original ${kb(original / pages)} KB, text ${kb(textBytes / pages)} KB, keyword index ${kb((tsvBytes + tsvIdxShare) / pages)} KB, vectors ${kb((vecBytes + vecIdxShare) / pages)} KB as halfvec (${kb((chunks * (FULL.vector + FULL.index)) / pages)} KB at full precision), thumbnail ${kb(thumb / pages)} KB`);
console.log(`  storage per page: ${kb(half / pages)} KB with halfvec, ${kb(full / pages)} KB with full-precision vectors`);

// 6. Clean up: the test document goes to the trash and is purged after the undo window.
if (!args.includes('--keep')) {
  const del = await fetch(`${BASE}/api/documents/${document.id}`, { method: 'DELETE', headers: { cookie, 'x-sutra-csrf': '1' } });
  if (!del.ok) console.log(`  (could not delete the test document: HTTP ${del.status})`);
}
