/** The owner's export (streamed JSON) and original downloads: every mode, paused included, one workspace only. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WorkspaceExport } from '@sutra/shared';
import { exportStream } from '../src/routes/export';
import { limits } from '../src/lib/ratelimit';
import { setBillingMode, setWorkspaceBilling, startHarness, type Harness } from './billing-helpers';

let h: Harness;

beforeAll(async () => {
  setBillingMode('manual');
  h = await startHarness();
});

afterAll(async () => {
  setBillingMode('off');
  if (h) await h.close();
});

describe('export', () => {
  it('streams the workspace as one JSON, never another workspace, also while paused', async () => {
    const a = await h.signup('exp');
    const other = await h.signup('expother');
    const bot = await h.newBot(a, 'Export shop');
    const otherBot = await h.newBot(other, 'Other shop');
    await h.addFaq(a, bot.id, 'Do you deliver?', 'Yes.');
    await h.addFaq(other, otherBot.id, 'Secret other question?', 'Hidden.');
    const up = await h.upload(a, bot.id, 'notes.txt', 'Opening hours are ten to seven.');
    expect(up.statusCode).toBe(200);
    const docId = up.json<{ document: { id: string } }>().document.id;
    await h.ctx.sql`
      INSERT INTO questions (bot_id, text, norm, outcome) SELECT ${bot.id}, 'question ' || g, 'question ' || g, 'none' FROM generate_series(1, 1200) g`;
    await h.ctx.sql`
      INSERT INTO leads (workspace_id, bot_id, name, email, consent) SELECT ${a.workspaceId}, ${bot.id}, 'Lead ' || g, 'lead' || g || '@example.test', true FROM generate_series(1, 600) g`;
    const [lead] = await h.ctx.sql<{ id: string }[]>`SELECT id FROM leads WHERE bot_id = ${bot.id} LIMIT 1`;
    await h.ctx.sql`INSERT INTO lead_messages (lead_id, sender, body) VALUES (${lead!.id}, 'visitor', 'Hello there')`;
    await setWorkspaceBilling(h.ctx.sql, a.workspaceId, { trial_ends_at: new Date(Date.now() - 60_000) });

    const res = await h.call(a, 'GET', '/api/export');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="sutra-export-\d{4}-\d{2}-\d{2}\.json"$/);
    const out = res.json<WorkspaceExport>();
    expect(out.format).toBe('sutra-export-1');
    expect(out.assistants.map((b) => b.id)).toEqual([bot.id]);
    expect(out.documents.map((d) => d.id)).toEqual([docId]);
    expect(out.faqs.map((f) => f.question)).toEqual(['Do you deliver?']);
    expect(out.leads).toHaveLength(600);
    expect(out.leads.find((l) => l.id === lead!.id)?.messages.map((m) => m.body)).toEqual(['Hello there']);
    expect(out.questions).toHaveLength(1200);
    expect(res.body).not.toContain('Secret other question');

    let pieces = 0;
    for await (const _ of exportStream(h.ctx.sql, a.workspaceId, new Date())) pieces++;
    expect(pieces).toBeGreaterThan(1800);

    const original = await h.call(a, 'GET', `/api/documents/${docId}/original`);
    expect(original.statusCode).toBe(200);
    expect(original.body).toBe('Opening hours are ten to seven.');
    expect((await h.call(other, 'GET', `/api/documents/${docId}/original`)).statusCode).toBe(404);
  });

  it('answers 404 for a document whose original was removed to save space', async () => {
    const a = await h.signup('expsaved');
    const bot = await h.newBot(a, 'Saved shop');
    const up = await h.upload(a, bot.id, 'saved.txt', `Returns are free within a week. ${Date.now()}`);
    const { id: docId, fileId } = up.json<{ document: { id: string; fileId: string } }>().document;
    expect(await h.read(fileId)).toBe('done');
    expect((await h.call(a, 'POST', `/api/documents/${docId}/save-space`, {})).statusCode).toBe(200);
    const res = await h.call(a, 'GET', `/api/documents/${docId}/original`);
    expect(res.statusCode).toBe(404);
    expect(res.body).toContain('This document has no original file.');
    const out = (await h.call(a, 'GET', '/api/export')).json<WorkspaceExport>();
    expect(out.documents.find((d) => d.id === docId)).toMatchObject({ hasOriginal: false });
  });

  it('refuses the sample workspace, which the public demo session shares', async () => {
    const a = await h.signup('expsample');
    await setWorkspaceBilling(h.ctx.sql, a.workspaceId, { is_sample: true });
    try {
      const res = await h.call(a, 'GET', '/api/export');
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('sample');
    } finally {
      await setWorkspaceBilling(h.ctx.sql, a.workspaceId, { is_sample: false });
    }
  });

  it('limits exports per workspace', async () => {
    const a = await h.signup('exprate');
    limits.exportData.take(`ws:${a.workspaceId}`);
    limits.exportData.take(`ws:${a.workspaceId}`);
    expect((await h.call(a, 'GET', '/api/export')).statusCode).toBe(429);
  });
});
