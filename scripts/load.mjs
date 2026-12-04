#!/usr/bin/env node
/**
 * Load test for POST /v1/ask: N visitors ask questions back to back (each waits for its answer, then asks the next),
 * through the same address a visitor's widget uses. Prints latency percentiles, errors and cache hits.
 *
 *   node scripts/load.mjs [--concurrency 10] [--duration 60] [--base http://localhost:4800] [--key pk_live_…]
 *                         [--origin http://localhost:4802] [--label "text"] [--json out.json] [--print-key]
 *
 * Without --key it uses its own "Load test" account and assistant (with the built-in library), created on first use,
 * so the sample workspace's numbers stay clean. The account's random password stays in .tmp/ and is never printed.
 *
 * For an honest number start the API with SUTRA_ANSWER_CACHE=off (every answer runs the full pipeline) and
 * SUTRA_RATE_LIMITS=off (one machine plays many visitors; refused when NODE_ENV=production).
 * Questions: the 80 eval questions plus the sample shop's own, shuffled per visitor.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const concurrency = Number(opt('concurrency', 10));
const duration = Number(opt('duration', 60));
const base = opt('base', 'http://localhost:4800');
let key = opt('key', null);
const origin = opt('origin', 'http://localhost:4802');
const label = opt('label', '');
const jsonOut = opt('json', null);

/** The load-test account and assistant: created once, reused after (credentials in .tmp/, never printed). */
async function loadTestKey() {
  const file = join(ROOT, '.tmp', 'loadtest-account.json');
  mkdirSync(dirname(file), { recursive: true });
  const acct = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { email: `loadtest-${Date.now().toString(36)}@sutra.local`, password: randomBytes(18).toString('base64url') };
  const h = { 'content-type': 'application/json', 'x-sutra-csrf': '1' };
  let res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: h, body: JSON.stringify({ email: acct.email, password: acct.password }) });
  if (!res.ok) res = await fetch(`${base}/api/auth/signup`, { method: 'POST', headers: h, body: JSON.stringify({ email: acct.email, password: acct.password, name: 'Load Test', workspace: 'Load test' }) });
  if (!res.ok) throw new Error(`Could not sign in the load-test account: HTTP ${res.status}`);
  writeFileSync(file, JSON.stringify(acct), { mode: 0o600 });
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const auth = { ...h, cookie };
  const bots = await (await fetch(`${base}/api/bots`, { headers: auth })).json();
  const host = new URL(origin).host;
  let bot = bots.find((b) => b.name === 'Load test');
  if (!bot) {
    const r = await fetch(`${base}/api/bots`, { method: 'POST', headers: auth, body: JSON.stringify({ name: 'Load test', includeLibrary: true, allowedDomains: [host] }) });
    if (!r.ok) throw new Error(`Could not create the load-test assistant: HTTP ${r.status}`);
    bot = await r.json();
  }
  return { key: bot.publishableKey, botId: bot.id, cookie };
}

const evalQs = JSON.parse(readFileSync(join(ROOT, 'eval/questions.json'), 'utf8'));
const shopQs = [
  'Price of a silk dupatta',
  'How much is the bridal lehenga rent?',
  'How do I book a fitting?',
  'What is zari?',
  'How should I store a velvet costume?',
  'How do I get candle wax out of a costume?',
  'What are your store hours?',
  'Do you rent jewellery and accessories?',
  'Can I return a rented costume washed?',
  'What is your phone number?',
];
const pool = [...(Array.isArray(evalQs) ? evalQs : evalQs.questions).map((q) => q.question), ...shopQs];

function shuffled(a, seed) {
  const out = a.slice();
  let s = seed * 9301 + 49297;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 9301 + 49297) % 233280;
    const j = Math.floor((s / 233280) * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : NaN);
const samples = [];
const errors = new Map();
let started = Date.now();
let until = started + duration * 1000;

async function visitor(n) {
  const qs = shuffled(pool, n + 1);
  let i = 0;
  while (Date.now() < until) {
    const question = qs[i++ % qs.length];
    const t = performance.now();
    try {
      const res = await fetch(`${base}/v1/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sutra-key': key, origin, 'x-forwarded-for': `10.0.0.${n + 1}` },
        body: JSON.stringify({ question }),
      });
      const body = await res.json().catch(() => ({}));
      const ms = performance.now() - t;
      if (!res.ok) errors.set(res.status, (errors.get(res.status) ?? 0) + 1);
      else samples.push({ ms, server: body.ms ?? null, cached: !!body.cached, confidence: body.confidence });
    } catch (e) {
      errors.set(String(e.cause?.code ?? e.message), (errors.get(String(e.cause?.code ?? e.message)) ?? 0) + 1);
    }
  }
}

const account = key ? null : await loadTestKey();
if (account) key = account.key;
if (args.includes('--print-key')) {
  console.log(JSON.stringify({ key, botId: account?.botId ?? null }));
  process.exit(0);
}
started = Date.now();
until = started + duration * 1000;
await Promise.all(Array.from({ length: concurrency }, (_, n) => visitor(n)));
const secs = (Date.now() - started) / 1000;
const lat = samples.map((s) => s.ms).sort((a, b) => a - b);
const srv = samples.filter((s) => s.server !== null).map((s) => s.server).sort((a, b) => a - b);
const conf = samples.reduce((m, s) => ((m[s.confidence] = (m[s.confidence] ?? 0) + 1), m), {});
const summary = {
  label,
  at: new Date().toISOString(),
  concurrency,
  seconds: Math.round(secs),
  answers: samples.length,
  perSecond: +(samples.length / secs).toFixed(2),
  errors: Object.fromEntries(errors),
  cachedAnswers: samples.filter((s) => s.cached).length,
  confidence: conf,
  latencyMs: { p50: Math.round(pct(lat, 50)), p90: Math.round(pct(lat, 90)), p95: Math.round(pct(lat, 95)), p99: Math.round(pct(lat, 99)), max: Math.round(lat[lat.length - 1] ?? NaN) },
  serverMs: { p50: Math.round(pct(srv, 50)), p95: Math.round(pct(srv, 95)) },
};
console.log(`Load test${label ? ` (${label})` : ''}: ${concurrency} visitors asking back to back for ${summary.seconds} s via ${base}`);
console.log(`  answers ${summary.answers} (${summary.perSecond}/s), errors ${JSON.stringify(summary.errors)}, from cache ${summary.cachedAnswers}`);
console.log(`  confidence ${JSON.stringify(conf)}`);
console.log(`  latency  p50 ${summary.latencyMs.p50} ms · p90 ${summary.latencyMs.p90} ms · p95 ${summary.latencyMs.p95} ms · p99 ${summary.latencyMs.p99} ms · max ${summary.latencyMs.max} ms`);
console.log(`  engine time reported by the API: p50 ${summary.serverMs.p50} ms · p95 ${summary.serverMs.p95} ms`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(summary, null, 2));
