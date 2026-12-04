#!/usr/bin/env node
// One command for everything:  pnpm sutra [up|dev|down|status|seed|logs]
//   up      Docker services, install, build, seed, then API + worker + web + demo site (production web build)
//   dev     the same, with the web app in development mode
//   down    stop Sutra's processes and its Docker services
//   status  health of every part
//   seed    store the library and the sample workspace again (safe to repeat)
//   logs    follow all logs
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureEnv, loadEnv, ROOT } from './lib/env.mjs';

const cmd = process.argv[2] ?? 'up';
const TMP = join(ROOT, '.tmp');
const LOGS = join(TMP, 'logs');
const PIDS = join(TMP, 'pids.json');
mkdirSync(LOGS, { recursive: true });

const c = { dim: (s) => `\x1b[2m${s}\x1b[0m`, ok: (s) => `\x1b[32m${s}\x1b[0m`, warn: (s) => `\x1b[33m${s}\x1b[0m`, bad: (s) => `\x1b[31m${s}\x1b[0m`, b: (s) => `\x1b[1m${s}\x1b[0m` };
const step = (s) => console.log(`${c.b('›')} ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(command, args, opts = {}) {
  const r = spawnSync(command, args, { cwd: opts.cwd ?? ROOT, stdio: opts.quiet ? 'pipe' : 'inherit', env: process.env, encoding: 'utf8' });
  if (r.status !== 0 && !opts.allowFail) {
    if (opts.quiet) process.stderr.write(r.stderr ?? '');
    throw new Error(`${command} ${args.join(' ')} failed (exit ${r.status})`);
  }
  return r;
}

function readPids() {
  try {
    return JSON.parse(readFileSync(PIDS, 'utf8'));
  } catch {
    return {};
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function portPid(port) {
  const r = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' });
  const pid = Number((r.stdout ?? '').trim().split('\n')[0]);
  return Number.isFinite(pid) && pid > 0 ? pid : null;
}

const tsxCli = join(ROOT, 'node_modules/tsx/dist/cli.mjs');
const nextCli = join(ROOT, 'apps/web/node_modules/next/dist/bin/next');

function start(name, args, cwd, extraEnv = {}) {
  const log = join(LOGS, `${name}.log`);
  const fd = openSync(log, 'a');
  const child = spawn(process.execPath, args, { cwd, detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, ...extraEnv } });
  closeSync(fd);
  child.unref();
  const pids = readPids();
  pids[name] = child.pid;
  writeFileSync(PIDS, JSON.stringify(pids, null, 2));
  console.log(`  ${c.ok('started')} ${name} ${c.dim(`(pid ${child.pid}, log .tmp/logs/${name}.log)`)}`);
  return child.pid;
}

async function waitFor(url, label, timeoutMs = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (res.status < 500) return true;
    } catch {
      // not up yet
    }
    await sleep(700);
  }
  console.log(`  ${c.bad('not responding')} ${label} at ${url} — see .tmp/logs/`);
  return false;
}

async function stopAll() {
  const pids = readPids();
  for (const [name, pid] of Object.entries(pids)) {
    if (!alive(pid)) continue;
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // already gone
      }
    }
    console.log(`  ${c.warn('stopping')} ${name} (pid ${pid})`);
  }
  for (let i = 0; i < 40 && Object.values(pids).some(alive); i++) await sleep(250);
  for (const pid of Object.values(pids)) if (alive(pid)) process.kill(pid, 'SIGKILL');
  writeFileSync(PIDS, '{}');
}

function newestMtime(dir) {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const p = join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs);
  }
  return newest;
}

async function up(mode) {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 22) console.log(c.warn(`Node ${process.versions.node} found; Sutra is tested on Node 22 (see .nvmrc).`));
  if (ensureEnv()) step('Created .env with fresh random secrets (values are never printed).');
  const env = loadEnv();

  step('Starting Postgres, MinIO and Mailpit (Docker)…');
  if (run('docker', ['info'], { quiet: true, allowFail: true }).status !== 0) throw new Error('Docker is not running. Start Docker Desktop and try again.');
  run('docker', ['compose', 'up', '-d', '--wait']);

  if (!existsSync(join(ROOT, 'node_modules'))) {
    step('Installing packages (first run)…');
    run('pnpm', ['install', '--frozen-lockfile']);
  }

  const widgetOut = join(ROOT, 'apps/api/public/widget.js');
  if (!existsSync(widgetOut) || statSync(widgetOut).mtimeMs < newestMtime(join(ROOT, 'packages/widget/src'))) {
    step('Building the widget…');
    run('pnpm', ['--filter', '@sutra/widget', 'run', 'build']);
  }

  await stopAll();
  for (const port of [env.API_PORT ?? 4801, env.WEB_PORT ?? 4800, env.DEMO_SITE_PORT ?? 4802]) {
    const pid = portPid(port);
    if (pid) throw new Error(`Port ${port} is already in use by process ${pid}. Stop it, or change the port in .env.`);
  }

  step('Preparing the database, the built-in library and the sample workspace…');
  run(process.execPath, [tsxCli, 'src/cli/seed.ts'], { quiet: false, allowFail: false, cwd: join(ROOT, 'apps/api') });

  step('Starting Sutra…');
  start('worker', [tsxCli, 'src/worker.ts'], join(ROOT, 'apps/api'));
  start('api', [tsxCli, 'src/server.ts'], join(ROOT, 'apps/api'));
  start('demo-site', [join(ROOT, 'scripts/demo-site-server.mjs')], ROOT);
  run(process.execPath, [join(ROOT, 'scripts/copy-pdf-worker.mjs')]);
  if (mode === 'dev') {
    start('web', [nextCli, 'dev', '--port', String(env.WEB_PORT ?? 4800)], join(ROOT, 'apps/web'));
  } else {
    const built = join(ROOT, 'apps/web/.next/BUILD_ID');
    if (!existsSync(built) || statSync(built).mtimeMs < newestMtime(join(ROOT, 'apps/web/src'))) {
      step('Building the web app (about a minute)…');
      run(process.execPath, [nextCli, 'build'], { cwd: join(ROOT, 'apps/web') });
    }
    start('web', [nextCli, 'start', '--port', String(env.WEB_PORT ?? 4800)], join(ROOT, 'apps/web'));
  }

  const apiOk = await waitFor(`http://127.0.0.1:${env.API_PORT ?? 4801}/healthz`, 'API');
  const webOk = await waitFor(`http://127.0.0.1:${env.WEB_PORT ?? 4800}/`, 'web app', 180000);
  const demoOk = await waitFor(`http://127.0.0.1:${env.DEMO_SITE_PORT ?? 4802}/`, 'demo site');
  console.log('');
  console.log(c.b(apiOk && webOk && demoOk ? 'Sutra is running.' : 'Sutra started with problems (see above).'));
  console.log(`  Website and dashboard  ${c.b(env.PUBLIC_URL ?? 'http://localhost:4800')}`);
  console.log(`  Demo shop with widget  ${c.b(`http://localhost:${env.DEMO_SITE_PORT ?? 4802}`)}`);
  console.log(`  API docs               ${c.b(`${env.PUBLIC_URL ?? 'http://localhost:4800'}/docs`)}`);
  console.log(`  Emails (Mailpit)       ${c.b('http://localhost:4814')}`);
  console.log(`  Sample login           demo@sutra.local / atelier-demo  ${c.dim('(or "Try the demo" on the sign-in page)')}`);
  console.log(c.dim('  Answer models load in the background; the first start downloads them (about 200 MB). Stop with: pnpm stop'));
}

async function status() {
  const env = loadEnv();
  const checks = [
    ['API', `http://127.0.0.1:${env.API_PORT ?? 4801}/readyz`],
    ['Web', `http://127.0.0.1:${env.WEB_PORT ?? 4800}/`],
    ['Demo site', `http://127.0.0.1:${env.DEMO_SITE_PORT ?? 4802}/`],
  ];
  for (const [name, url] of checks) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      let extra = '';
      if (name === 'API') {
        const j = await res.json();
        extra = c.dim(` models: ${j.models.map((m) => `${m.job} ${m.state}`).join(', ')}; queue: ${j.jobs.queued} waiting, ${j.jobs.active} reading${j.degraded.length ? `; ${j.degraded.join(' ')}` : ''}`);
      }
      console.log(`${res.ok ? c.ok('●') : c.warn('●')} ${name} ${res.status}${extra}`);
    } catch {
      console.log(`${c.bad('●')} ${name} not running`);
    }
  }
  const pids = readPids();
  console.log(c.dim(`processes: ${Object.entries(pids).map(([n, p]) => `${n}=${alive(p) ? p : 'stopped'}`).join(' ') || 'none'}`));
}

try {
  if (cmd === 'up' || cmd === 'start') await up('prod');
  else if (cmd === 'dev') await up('dev');
  else if (cmd === 'down' || cmd === 'stop') {
    step('Stopping Sutra…');
    await stopAll();
    run('docker', ['compose', 'stop']);
    console.log(c.ok('Stopped.'));
  } else if (cmd === 'status') await status();
  else if (cmd === 'seed') {
    loadEnv();
    run(process.execPath, [tsxCli, 'src/cli/seed.ts'], { cwd: join(ROOT, 'apps/api') });
  } else if (cmd === 'logs') {
    spawn('tail', ['-n', '40', '-F', ...['api', 'worker', 'web', 'demo-site'].map((n) => join(LOGS, `${n}.log`))], { stdio: 'inherit' });
  } else {
    console.log('Usage: pnpm sutra [up|dev|down|status|seed|logs]');
    process.exitCode = 1;
  }
} catch (err) {
  console.error(c.bad(`\n✖ ${err.message}`));
  process.exitCode = 1;
}
