// Creates .env with fresh random secrets the first time, and loads it into process.env.
// Secret values are never printed.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const ROOT = resolve(new URL('../..', import.meta.url).pathname);
const ENV_PATH = resolve(ROOT, '.env');

function rand(bytes = 24) {
  return randomBytes(bytes).toString('base64url');
}

export function ensureEnv() {
  if (existsSync(ENV_PATH)) return false;
  const pg = rand(18);
  const lines = [
    `POSTGRES_PASSWORD=${pg}`,
    `DATABASE_URL=postgres://sutra:${pg}@127.0.0.1:4810/sutra`,
    'S3_ENDPOINT=http://127.0.0.1:4811',
    'S3_REGION=us-east-1',
    'S3_BUCKET=sutra',
    `S3_ACCESS_KEY=sutra${rand(6)}`,
    `S3_SECRET_KEY=${rand(24)}`,
    'S3_FORCE_PATH_STYLE=true',
    'SMTP_HOST=127.0.0.1',
    'SMTP_PORT=4813',
    'MAIL_FROM=Sutra <hello@sutra.local>',
    'PUBLIC_URL=http://localhost:4800',
    'API_PORT=4801',
    'WEB_PORT=4800',
    'DEMO_SITE_PORT=4802',
    `SESSION_SECRET=${rand(32)}`,
    'MODELS_DIR=.models',
    'STORAGE_QUOTA_BYTES=1073741824',
    'INGEST_CONCURRENCY=2',
    'ALLOW_PRIVATE_CRAWL=1',
    'AI_PLUGIN_ENABLED=false',
    '',
  ];
  writeFileSync(ENV_PATH, lines.join('\n'), { mode: 0o600 });
  return true;
}

export function loadEnv() {
  if (!existsSync(ENV_PATH)) return {};
  const out = {};
  for (const line of readFileSync(ENV_PATH, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && m[1]) out[m[1]] = m[2] ?? '';
  }
  for (const [k, v] of Object.entries(out)) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
  return out;
}
