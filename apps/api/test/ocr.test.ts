/**
 * OCR time limits, with tesseract.js and the page renderer replaced by stand-ins. tesseract.js never settles a
 * job whose worker was stopped, nor a start that failed, so these check that no page can hold up a file.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => {
  type Job = { ms: number | null; text: string };
  const state = {
    starts: [] as (number | null)[], // per createWorker call: start delay in ms, or null for never
    jobs: [] as Job[], // per recognize call: delay in ms (null = never), text
    created: 0,
    terminated: 0,
  };
  const later = <T>(ms: number | null, value: T) => new Promise<T>((resolve) => ms !== null && setTimeout(() => resolve(value), ms));
  return {
    state,
    createWorker: () => {
      state.created++;
      const delay = state.starts.length ? (state.starts.shift() as number | null) : 0;
      // Like tesseract.js: one job after another, and a stopped worker never settles its jobs.
      let chain: Promise<unknown> = Promise.resolve();
      let stopped = false;
      const worker = {
        recognize: () => {
          const job = state.jobs.shift() ?? { ms: 0, text: 'text' };
          const run = chain.then(() => (stopped ? new Promise<never>(() => undefined) : later(job.ms, { data: { text: job.text } })));
          chain = run;
          return run;
        },
        terminate: async () => {
          stopped = true;
          state.terminated++;
        },
      };
      return later(delay, worker);
    },
  };
});

vi.mock('tesseract.js', () => ({ createWorker: fake.createWorker }));
vi.mock('@sutra/engine/thumbs', () => ({ pdfPageImage: async () => Buffer.from('page image') }));

const { createOcr } = await import('../src/services/ocr');

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as unknown as Parameters<typeof createOcr>[0];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  fake.state.starts = [];
  fake.state.jobs = [];
  fake.state.created = 0;
  fake.state.terminated = 0;
});

describe('OCR time limits', () => {
  it('does not stop the worker while a page is being read, however long since the last one', async () => {
    const ocr = createOcr(log, { idleMs: 100, pageMs: 2_000, startMs: 2_000 });
    fake.state.jobs = [
      { ms: 10, text: 'first page' },
      { ms: 300, text: 'second page' },
    ];
    expect(await ocr('a.pdf', 1)).toBe('first page');
    await sleep(50);
    // The second page starts before the idle time is up and is still being read when it would have passed.
    expect(await ocr('a.pdf', 2)).toBe('second page');
    expect(fake.state.terminated).toBe(0);
    expect(fake.state.created).toBe(1);
    await sleep(150);
    expect(fake.state.terminated).toBe(1);
    await ocr.close();
  });

  it('gives up on a start that never finishes, and the next page starts a new worker', async () => {
    const ocr = createOcr(log, { idleMs: 1_000, pageMs: 1_000, startMs: 100 });
    fake.state.starts = [null, 0];
    expect(await ocr('a.pdf', 1)).toBeNull();
    fake.state.jobs = [{ ms: 0, text: 'read after all' }];
    expect(await ocr('a.pdf', 2)).toBe('read after all');
    expect(fake.state.created).toBe(2);
    await ocr.close();
  });

  it('skips a page that never finishes and replaces the worker', async () => {
    const ocr = createOcr(log, { idleMs: 1_000, pageMs: 100, startMs: 1_000 });
    fake.state.jobs = [
      { ms: null, text: '' },
      { ms: 0, text: 'next page' },
    ];
    expect(await ocr('a.pdf', 1)).toBeNull();
    await sleep(10);
    expect(fake.state.terminated).toBe(1);
    expect(await ocr('a.pdf', 2)).toBe('next page');
    expect(fake.state.created).toBe(2);
    await ocr.close();
  });

  it('reads two files at once: a stuck page costs the other file nothing and stops only its own worker', async () => {
    const ocr = createOcr(log, { idleMs: 1_000, pageMs: 100, startMs: 1_000 });
    fake.state.jobs = [
      { ms: null, text: '' },
      { ms: 0, text: 'page of the other file' },
    ];
    const [a, b] = await Promise.all([ocr('a.pdf', 1), ocr('b.pdf', 1)]);
    expect(a).toBeNull();
    expect(b).toBe('page of the other file');
    expect(fake.state.created).toBe(2);
    expect(fake.state.terminated).toBe(1);
    await ocr.close();
    expect(fake.state.terminated).toBe(2);
  });

  it('turns OCR off after two failed starts instead of starting a worker for every page', async () => {
    const ocr = createOcr(log, { idleMs: 1_000, pageMs: 1_000, startMs: 50 });
    fake.state.starts = [null, null];
    expect(await ocr('a.pdf', 1)).toBeNull();
    expect(await ocr('a.pdf', 2)).toBeNull();
    expect(await ocr('a.pdf', 3)).toBeNull();
    expect(fake.state.created).toBe(2);
    await ocr.close();
  });

  it('closes promptly even while a start is stuck', async () => {
    const ocr = createOcr(log, { idleMs: 1_000, pageMs: 1_000, startMs: 150 });
    fake.state.starts = [null];
    const pending = ocr('a.pdf', 1);
    await sleep(10); // the page has reached the stuck start
    expect(fake.state.created).toBe(1);
    const t0 = Date.now();
    await ocr.close();
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(await pending).toBeNull();
    // Nothing starts again once closed.
    expect(await ocr('a.pdf', 2)).toBeNull();
    expect(fake.state.created).toBe(1);
  });
});
