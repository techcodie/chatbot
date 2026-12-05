/**
 * The owner's data export (works in every mode, paused included). It is streamed, never built in memory: a busy
 * workspace keeps hundreds of thousands of questions, and one JSON object of them could push the API container,
 * which also holds the models, out of memory.
 */
import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { Sql } from '@sutra/db';
import type { WorkspaceExport } from '@sutra/shared';
import type { AppContext } from '../context';
import { limits } from '../lib/ratelimit';
import { HttpError, isUuid, noStore, requireUser } from './util';
import { streamOriginal } from './v1';

const BATCH = 500;
type Row<K extends keyof WorkspaceExport> = WorkspaceExport[K] extends (infer T)[] ? T : never;

const iso = (d: Date): string => d.toISOString();

/** Yields one array's rows as JSON, separated by commas, from a cursor. */
async function* arrayOf<T>(name: string, rows: AsyncIterable<T[]>, first: boolean): AsyncGenerator<string> {
  yield `${first ? '' : ','}${JSON.stringify(name)}:[`;
  let n = 0;
  for await (const batch of rows) {
    for (const r of batch) yield `${n++ ? ',' : ''}${JSON.stringify(r)}`;
  }
  yield ']';
}

async function* mapped<R, T>(rows: AsyncIterable<R[]>, fn: (r: R) => T): AsyncGenerator<T[]> {
  for await (const batch of rows) yield batch.map(fn);
}

/** Leads in batches of 500, with one query for each batch's messages. */
async function* leadBatches(sql: Sql, workspaceId: string): AsyncGenerator<Row<'leads'>[]> {
  const cursor = sql<{ id: string; bot_id: string; name: string; email: string | null; phone: string | null; status: string; created_at: Date }[]>`
    SELECT id, bot_id, name, email, phone, status, created_at FROM leads WHERE workspace_id = ${workspaceId} ORDER BY created_at, id`.cursor(BATCH);
  for await (const batch of cursor) {
    const ids = batch.map((l) => l.id);
    const msgs = await sql<{ lead_id: string; sender: string; body: string; created_at: Date }[]>`
      SELECT lead_id, sender, body, created_at FROM lead_messages WHERE lead_id = ANY(${ids}::uuid[]) ORDER BY id`;
    const byLead = new Map<string, Row<'leads'>['messages']>();
    for (const m of msgs) {
      const list = byLead.get(m.lead_id) ?? [];
      list.push({ sender: m.sender, body: m.body, createdAt: iso(m.created_at) });
      byLead.set(m.lead_id, list);
    }
    yield batch.map((l) => ({
      id: l.id,
      assistantId: l.bot_id,
      name: l.name,
      email: l.email,
      phone: l.phone,
      status: l.status,
      createdAt: iso(l.created_at),
      messages: byLead.get(l.id) ?? [],
    }));
  }
}

/** The export JSON in pieces: the header fields, then each array from a cursor, one JSON.stringify per row. */
export async function* exportStream(sql: Sql, workspaceId: string, now: Date): AsyncGenerator<string> {
  const [w] = await sql<{ id: string; name: string; created_at: Date }[]>`SELECT id, name, created_at FROM workspaces WHERE id = ${workspaceId}`;
  if (!w) throw new HttpError(404, 'Workspace not found.', 'not_found');
  yield `{"format":"sutra-export-1","exportedAt":${JSON.stringify(now.toISOString())},"workspace":${JSON.stringify({ id: w.id, name: w.name, createdAt: iso(w.created_at) })},`;

  const bots = sql<{ id: string; name: string; slug: string; created_at: Date }[]>`
    SELECT id, name, slug, created_at FROM bots WHERE workspace_id = ${workspaceId} ORDER BY created_at, id`.cursor(BATCH);
  yield* arrayOf<Row<'assistants'>>('assistants', mapped(bots, (b) => ({ id: b.id, name: b.name, slug: b.slug, createdAt: iso(b.created_at) })), true);

  const docs = sql<{
    id: string; bot_id: string; title: string; original_name: string | null; kind: string; size_bytes: number; source_url: string | null;
    category: string | null; is_library: boolean; has_original: boolean; created_at: Date;
  }[]>`
    SELECT d.id, d.bot_id, d.title, d.original_name, f.kind, f.size_bytes, d.source_url, c.name AS category, d.is_library,
           (f.storage_key IS NOT NULL AND f.kind <> 'url') AS has_original, d.created_at
    FROM documents d JOIN files f ON f.id = d.file_id LEFT JOIN categories c ON c.id = d.category_id
    WHERE d.workspace_id = ${workspaceId} AND d.deleted_at IS NULL ORDER BY d.created_at, d.id`.cursor(BATCH);
  yield* arrayOf<Row<'documents'>>(
    'documents',
    mapped(docs, (d) => ({
      id: d.id,
      assistantId: d.bot_id,
      title: d.title,
      originalName: d.original_name,
      kind: d.kind,
      sizeBytes: Number(d.size_bytes),
      sourceUrl: d.source_url,
      category: d.category,
      library: d.is_library,
      hasOriginal: d.has_original,
      createdAt: iso(d.created_at),
    })),
    false,
  );

  const faqs = sql<{ id: string; bot_id: string; question: string; answer: string; category: string | null; created_at: Date; updated_at: Date }[]>`
    SELECT f.id, f.bot_id, f.question, f.answer, c.name AS category, f.created_at, f.updated_at
    FROM faqs f LEFT JOIN categories c ON c.id = f.category_id
    WHERE f.workspace_id = ${workspaceId} AND f.deleted_at IS NULL ORDER BY f.created_at, f.id`.cursor(BATCH);
  yield* arrayOf<Row<'faqs'>>(
    'faqs',
    mapped(faqs, (f) => ({ id: f.id, assistantId: f.bot_id, question: f.question, answer: f.answer, category: f.category, createdAt: iso(f.created_at), updatedAt: iso(f.updated_at) })),
    false,
  );

  yield* arrayOf<Row<'leads'>>('leads', leadBatches(sql, workspaceId), false);

  const questions = sql<{ id: number; bot_id: string; text: string; outcome: string; channel: string; via: string; feedback: number | null; created_at: Date }[]>`
    SELECT q.id, q.bot_id, q.text, q.outcome, q.channel, q.via, q.feedback, q.created_at
    FROM questions q JOIN bots b ON b.id = q.bot_id WHERE b.workspace_id = ${workspaceId} ORDER BY q.id`.cursor(BATCH);
  yield* arrayOf<Row<'questions'>>(
    'questions',
    mapped(questions, (q) => ({ id: String(q.id), assistantId: q.bot_id, text: q.text, outcome: q.outcome, channel: q.channel, via: q.via, feedback: q.feedback, createdAt: iso(q.created_at) })),
    false,
  );
  yield '}';
}

export async function exportRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { sql } = ctx;

  app.get('/api/export', { schema: { hide: true } }, async (req, reply) => {
    const user = requireUser(req);
    // The public demo session shares the sample workspace: its leads and visitor questions are not for downloading.
    if (user.isSample) throw new HttpError(409, 'The sample workspace has no export.', 'sample');
    if (limits.exportData.take(`ws:${user.workspaceId}`)) throw new HttpError(429, 'You have tried this several times just now. Please wait a minute.', 'rate_limited');
    const now = new Date();
    noStore(reply);
    reply.header('content-type', 'application/json; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="sutra-export-${now.toISOString().slice(0, 10)}.json"`);
    // Readable.from applies backpressure, so the rows never pile up in memory.
    return reply.send(Readable.from(exportStream(sql, user.workspaceId, now)));
  });

  app.get('/api/documents/:id/original', { schema: { hide: true } }, async (req, reply) => {
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    const missing = () => new HttpError(404, 'This document has no original file.', 'not_found');
    if (!isUuid(id)) throw missing();
    // Library books are documents of the workspace too (is_library), pointing at shared files.
    const [d] = await sql<{ title: string; original_name: string | null; storage_key: string | null; gzipped: boolean; mime: string; kind: string }[]>`
      SELECT d.title, d.original_name, f.storage_key, f.gzipped, f.mime, f.kind
      FROM documents d JOIN files f ON f.id = d.file_id
      WHERE d.id = ${id} AND d.workspace_id = ${user.workspaceId} AND d.deleted_at IS NULL`;
    if (!d || !d.storage_key || d.kind === 'url') throw missing();
    const name = d.original_name || d.title;
    reply.header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
    return streamOriginal(ctx, req, reply, d.storage_key, d.gzipped, d.mime);
  });
}
