#!/usr/bin/env node
/**
 * OCR check (brief, Tier B2 item 6): a two-page scanned PDF (page images, no text layer) is uploaded and read
 * in the background. Prints the progress messages the dashboard shows while it is read, how many pages were read
 * by OCR, how many of the printed words the stored passages contain, and an answer that comes from the scan.
 * Takes a screenshot of the document card with its "read by OCR" note when the web app runs on 4800.
 *
 *   node scripts/ocr-check.mjs [--base http://localhost:4801] [--web http://localhost:4800]
 *
 * Uses the "Load test" account of scripts/load.mjs (run that once first) and deletes the document afterwards.
 */
import { execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const BASE = opt('base', 'http://localhost:4801');
const WEB = opt('web', 'http://localhost:4800');
const ORIGIN = 'http://localhost:4802';

// Made-up shop text, printed on two "scanned" pages. Nothing else in the load-test assistant mentions "Zardozi Room".
const PAGES = [
  {
    heading: 'The Zardozi Room',
    text: 'Metal thread embroidery is repaired in the Zardozi Room on the second floor. Repairs take nine working days, and the room closes on Tuesdays. Bring the garment folded in white tissue, never in a plastic bag.',
  },
  {
    heading: 'Pressing heavy brocade',
    text: 'Brocade is pressed face down on a thick towel with a cool iron. Steam is kept away from the metal threads, which tarnish when wet. A pressing cloth of fine muslin protects the raised pattern.',
  },
];
const expected = PAGES.flatMap((p) => `${p.heading} ${p.text}`.toLowerCase().match(/[a-z]+/g));

// 1. The scan: each page rendered as an image (the browser draws the text), then placed in a PDF with no text layer.
const browser = await chromium.launch();
const shots = [];
try {
  const page = await browser.newPage({ viewport: { width: 1240, height: 1754 }, deviceScaleFactor: 1 });
  for (const p of PAGES) {
    await page.setContent(
      `<body style="margin:120px;font:34px/1.5 Georgia,serif;color:#111;background:#fff"><h1 style="font-size:52px">${p.heading}</h1><p>${p.text}</p></body>`,
    );
    shots.push(await page.screenshot({ type: 'png' }));
  }
} finally {
  await browser.close();
}
const pdfPath = join(ROOT, '.tmp', 'ocr-check-scan.pdf');
{
  const PDFDocument = createRequire(join(ROOT, 'apps/api/package.json'))('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: false });
  const out = createWriteStream(pdfPath);
  doc.pipe(out);
  for (const png of shots) {
    doc.addPage();
    doc.image(png, 0, 0, { width: 595.28, height: 841.89 });
  }
  doc.end();
  await new Promise((r) => out.on('finish', r));
}
const pdfBytes = readFileSync(pdfPath);

// 2. Sign in to the load-test account and upload the scan.
const acctFile = join(ROOT, '.tmp', 'loadtest-account.json');
if (!existsSync(acctFile)) throw new Error('Run scripts/load.mjs once first: it creates the load-test account.');
const acct = JSON.parse(readFileSync(acctFile, 'utf8'));
const login = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-sutra-csrf': '1' }, body: JSON.stringify(acct) });
if (!login.ok) throw new Error(`Sign-in failed: HTTP ${login.status}`);
const cookies = login.headers.getSetCookie().map((c) => c.split(';')[0]);
const cookie = cookies.join('; ');
const bots = await (await fetch(`${BASE}/api/bots`, { headers: { cookie } })).json();
const bot = bots.find((b) => b.name === 'Load test');
if (!bot) throw new Error('No "Load test" assistant: run scripts/load.mjs once first.');

// The dashboard's live progress (server-sent events), as the document card shows it.
const live = [];
const events = new AbortController();
const stream = fetch(`${BASE}/api/bots/${bot.id}/events`, { headers: { cookie }, signal: events.signal })
  .then(async (res) => {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let end;
      while ((end = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, end);
        buf = buf.slice(end + 2);
        if (!/^event: progress$/m.test(block)) continue;
        const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? '{}');
        if (data.message && live[live.length - 1] !== data.message) live.push(data.message);
      }
    }
  })
  .catch(() => undefined);
await new Promise((r) => setTimeout(r, 300));

const t0 = Date.now();
const form = new FormData();
form.append('file', new Blob([pdfBytes], { type: 'application/pdf' }), `ocr-check-scan-${Date.now().toString(36)}.pdf`);
const up = await fetch(`${BASE}/api/bots/${bot.id}/documents`, { method: 'POST', headers: { cookie, 'x-sutra-csrf': '1' }, body: form });
if (!up.ok) throw new Error(`Upload failed: HTTP ${up.status} ${await up.text()}`);
const { document } = await up.json();
console.log(`Scanned PDF: ${PAGES.length} pages, ${(pdfBytes.length / 1024).toFixed(0)} KB, page images only (no text layer)`);

// 3. Watch it being read, as the dashboard does.
const seen = [];
let final = null;
while (Date.now() - t0 < 10 * 60 * 1000) {
  await new Promise((r) => setTimeout(r, 400));
  const list = await (await fetch(`${BASE}/api/bots/${bot.id}/documents`, { headers: { cookie } })).json();
  const d = (Array.isArray(list) ? list : (list.documents ?? [])).find((x) => x.id === document.id);
  if (!d) continue;
  const msg = `status ${d.status}${d.stage ? `, stage ${d.stage}` : ''}`;
  if (seen[seen.length - 1] !== msg) {
    seen.push(msg);
    console.log(`  ${((Date.now() - t0) / 1000).toFixed(1).padStart(5)} s  ${msg}`);
  }
  if (['ready', 'failed', 'error'].includes(d.status)) {
    final = d;
    break;
  }
}
if (!final) throw new Error('Not read within 10 minutes');
await new Promise((r) => setTimeout(r, 300));
events.abort();
await stream;
console.log(`Live progress on the document card: ${live.map((m) => `"${m}"`).join(' → ')}`);
console.log(`Status ${final.status}; pages read by OCR: ${final.ocrPages}; passages: ${final.chunks}`);

// 4. How much of the printed text the passages hold (word by word; the text itself is not printed).
const sql = (q) => execFileSync('bash', [join(ROOT, 'scripts/psql.sh'), '-At', '-c', q]).toString();
const stored = sql(`SELECT string_agg(c.text, ' ' ORDER BY c.ord) FROM chunks c JOIN documents d ON d.file_id = c.file_id WHERE d.id = '${document.id}'`).toLowerCase();
const storedWords = new Set(stored.match(/[a-z]+/g) ?? []);
const found = expected.filter((w) => storedWords.has(w)).length;
console.log(`Words recognised: ${found} of ${expected.length} printed words (${((found / expected.length) * 100).toFixed(1)}%)`);

// 5. A visitor question answered from the scan.
const question = 'How long does a zardozi repair take?';
const ask = await (
  await fetch(`${BASE}/v1/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sutra-key': bot.publishableKey, origin: ORIGIN },
    body: JSON.stringify({ question }),
  })
).json();
const card = ask.cards?.[0];
const from = !card ? 'no card' : card.source?.documentId === document.id ? 'the scanned PDF' : `another document (${card.source?.title})`;
console.log(`Ask "${question}": ${ask.confidence}; first card from ${from}${card?.source?.page ? `, page ${card.source.page}` : ''}`);

// 6. The document card in the dashboard, with its note.
try {
  const b = await chromium.launch();
  const context = await b.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const host = new URL(WEB).hostname;
  await context.addCookies(cookies.map((c) => ({ name: c.split('=')[0], value: c.slice(c.indexOf('=') + 1), domain: host, path: '/' })));
  const page = await context.newPage();
  await page.goto(`${WEB}/app/documents`, { waitUntil: 'networkidle' });
  const note = page.getByText(/read by OCR/).first();
  await note.waitFor({ timeout: 15_000 });
  const cardEl = note.locator('xpath=ancestor::*[self::article or self::li][1]');
  await (await cardEl.count() ? cardEl : note).screenshot({ path: join(ROOT, 'demo-shots', 'app-documents-ocr-card.png') });
  console.log(`Dashboard card: "${(await note.textContent())?.trim()}" (demo-shots/app-documents-ocr-card.png)`);
  await b.close();
} catch (e) {
  console.log(`Dashboard card: not captured (${e.message.split('\n')[0]})`);
}

// 7. Clean up.
const del = await fetch(`${BASE}/api/documents/${document.id}`, { method: 'DELETE', headers: { cookie, 'x-sutra-csrf': '1' } });
console.log(`Deleted the test document: HTTP ${del.status}`);
