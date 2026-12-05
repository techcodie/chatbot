import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

/** Loads the repo's .env into process.env (without overriding variables already set). */
function loadDotEnv(): void {
  const p = resolve(REPO_ROOT, '.env');
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && m[1] && process.env[m[1]] === undefined) process.env[m[1]] = m[2] ?? '';
  }
}
loadDotEnv();

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}. Run "pnpm sutra up" once to create .env.`);
  return v;
}

function num(name: string, def: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : def;
}

/** BILLING_MODE: off (default), manual or razorpay. A typo must never switch plans on, so anything else is off. */
export function billingModeFromEnv(v: string | undefined): 'off' | 'manual' | 'razorpay' {
  const mode = (v ?? '').trim().toLowerCase();
  if (mode === 'manual' || mode === 'razorpay' || mode === 'off') return mode;
  if (mode) console.warn('BILLING_MODE must be off, manual or razorpay; billing stays off.');
  return 'off';
}

export const config = {
  databaseUrl: req('DATABASE_URL'),
  publicUrl: (process.env.PUBLIC_URL ?? 'http://localhost:4800').replace(/\/$/, ''),
  apiPort: num('API_PORT', 4801),
  webPort: num('WEB_PORT', 4800),
  demoSitePort: num('DEMO_SITE_PORT', 4802),
  sessionSecret: req('SESSION_SECRET'),
  modelsDir: resolve(REPO_ROOT, process.env.MODELS_DIR ?? '.models'),
  storageQuotaBytes: num('STORAGE_QUOTA_BYTES', 1024 * 1024 * 1024),
  ingestConcurrency: Math.min(2, Math.max(1, num('INGEST_CONCURRENCY', 2))),
  allowPrivateCrawl: process.env.ALLOW_PRIVATE_CRAWL === '1',
  smtpHost: process.env.SMTP_HOST ?? '127.0.0.1',
  smtpPort: num('SMTP_PORT', 4813),
  mailFrom: process.env.MAIL_FROM ?? 'Sutra <hello@sutra.local>',
  apiThreads: num('API_MODEL_THREADS', 4),
  workerThreads: num('WORKER_MODEL_THREADS', 2),
  secureCookies: (process.env.PUBLIC_URL ?? '').startsWith('https://'),
  /** Optional AI plugin: a server-wide switch in this environment only, off by default (services/ai-plugin.ts). */
  aiPlugin: {
    enabled: ['true', 'on', '1', 'yes'].includes((process.env.AI_PLUGIN_ENABLED ?? '').trim().toLowerCase()),
    baseUrl: process.env.AI_PLUGIN_BASE_URL ?? '',
    model: process.env.AI_PLUGIN_MODEL ?? '',
    /** JSON list [{"key":"…","rotateBy":"2027-01-31","label":"groq-1"}] or comma-separated keys; none for Ollama. */
    keys: process.env.AI_PLUGIN_KEYS ?? '',
    /** A file holding the same list, instead of AI_PLUGIN_KEYS. */
    keysFile: process.env.AI_PLUGIN_KEYS_FILE ?? '',
    timeoutMs: num('AI_PLUGIN_TIMEOUT_MS', 4000),
  },
  /** Plans and billing (services/billing). off keeps today's behaviour exactly. Billing code reads these when it
   *  runs, never into a module constant, so tests can change them. */
  billing: {
    mode: billingModeFromEnv(process.env.BILLING_MODE),
    manualNote: (process.env.BILLING_MANUAL_NOTE ?? '').replace(/\\n/g, '\n').trim().slice(0, 2000),
    /** '' → the address inside MAIL_FROM. */
    adminEmail: (process.env.BILLING_ADMIN_EMAIL ?? '').trim(),
    razorpayKeyId: (process.env.RAZORPAY_KEY_ID ?? '').trim(),
    razorpayKeySecret: (process.env.RAZORPAY_KEY_SECRET ?? '').trim(),
    /** Comma-separated while rotating. */
    razorpayWebhookSecret: (process.env.RAZORPAY_WEBHOOK_SECRET ?? '').trim(),
    /** Tests point this at a local mock. */
    razorpayApiBase: 'https://api.razorpay.com/v1',
    /** About one OCR page per this many ms past the month's number. */
    ocrSlowMs: 3000,
    /** OCR pages past the number read per run before the job is queued again. */
    ocrBatch: 20,
  } as {
    mode: 'off' | 'manual' | 'razorpay';
    manualNote: string;
    adminEmail: string;
    razorpayKeyId: string;
    razorpayKeySecret: string;
    razorpayWebhookSecret: string;
    razorpayApiBase: string;
    ocrSlowMs: number;
    ocrBatch: number;
  },
  libraryDir: resolve(REPO_ROOT, 'library'),
  tmpDir: resolve(process.env.SUTRA_TMP ?? resolve(REPO_ROOT, '.tmp')),
};

export type Config = typeof config;
