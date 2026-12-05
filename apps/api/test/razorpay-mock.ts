/** A stand-in for Razorpay's API on 127.0.0.1: records each call and answers from a per-test script. Never the real API. */
import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { config } from '../src/config';

export interface MockCall {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
  basic: boolean;
}

export interface MockReply {
  status: number;
  body: unknown;
}

type Handler = (call: MockCall) => MockReply | Promise<MockReply>;

interface Scripted {
  method: string;
  path: RegExp;
  handler: Handler;
  times: number;
}

export type MockSub = Record<string, unknown> & { id: string; status: string };

export interface RazorpayMock {
  calls: MockCall[];
  /** Subscriptions as Razorpay holds them; tests change them to drive sync. */
  subs: Map<string, MockSub>;
  plans: Record<string, unknown>[];
  /** The next matching call (or `times` calls) gets this answer instead of the default. */
  script(method: string, path: RegExp, handler: Handler | MockReply, times?: number): void;
  callsTo(method: string, path: RegExp): MockCall[];
  /** Every request line and body since the start (never reset) that contains a key secret or the webhook secret. */
  leaks(): string[];
  reset(): void;
  close(): Promise<void>;
}

/** Made-up keys: nothing here looks like a real key. */
export const MOCK_KEYS = { keyId: 'rzp_test_made-up-key', keySecret: 'made-up-secret', webhookSecret: 'made-up-webhook-secret' };

/** HMAC-SHA256 hex of the exact bytes, as Razorpay signs webhooks. */
export function signBody(raw: string | Buffer, secret = MOCK_KEYS.webhookSecret): string {
  return createHmac('sha256', secret).update(raw).digest('hex');
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}

export async function startRazorpayMock(): Promise<RazorpayMock> {
  const saved = { ...config.billing };
  const calls: MockCall[] = [];
  const everything: string[] = [];
  const subs = new Map<string, MockSub>();
  const plans: Record<string, unknown>[] = [];
  let scripted: Scripted[] = [];
  let n = 0;

  const defaults = (c: MockCall): MockReply => {
    const b = c.body ?? {};
    if (c.method === 'POST' && c.path === '/plans') {
      const plan = { id: `plan_mock${++n}`, period: b.period, interval: b.interval, item: b.item, notes: b.notes ?? {} };
      plans.push(plan);
      return { status: 200, body: plan };
    }
    if (c.method === 'GET' && c.path.startsWith('/plans')) {
      const skip = Number(new URL(c.path, 'http://x').searchParams.get('skip') ?? 0);
      const items = plans.slice(skip, skip + 100);
      return { status: 200, body: { entity: 'collection', count: items.length, items } };
    }
    if (c.method === 'POST' && c.path === '/subscriptions') {
      const sub: MockSub = { id: `sub_mock${++n}`, plan_id: b.plan_id, status: 'created', current_start: null, current_end: null, charge_at: null, start_at: b.start_at ?? null, paid_count: 0, notes: b.notes ?? {} };
      subs.set(sub.id, sub);
      return { status: 200, body: sub };
    }
    const cancel = /^\/subscriptions\/([^/]+)\/cancel$/.exec(c.path);
    if (c.method === 'POST' && cancel) {
      const sub = subs.get(cancel[1] ?? '') ?? { id: cancel[1] ?? '', status: 'active' };
      if (b.cancel_at_cycle_end !== true) sub.status = 'cancelled';
      subs.set(sub.id, sub);
      return { status: 200, body: sub };
    }
    const get = /^\/subscriptions\/([^/]+)$/.exec(c.path);
    if (c.method === 'GET' && get) {
      const sub = subs.get(get[1] ?? '');
      return sub ? { status: 200, body: sub } : { status: 400, body: { error: { code: 'BAD_REQUEST_ERROR', description: 'The id provided does not exist' } } };
    }
    if (c.method === 'POST' && c.path === '/orders') {
      return { status: 200, body: { id: `order_mock${++n}`, amount: b.amount, amount_paid: 0, currency: b.currency, status: 'created', notes: b.notes ?? {} } };
    }
    return { status: 404, body: { error: { code: 'NOT_FOUND', description: 'no such route in the mock' } } };
  };

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const text = await readBody(req);
      everything.push(`${req.method ?? ''} ${req.url ?? ''} ${text}`);
      let body: Record<string, unknown> | null = null;
      try {
        body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      } catch {
        body = null;
      }
      const call: MockCall = { method: req.method ?? '', path: req.url ?? '', body, basic: /^Basic [A-Za-z0-9+/=]+$/.test(req.headers.authorization ?? '') };
      calls.push(call);
      const s = scripted.find((x) => x.method === call.method && x.path.test(call.path));
      let out: MockReply;
      if (s) {
        s.times--;
        if (s.times <= 0) scripted = scripted.filter((x) => x !== s);
        out = await s.handler(call);
      } else {
        out = defaults(call);
      }
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.body));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  Object.assign(config.billing, {
    razorpayApiBase: `http://127.0.0.1:${port}`,
    razorpayKeyId: MOCK_KEYS.keyId,
    razorpayKeySecret: MOCK_KEYS.keySecret,
    razorpayWebhookSecret: MOCK_KEYS.webhookSecret,
  });

  return {
    calls,
    subs,
    plans,
    script(method, path, handler, times = 1) {
      scripted.push({ method, path, handler: typeof handler === 'function' ? handler : () => handler, times });
    },
    callsTo(method, path) {
      return calls.filter((c) => c.method === method && path.test(c.path));
    },
    leaks() {
      return everything.filter((line) => line.includes(MOCK_KEYS.keySecret) || line.includes(MOCK_KEYS.webhookSecret));
    },
    reset() {
      calls.length = 0;
      scripted = [];
    },
    async close() {
      Object.assign(config.billing, saved);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
