import { Type } from '@sinclair/typebox';
import type { FastifyInstance } from 'fastify';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { PRODUCT_NAME } from '@sutra/shared';
import { config } from '../config';
import type { AppContext } from '../context';
import { sendMail } from '../lib/mail';
import { RateLimiter } from '../lib/ratelimit';
import { readSettings } from '../services/bots';
import { billingGate } from '../services/billing/gate';
import { resolvePublicBot } from './v1';
import { HttpError, ownedBot, requireCsrf, requireUser } from './util';

/**
 * Voice limits. A spoken question costs one final transcription plus a few live-caption ones, so
 * captions get their own bucket and are simply skipped (never queued) when the server is busy.
 */
const sttFinalIp = new RateLimiter(30, 12);
const sttCaptionIp = new RateLimiter(40, 12);
const sttBot = new RateLimiter(600, 120);

/** At most this many transcriptions run at once, so speech never starves typed answers. */
const STT_SLOTS = 1;
let sttBusy = 0;
const sttQueue: (() => void)[] = [];
async function sttSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (sttBusy >= STT_SLOTS) {
    if (sttQueue.length >= 6) throw new HttpError(503, 'Voice is busy right now. Please try again in a moment, or type your question.', 'busy');
    await new Promise<void>((r) => sttQueue.push(r));
  }
  sttBusy++;
  try {
    return await fn();
  } finally {
    sttBusy--;
    sttQueue.shift()?.();
  }
}

const INSTALL_STEPS: Record<string, string[]> = {
  html: ['Open the HTML of every page where the assistant should appear (or your shared footer/layout file).', 'Paste the snippet just before the closing </body> tag.', 'Save and publish. The chat bubble appears in the corner.'],
  wordpress: ['In WordPress, install the free plugin WPCode: Plugins → Add New Plugin, search for WPCode, then Install Now and Activate.', 'Open Code Snippets → Header & Footer and paste the snippet into the Footer box.', 'Click Save Changes. The chat bubble appears on every page, and stays when the theme updates.'],
  shopify: ['In Shopify admin, go to Online Store → Themes → … → Edit code.', 'Open layout/theme.liquid and paste the snippet just before </body>.', 'Save. The chat bubble appears across the store.'],
  wix: ['In Wix (custom code needs a paid plan with your own domain connected), open Settings → Custom code → + Add Custom Code.', 'Paste the snippet, choose "All pages" and place it in "Body - end".', 'Apply and publish the site.'],
  react: ['Add the snippet to public/index.html (Create React App / Vite) just before </body>, or in Next.js use <Script src="…/widget.js" data-bot="…" strategy="lazyOnload" /> in the root layout.', 'Deploy as usual.', 'The widget loads after the page, so it never slows the first paint.'],
};

export function snippetFor(publishableKey: string): string {
  return `<!-- ${PRODUCT_NAME} chatbot -->\n<script src="${config.publicUrl}/widget.js"\n        data-bot="${publishableKey}" defer></script>`;
}

export async function extraRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { sql } = ctx;

  // Raw 16-bit PCM, mono, 16 kHz, decoded and resampled in the visitor's browser.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 1_400_000 }, (_req, body, done) => done(null, body));

  /** Speech to text on our own server (Whisper), for browsers without built-in speech recognition. */
  app.post('/v1/transcribe', { schema: { hide: true } }, async (req) => {
    const { bot } = await resolvePublicBot(ctx, req);
    // Never a 402 while paused: a widget shows any error here as a voice failure, so it gets the paused state instead.
    const gate = await billingGate(ctx, bot.workspace_id);
    if (gate.on && gate.availability === 'paused') return { text: '', availability: 'paused' };
    // ?partial=1: a live caption while the visitor is still speaking. Best effort only.
    const partial = (req.query as { partial?: string }).partial === '1';
    if (partial) {
      if (sttBusy >= STT_SLOTS || !ctx.models.ready('stt') || sttCaptionIp.take(`ip:${req.ip}`) || sttBot.take(`bot:${bot.id}`)) return { text: '', skipped: true };
    } else if (sttFinalIp.take(`ip:${req.ip}`) || sttBot.take(`bot:${bot.id}`)) {
      throw new HttpError(429, 'Too many voice requests just now. Please wait a few seconds.', 'rate_limited');
    }
    if (!ctx.models.ready('stt')) throw new HttpError(503, 'Voice is still warming up on our side. Please type for now.', 'stt_loading');
    const buf = req.body as Buffer;
    if (!Buffer.isBuffer(buf) || buf.length < 3200 || buf.length % 2 !== 0) throw new HttpError(400, 'No speech was heard. Try again a little closer to the microphone.', 'no_audio');
    const pcm = new Int16Array(buf.buffer, buf.byteOffset, buf.length / 2);
    const audio = new Float32Array(pcm.length);
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) {
      const v = pcm[i]! / 32768;
      audio[i] = v;
      if (Math.abs(v) > peak) peak = Math.abs(v);
    }
    if (peak < 0.01) return { text: '' };
    const t0 = performance.now();
    const text = await sttSlot(() => ctx.models.transcribe(audio));
    // Whisper marks silence and noise in brackets: never show those as words.
    const clean = text.replace(/\[[^\]]*\]|\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    return { text: clean, ms: Math.round(performance.now() - t0) };
  });

  /** The visitor's conversation as a neat PDF. The widget sends what is on screen; nothing is stored. */
  app.post(
    '/v1/transcript',
    {
      schema: {
        hide: true,
        body: Type.Object({
          messages: Type.Array(
            Type.Object({
              role: Type.Union([Type.Literal('visitor'), Type.Literal('bot')]),
              text: Type.String({ maxLength: 4000 }),
              sources: Type.Optional(Type.Array(Type.String({ maxLength: 300 }), { maxItems: 5 })),
            }),
            { minItems: 1, maxItems: 120 },
          ),
        }),
      },
    },
    async (req, reply) => {
      const { bot } = await resolvePublicBot(ctx, req);
      const s = readSettings(bot.name, bot.settings);
      const { messages } = req.body as { messages: { role: 'visitor' | 'bot'; text: string; sources?: string[] }[] };
      const doc = new PDFDocument({ size: 'A4', margins: { top: 64, bottom: 64, left: 64, right: 64 }, info: { Title: `Conversation with ${s.appearance.botName}`, Author: s.appearance.botName } });
      const accent = /^#[0-9a-f]{6}$/i.test(s.appearance.accent) ? s.appearance.accent : '#9A7426';
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      const done = new Promise<void>((r) => doc.on('end', () => r()));
      doc.font('Times-Bold').fontSize(22).fillColor('#1E1626').text(s.appearance.botName);
      doc.moveDown(0.2).font('Helvetica').fontSize(9).fillColor('#6B5E72').text(`Conversation saved ${new Date().toLocaleString('en-IN', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Kolkata' })}`);
      doc.moveDown(0.6).moveTo(64, doc.y).lineTo(531, doc.y).dash(2, { space: 3 }).strokeColor(accent).stroke().undash();
      doc.moveDown(1);
      for (const m of messages) {
        if (doc.y > 720) doc.addPage();
        const label = m.role === 'visitor' ? 'You asked' : s.appearance.botName;
        doc.font('Helvetica-Bold').fontSize(8).fillColor(m.role === 'visitor' ? '#6B5E72' : accent).text(label.toUpperCase(), { characterSpacing: 1.2 });
        doc.moveDown(0.2).font(m.role === 'visitor' ? 'Times-Italic' : 'Helvetica').fontSize(m.role === 'visitor' ? 13 : 11).fillColor('#1E1626').text(m.text.slice(0, 4000), { lineGap: 2 });
        for (const src of m.sources ?? []) doc.moveDown(0.15).font('Helvetica').fontSize(8.5).fillColor('#6B5E72').text(`Source: ${src}`);
        doc.moveDown(0.9);
      }
      doc.font('Helvetica').fontSize(8).fillColor('#9B8FA0').text(`Answers come from ${s.appearance.botName}'s own documents. Made with ${PRODUCT_NAME}.`, 64, 780, { align: 'center', width: 467 });
      doc.end();
      await done;
      reply.header('content-type', 'application/pdf').header('content-disposition', `attachment; filename="conversation-${new Date().toISOString().slice(0, 10)}.pdf"`);
      return reply.send(Buffer.concat(chunks));
    },
  );

  /** What the hosted chat page (/b/<slug>) needs. Publishable keys are public by design. */
  app.get('/v1/share/:slug', { schema: { hide: true } }, async (req) => {
    const slug = (req.params as { slug: string }).slug;
    if (!/^[a-z0-9-]{1,60}$/.test(slug)) throw new HttpError(404, 'This chat page does not exist.', 'not_found');
    const [bot] = await sql<{ name: string; publishable_key: string; settings: unknown }[]>`SELECT name, publishable_key, settings FROM bots WHERE slug = ${slug}`;
    if (!bot) throw new HttpError(404, 'This chat page does not exist.', 'not_found');
    const s = readSettings(bot.name, bot.settings);
    return { name: s.appearance.botName || bot.name, publishableKey: bot.publishable_key, appearance: s.appearance };
  });

  // ---------------------------------------------------------------- dashboard extras
  app.get('/api/bots/:id/qr.:format', { schema: { hide: true } }, async (req, reply) => {
    const user = requireUser(req);
    const { id, format } = req.params as { id: string; format: string };
    const bot = await ownedBot(sql, user, id);
    const url = `${config.publicUrl}/b/${bot.slug}`;
    const color = { dark: '#1E1626', light: '#FBF7EE' };
    if (format === 'svg') {
      const svg = await QRCode.toString(url, { type: 'svg', margin: 2, color, errorCorrectionLevel: 'M' });
      reply.header('content-type', 'image/svg+xml').header('content-disposition', `inline; filename="${bot.slug}-qr.svg"`);
      return reply.send(svg);
    }
    if (format !== 'png') throw new HttpError(404, 'Use .png or .svg');
    const png = await QRCode.toBuffer(url, { type: 'png', width: 1024, margin: 2, color, errorCorrectionLevel: 'M' });
    reply.header('content-type', 'image/png').header('content-disposition', `inline; filename="${bot.slug}-qr.png"`);
    return reply.send(png);
  });

  app.get('/api/bots/:id/install', { schema: { hide: true } }, async (req) => {
    const user = requireUser(req);
    const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
    return { snippet: snippetFor(bot.publishable_key), shareUrl: `${config.publicUrl}/b/${bot.slug}`, steps: INSTALL_STEPS };
  });

  /** "Send to my developer": emails the snippet and the steps for the chosen platform. */
  app.post(
    '/api/bots/:id/send-instructions',
    { schema: { hide: true, body: Type.Object({ email: Type.String({ maxLength: 200 }), platform: Type.String({ maxLength: 20 }) }) } },
    async (req) => {
      requireCsrf(req);
      const user = requireUser(req);
      const bot = await ownedBot(sql, user, (req.params as { id: string }).id);
      const { email, platform } = req.body as { email: string; platform: string };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) throw new HttpError(400, 'That email address does not look right.');
      const steps = INSTALL_STEPS[platform] ?? INSTALL_STEPS.html!;
      const text = [
        `Hello,`,
        ``,
        `${user.name} would like the ${PRODUCT_NAME} chat assistant "${bot.name}" added to the website. It takes one snippet:`,
        ``,
        snippetFor(bot.publishable_key),
        ``,
        `Steps (${platform}):`,
        ...steps.map((s, i) => `${i + 1}. ${s}`),
        ``,
        `The key in the snippet is a publishable key: it is safe in page source and only works on the allowed websites (${bot.allowed_domains.join(', ') || 'set them under Install'}).`,
        `API reference: ${config.publicUrl}/docs`,
      ].join('\n');
      const ok = await sendMail(ctx.log, email.trim(), `Please add the ${bot.name} chat assistant to our website`, text);
      if (!ok) throw new HttpError(502, 'The email could not be sent right now. Copy the instructions instead.');
      return { ok: true };
    },
  );
}
