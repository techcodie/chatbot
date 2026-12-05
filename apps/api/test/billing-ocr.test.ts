/** OCR past the month's number (BILLING_MODE manual): reading slows down in runs of 20 pages, never stops. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type PgBoss from 'pg-boss';
import type { ExtractedPage } from '@sutra/engine/extract/index';

const PAGES = 30;

vi.mock('@sutra/engine/extract/index', async (importOriginal) => {
  const real = await importOriginal<typeof import('@sutra/engine/extract/index')>();
  async function* scanned(_path: string, opts: { startIndex?: number }): AsyncGenerator<ExtractedPage> {
    for (let i = opts.startIndex ?? 0; i < PAGES; i++) {
      yield { index: i, page: i + 1, total: PAGES, blocks: [], progress: { done: i + 1, total: PAGES, unit: 'page' }, scanned: true };
    }
  }
  return { ...real, extractorFor: () => scanned };
});

const { ingestFile } = await import('../src/ingest/pipeline');
const { requeueDeferred } = await import('../src/jobs');
const helpers = await import('./billing-helpers');

let h: Awaited<ReturnType<typeof helpers.startHarness>>;

beforeAll(async () => {
  helpers.setBillingMode('manual');
  h = await helpers.startHarness();
});

afterAll(async () => {
  helpers.setBillingMode('off');
  if (h) await h.close();
});

const ocr = async (_path: string, page: number) => `Scanned marker q${page}x with a few words about the shop and its rentals.`;

async function scannedFile(label: string): Promise<{ workspaceId: string; fileId: string }> {
  const who = await h.signup(label);
  const bot = await h.newBot(who, `Scan ${label}`);
  const res = await h.upload(who, bot.id, `${label}.txt`, `Placeholder bytes for ${label}.`);
  expect(res.statusCode, res.body).toBe(200);
  await h.call(who, 'GET', '/api/billing');
  return { workspaceId: who.workspaceId, fileId: res.json<{ document: { fileId: string } }>().document.fileId };
}

const read = (fileId: string) => ingestFile({ sql: h.ctx.sql, store: h.ctx.store, models: h.models, log: h.ctx.log, ocr }, fileId, new AbortController().signal);

describe('OCR past the month\'s number', () => {
  it('stops after 20 pages, keeps its place, and finishes on the next run', async () => {
    const f = await scannedFile('ocrslow');
    await h.ctx.sql`UPDATE usage_months SET ocr_pages = 100 WHERE workspace_id = ${f.workspaceId} AND closed_at IS NULL`;
    expect(await read(f.fileId)).toBe('deferred');
    const [mid] = await h.ctx.sql<{ status: string; checkpoint: { index: number }; progress: { message: string } }[]>`
      SELECT status, checkpoint, progress FROM files WHERE id = ${f.fileId}`;
    expect(mid?.status).toBe('processing');
    expect(mid?.checkpoint.index).toBe(19);
    expect(mid?.progress.message).toBe("Reading scanned pages more slowly: this month's OCR pages are used up.");
    expect(await read(f.fileId)).toBe('done');
    const chunks = await h.ctx.sql<{ text: string }[]>`SELECT text FROM chunks WHERE file_id = ${f.fileId} ORDER BY ord`;
    const seen = chunks.flatMap((c) => [...c.text.matchAll(/q(\d+)x/g)].map((m) => Number(m[1])));
    expect(seen).toEqual(Array.from({ length: PAGES }, (_, i) => i + 1));
  });

  it('reads in one run below the number, and counts the pages', async () => {
    const f = await scannedFile('ocrfast');
    expect(await read(f.fileId)).toBe('done');
    const [m] = await h.ctx.sql<{ ocr_pages: number }[]>`SELECT ocr_pages FROM usage_months WHERE workspace_id = ${f.workspaceId} AND closed_at IS NULL`;
    expect(m?.ocr_pages).toBe(PAGES);
  });

  it('is never put off with billing off', async () => {
    const f = await scannedFile('ocroff');
    await h.ctx.sql`UPDATE usage_months SET ocr_pages = 100 WHERE workspace_id = ${f.workspaceId} AND closed_at IS NULL`;
    helpers.setBillingMode('off');
    try {
      expect(await read(f.fileId)).toBe('done');
    } finally {
      helpers.setBillingMode('manual');
    }
  });

  it('queues the next run a minute later at background priority', async () => {
    const sent: { options: Record<string, unknown> }[] = [];
    const boss = { send: async (_q: string, _d: unknown, options: Record<string, unknown>) => { sent.push({ options }); return 'job'; } } as unknown as PgBoss;
    await requeueDeferred(boss, '00000000-0000-0000-0000-000000000001');
    expect(sent[0]?.options).toMatchObject({ startAfter: 60, priority: -1 });
  });
});
