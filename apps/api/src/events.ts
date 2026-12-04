import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Sql } from '@sutra/db';
import type { UploadProgressEvent } from '@sutra/shared';
import { CACHE_CHANNEL, PROGRESS_CHANNEL } from './ingest/pipeline';
import type { Logger } from './log';
import { clearBotCache } from './services/ask';
import { forgetScope } from './services/scope';

export const LEAD_CHANNEL = 'sutra_lead';

export interface HubEvent {
  type: 'progress' | 'lead' | 'message' | 'cache';
  data: unknown;
}

type Listener = (ev: HubEvent) => void;

/** Fan-out of server-sent events: dashboard subscribers per bot, visitor subscribers per lead. */
export class EventHub {
  private readonly bots = new Map<string, Set<Listener>>();
  private readonly leads = new Map<string, Set<Listener>>();
  private readonly fileBots = new Map<string, { bots: string[]; at: number }>();

  constructor(
    private readonly sql: Sql,
    private readonly log: Logger,
  ) {}

  async start(): Promise<void> {
    await this.sql.listen(PROGRESS_CHANNEL, (payload) => void this.onProgress(payload));
    await this.sql.listen(CACHE_CHANNEL, (payload) => {
      try {
        const { bots } = JSON.parse(payload) as { bots: string[] };
        for (const b of bots) {
          clearBotCache(b);
          forgetScope(b);
          this.emitBot(b, { type: 'cache', data: { botId: b } });
        }
      } catch {
        // ignore malformed payloads
      }
    });
    await this.sql.listen(LEAD_CHANNEL, (payload) => {
      try {
        const ev = JSON.parse(payload) as { botId: string; leadId: string; kind: 'lead' | 'message'; data: unknown; to: 'owner' | 'visitor' | 'both' };
        if (ev.to !== 'visitor') this.emitBot(ev.botId, { type: ev.kind, data: ev.data });
        if (ev.to !== 'owner') this.emitLead(ev.leadId, { type: ev.kind, data: ev.data });
      } catch {
        // ignore
      }
    });
  }

  private async onProgress(payload: string): Promise<void> {
    let ev: UploadProgressEvent;
    try {
      ev = JSON.parse(payload) as UploadProgressEvent;
    } catch {
      return;
    }
    let entry = this.fileBots.get(ev.fileId);
    if (!entry || Date.now() - entry.at > 10_000) {
      const rows = await this.sql<{ bot_id: string }[]>`SELECT DISTINCT bot_id FROM documents WHERE file_id = ${ev.fileId}`;
      entry = { bots: rows.map((r) => r.bot_id), at: Date.now() };
      this.fileBots.set(ev.fileId, entry);
    }
    for (const b of entry.bots) {
      if (ev.status === 'ready' || ev.status === 'failed') forgetScope(b);
      this.emitBot(b, { type: 'progress', data: ev });
    }
  }

  emitBot(botId: string, ev: HubEvent): void {
    for (const l of this.bots.get(botId) ?? []) l(ev);
  }

  emitLead(leadId: string, ev: HubEvent): void {
    for (const l of this.leads.get(leadId) ?? []) l(ev);
  }

  private add(map: Map<string, Set<Listener>>, key: string, l: Listener): () => void {
    const set = map.get(key) ?? new Set<Listener>();
    set.add(l);
    map.set(key, set);
    return () => {
      set.delete(l);
      if (!set.size) map.delete(key);
    };
  }

  /** Opens an SSE stream on `reply` and forwards events until the client goes away. */
  stream(req: FastifyRequest, reply: FastifyReply, kind: 'bot' | 'lead', key: string, hello?: HubEvent): void {
    reply.hijack();
    const res = reply.raw;
    const origin = req.headers.origin;
    const headers: Record<string, string> = {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    };
    if (origin && kind === 'lead') {
      headers['access-control-allow-origin'] = origin;
      headers.vary = 'Origin';
    }
    res.writeHead(200, headers);
    res.write('retry: 3000\n\n');
    const send = (ev: HubEvent) => {
      res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev.data)}\n\n`);
    };
    if (hello) send(hello);
    const off = this.add(kind === 'bot' ? this.bots : this.leads, key, send);
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    req.raw.on('close', () => {
      clearInterval(ping);
      off();
    });
    this.log.debug({ kind }, 'sse open');
  }
}
