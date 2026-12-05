import type { AskRequest, AskResponse, WidgetConfig } from '@sutra/shared';
import type { WidgetAvailability } from './availability';
import type { Boot } from './boot';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
  ) {
    super(message);
  }
}

export interface SourceSection {
  chunkId: string;
  heading: string | null;
  page: number | null;
  text: string;
  target: boolean;
}

export interface SourceData {
  document: { id: string; title: string; kind: string; pageCount: number | null; hasOriginal: boolean; url: string | null };
  target: { chunkId: string; page: number | null; pageEnd: number | null; heading: string | null; excerpt: string; highlight: string | null };
  sections: SourceSection[];
}

export interface LeadMessage {
  id: number;
  sender: 'visitor' | 'owner';
  body: string;
  created_at: string;
}

export interface TranscriptMessage {
  role: 'visitor' | 'bot';
  text: string;
  sources?: string[];
}

async function parse<T>(res: Response): Promise<T> {
  if (res.ok) return (await res.json()) as T;
  let message = 'Something went wrong. Please try again.';
  let code = 'error';
  try {
    const body = (await res.json()) as { error?: { message?: string; code?: string } };
    if (body.error?.message) message = body.error.message;
    if (body.error?.code) code = body.error.code;
  } catch {
    // not JSON
  }
  throw new ApiError(message, res.status, code);
}

/** Every call the widget makes. GETs carry the key in the URL so they need no CORS preflight. */
export class Api {
  /** Told when a reply outside /v1/ask says the assistant is paused (a page loaded before the pause still shows the
   *  microphone, and /v1/transcribe then answers with no text). */
  onAvailability?: (a: WidgetAvailability) => void;

  constructor(
    private readonly boot: Boot,
    private readonly visitor: string,
  ) {}

  private url(path: string, query: Record<string, string> = {}): string {
    const u = new URL(path, this.boot.base);
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    return u.toString();
  }

  private headers(json = true): Record<string, string> {
    const h: Record<string, string> = { 'x-sutra-key': this.boot.key, 'x-sutra-visitor': this.visitor };
    if (json) h['content-type'] = 'application/json';
    if (this.boot.preview) h['x-sutra-channel'] = 'preview';
    else if (this.boot.mode === 'page') h['x-sutra-channel'] = 'share';
    return h;
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(this.url(path), { method: 'POST', headers: this.headers(), body: JSON.stringify(body) });
    return parse<T>(res);
  }

  config(): Promise<WidgetConfig> {
    return fetch(this.url('/v1/widget/config', { key: this.boot.key })).then((r) => parse<WidgetConfig>(r));
  }

  ask(req: AskRequest): Promise<AskResponse> {
    return this.post<AskResponse>('/v1/ask', req);
  }

  suggest(q: string, signal: AbortSignal): Promise<{ items: string[]; didYouMean: string | null }> {
    return fetch(this.url('/v1/suggest', { key: this.boot.key, q }), { signal }).then((r) => parse(r));
  }

  async feedback(questionId: string, value: 1 | -1 | 0): Promise<void> {
    if (this.boot.preview) return;
    await this.post('/v1/feedback', { questionId, value });
  }

  source(token: string): Promise<SourceData> {
    return fetch(this.url(`/v1/source/${encodeURIComponent(token)}`)).then((r) => parse<SourceData>(r));
  }

  /** URL of the full source viewer page (pdf.js, highlighted passage) on the Sutra host. */
  viewerUrl(token: string): string {
    return this.url(`/source/${encodeURIComponent(token)}`);
  }

  /** `partial` marks a live-caption request: the server skips it when busy instead of queueing. */
  async transcribe(pcm: Int16Array, partial = false): Promise<string> {
    const body = new ArrayBuffer(pcm.byteLength);
    new Int16Array(body).set(pcm);
    const res = await fetch(this.url('/v1/transcribe', partial ? { partial: '1' } : {}), {
      method: 'POST',
      headers: { ...this.headers(false), 'content-type': 'application/octet-stream' },
      body,
    });
    const out = await parse<{ text: string; availability?: WidgetAvailability }>(res);
    if (out.availability) this.onAvailability?.(out.availability);
    return out.text;
  }

  async transcript(messages: TranscriptMessage[]): Promise<Blob> {
    const res = await fetch(this.url('/v1/transcript'), { method: 'POST', headers: this.headers(), body: JSON.stringify({ messages }) });
    if (!res.ok) await parse(res);
    return res.blob();
  }

  /** question: "Leave your question" while the assistant is paused or taking messages. */
  lead(body: {
    name: string;
    email?: string;
    phone?: string;
    message?: string;
    consent: boolean;
    questionId?: string | null;
    question?: string;
  }): Promise<{ leadId: string; token: string }> {
    return this.post('/v1/leads', body);
  }

  leadMessages(token: string): Promise<LeadMessage[]> {
    return fetch(this.url(`/v1/leads/${encodeURIComponent(token)}/messages`)).then((r) => parse<LeadMessage[]>(r));
  }

  leadSend(token: string, body: string): Promise<{ ok: boolean; id: number }> {
    return this.post(`/v1/leads/${encodeURIComponent(token)}/messages`, { body });
  }

  leadEvents(token: string): EventSource {
    return new EventSource(this.url(`/v1/leads/${encodeURIComponent(token)}/events`));
  }
}
