import { Type } from '@sinclair/typebox';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { LEAD_CHANNEL, type EventHub } from '../events';
import { sendMail } from '../lib/mail';
import { limits } from '../lib/ratelimit';
import { sign, verify } from '../lib/security';
import { normalizeQuestion } from '@sutra/engine';
import { readSettings } from '../services/bots';
import { billingOn } from '../services/billing/mode';
import { ownerContact } from '../services/billing/state';
import { config } from '../config';
import { resolvePublicBot } from './v1';
import { HttpError, isUuid, ownedBot, requireCsrf, requireUser } from './util';

interface LeadToken {
  l: string;
  b: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE = /^\+?[\d\s()-]{7,20}$/;

async function notify(ctx: AppContext, payload: { botId: string; leadId: string; kind: 'lead' | 'message'; data: unknown; to: 'owner' | 'visitor' | 'both' }): Promise<void> {
  await ctx.sql`SELECT pg_notify(${LEAD_CHANNEL}, ${JSON.stringify(payload)})`;
}

/** "Talk to a person": visitors leave details, owners answer from the Inbox, replies arrive live in the widget. */
export async function leadRoutes(app: FastifyInstance, ctx: AppContext, hub: EventHub): Promise<void> {
  const { sql } = ctx;

  // ---------------------------------------------------------------- visitor side (publishable key)
  app.post(
    '/v1/leads',
    {
      schema: {
        hide: true,
        body: Type.Object({
          name: Type.String({ minLength: 1, maxLength: 80 }),
          email: Type.Optional(Type.String({ maxLength: 200 })),
          phone: Type.Optional(Type.String({ maxLength: 30 })),
          message: Type.Optional(Type.String({ maxLength: 2000 })),
          consent: Type.Boolean(),
          questionId: Type.Optional(Type.Union([Type.String({ maxLength: 20 }), Type.Null()])),
          /** "Leave your question" while the assistant is paused or taking messages (billing modes only). */
          question: Type.Optional(Type.String({ maxLength: 500 })),
        }),
      },
    },
    async (req) => {
      const { bot } = await resolvePublicBot(ctx, req);
      if (limits.handoff.take(`ip:${req.ip}`)) throw new HttpError(429, 'You have sent several requests just now. Please wait a minute.', 'rate_limited');
      const body = req.body as { name: string; email?: string; phone?: string; message?: string; consent: boolean; questionId?: string | null; question?: string };
      if (!body.consent) throw new HttpError(400, 'Please tick the box so we may contact you.', 'consent');
      const email = body.email?.trim() || null;
      const phone = body.phone?.trim() || null;
      if (!email && !phone) throw new HttpError(400, 'Leave an email or a phone number so we can reply.', 'contact_required');
      if (email && !EMAIL.test(email)) throw new HttpError(400, 'That email address does not look right.', 'bad_email');
      if (phone && !PHONE.test(phone)) throw new HttpError(400, 'That phone number does not look right.', 'bad_phone');
      const billing = billingOn();
      const question = billing ? (body.question ?? '').trim() : '';
      const message = (body.message ?? '').trim() || question;
      let qid = body.questionId && /^\d+$/.test(body.questionId) ? Number(body.questionId) : null;
      if (question && qid === null) {
        // Filed as an unanswered question too, so it shows in Unanswered and in the Inbox.
        const channel = req.headers['x-sutra-channel'] === 'share' ? 'share' : 'widget';
        const [q] = await sql<{ id: number }[]>`
          INSERT INTO questions (bot_id, text, norm, outcome, via, channel)
          VALUES (${bot.id}, ${question}, ${normalizeQuestion(question)}, 'none', 'text', ${channel}) RETURNING id`;
        qid = q?.id ?? null;
      }
      const [lead] = await sql<{ id: string; created_at: Date }[]>`
        INSERT INTO leads (workspace_id, bot_id, question_id, name, email, phone, message, consent)
        VALUES (${bot.workspace_id}, ${bot.id},
                (SELECT id FROM questions WHERE id = ${qid} AND bot_id = ${bot.id}),
                ${body.name.trim()}, ${email}, ${phone}, ${message}, true)
        RETURNING id, created_at`;
      if (message) await sql`INSERT INTO lead_messages (lead_id, sender, body) VALUES (${lead!.id}, 'visitor', ${message})`;
      await notify(ctx, { botId: bot.id, leadId: lead!.id, kind: 'lead', data: { id: lead!.id, name: body.name.trim() }, to: 'owner' });
      const s = readSettings(bot.name, bot.settings);
      // In billing modes the "Leave your question" form shows even with contact switched off, so a lead always
      // reaches someone: the workspace owner when the assistant has no notify address. The text never includes the
      // question.
      const notifyTo = s.contact.notifyEmail || (billing ? ((await ownerContact(sql, bot.workspace_id))?.email ?? '') : '');
      if (notifyTo) {
        void sendMail(ctx.log, notifyTo, `New message for ${bot.name}`, `${body.name.trim()} would like to talk to a person.\n\nReply from your Inbox: ${config.publicUrl}/app/inbox\n`);
      }
      return { leadId: lead!.id, token: sign({ l: lead!.id, b: bot.id } satisfies LeadToken, 30 * 24 * 3600) };
    },
  );

  function leadFromToken(token: string): LeadToken {
    const t = verify<LeadToken>(token);
    if (!t) throw new HttpError(410, 'This conversation has expired.', 'expired');
    return t;
  }

  app.get('/v1/leads/:token/messages', { schema: { hide: true } }, async (req) => {
    const t = leadFromToken((req.params as { token: string }).token);
    const rows = await sql<{ id: number; sender: string; body: string; created_at: Date }[]>`
      SELECT m.id, m.sender, m.body, m.created_at FROM lead_messages m JOIN leads l ON l.id = m.lead_id
      WHERE m.lead_id = ${t.l} AND l.bot_id = ${t.b} ORDER BY m.id LIMIT 200`;
    return rows;
  });

  app.post('/v1/leads/:token/messages', { schema: { hide: true, body: Type.Object({ body: Type.String({ minLength: 1, maxLength: 2000 }) }) } }, async (req) => {
    const t = leadFromToken((req.params as { token: string }).token);
    if (limits.handoff.take(`lead:${t.l}`)) throw new HttpError(429, 'Please wait a moment before sending more.', 'rate_limited');
    const [lead] = await sql<{ id: string }[]>`UPDATE leads SET status = 'open', updated_at = now() WHERE id = ${t.l} AND bot_id = ${t.b} RETURNING id`;
    if (!lead) throw new HttpError(404, 'This conversation was closed.', 'gone');
    const text = (req.body as { body: string }).body.trim();
    const [m] = await sql<{ id: number; created_at: Date }[]>`INSERT INTO lead_messages (lead_id, sender, body) VALUES (${t.l}, 'visitor', ${text}) RETURNING id, created_at`;
    await notify(ctx, { botId: t.b, leadId: t.l, kind: 'message', data: { leadId: t.l, id: m!.id, sender: 'visitor', body: text, created_at: m!.created_at }, to: 'both' });
    return { ok: true, id: m!.id };
  });

  /** Live replies for the visitor, over server-sent events. */
  app.get('/v1/leads/:token/events', { schema: { hide: true } }, async (req, reply) => {
    const t = leadFromToken((req.params as { token: string }).token);
    hub.stream(req, reply, 'lead', t.l);
  });

  // ---------------------------------------------------------------- owner side (dashboard)
  app.get('/api/bots/:id/leads', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    return sql<{ id: string; name: string; email: string | null; phone: string | null; status: string; seen_at: Date | null; created_at: Date; updated_at: Date; last: string | null; last_sender: string | null; question: string | null }[]>`
      SELECT l.id, l.name, l.email, l.phone, l.status, l.seen_at, l.created_at, l.updated_at,
             (SELECT body FROM lead_messages m WHERE m.lead_id = l.id ORDER BY m.id DESC LIMIT 1) AS last,
             (SELECT sender FROM lead_messages m WHERE m.lead_id = l.id ORDER BY m.id DESC LIMIT 1) AS last_sender,
             (SELECT text FROM questions q WHERE q.id = l.question_id) AS question
      FROM leads l WHERE l.bot_id = ${bot.id} ORDER BY l.updated_at DESC LIMIT 200`;
  });

  app.get('/api/leads/:id', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    if (!isUuid(id)) throw new HttpError(404, 'Not found.');
    const [lead] = await sql<{ id: string; bot_id: string; name: string; email: string | null; phone: string | null; status: string; created_at: Date; question: string | null }[]>`
      SELECT l.id, l.bot_id, l.name, l.email, l.phone, l.status, l.created_at, (SELECT text FROM questions q WHERE q.id = l.question_id) AS question
      FROM leads l WHERE l.id = ${id} AND l.workspace_id = ${user.workspaceId}`;
    if (!lead) throw new HttpError(404, 'Not found.');
    await sql`UPDATE leads SET seen_at = now() WHERE id = ${id}`;
    const messages = await sql`SELECT id, sender, body, created_at FROM lead_messages WHERE lead_id = ${id} ORDER BY id LIMIT 500`;
    return { lead, messages };
  });

  app.post('/api/leads/:id/reply', { schema: { hide: true, body: Type.Object({ body: Type.String({ minLength: 1, maxLength: 2000 }) }) } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    if (!isUuid(id)) throw new HttpError(404, 'Not found.');
    const [lead] = await sql<{ bot_id: string }[]>`UPDATE leads SET updated_at = now(), seen_at = now() WHERE id = ${id} AND workspace_id = ${user.workspaceId} RETURNING bot_id`;
    if (!lead) throw new HttpError(404, 'Not found.');
    const text = (req.body as { body: string }).body.trim();
    const [m] = await sql<{ id: number; created_at: Date }[]>`INSERT INTO lead_messages (lead_id, sender, body) VALUES (${id}, 'owner', ${text}) RETURNING id, created_at`;
    await notify(ctx, { botId: lead.bot_id, leadId: id, kind: 'message', data: { leadId: id, id: m!.id, sender: 'owner', body: text, created_at: m!.created_at }, to: 'both' });
    return { ok: true, id: m!.id, created_at: m!.created_at };
  });

  app.post('/api/leads/:id/status', { schema: { hide: true, body: Type.Object({ status: Type.Union([Type.Literal('open'), Type.Literal('closed')]) }) } }, async (req) => {
    requireCsrf(req);
    const user = requireUser(req);
    const id = (req.params as { id: string }).id;
    if (!isUuid(id)) throw new HttpError(404, 'Not found.');
    const status = (req.body as { status: string }).status;
    const rows = await sql`UPDATE leads SET status = ${status}, updated_at = now() WHERE id = ${id} AND workspace_id = ${user.workspaceId} RETURNING id`;
    if (!rows[0]) throw new HttpError(404, 'Not found.');
    return { ok: true };
  });
}
