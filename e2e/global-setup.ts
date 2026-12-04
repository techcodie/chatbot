/** Fails fast, in plain words, when the app is not running. */
export default async function globalSetup(): Promise<void> {
  const checks = [
    ['web app', process.env.E2E_BASE ?? 'http://localhost:4800'],
    ['API', 'http://127.0.0.1:4801/healthz'],
    ['demo shop', process.env.E2E_DEMO ?? 'http://localhost:4802'],
  ] as const;
  for (const [name, url] of checks) {
    const ok = await fetch(url).then((r) => r.ok).catch(() => false);
    if (!ok) throw new Error(`The ${name} is not answering at ${url}. Start Sutra with "pnpm sutra up" first.`);
  }
  // Answers need the models; wait for them (they load in the background after a restart).
  for (let i = 0; i < 60; i++) {
    const r = (await fetch('http://127.0.0.1:4801/readyz').then((x) => x.json()).catch(() => null)) as { models?: { job: string; state: string }[] } | null;
    const ready = (job: string) => r?.models?.some((m) => m.job === job && m.state === 'ready');
    if (ready('embed') && ready('rerank') && ready('qa')) return;
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error('The answer models did not finish loading within two minutes. Check /readyz.');
}
