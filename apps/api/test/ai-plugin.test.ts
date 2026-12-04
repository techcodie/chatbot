/**
 * The optional AI plugin against a mock OpenAI-compatible service (node:http on a random local
 * port). No real service is called and no real key is used.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerCard } from '@sutra/shared';

// The server-wide switch stays off for this file, whatever the local .env says.
vi.hoisted(() => {
  process.env.AI_PLUGIN_ENABLED = 'false';
});

import { config } from '../src/config';
import { aiPlugin, createAiPlugin, parseKeyPool, summarizeAnswer, validateSummary, type AiKey, type AiPluginSettings, type PluginLog } from '../src/services/ai-plugin';

interface Seen {
  path: string | undefined;
  auth: string | null;
  body: { model: string; messages: { role: string; content: string }[]; max_tokens?: number };
}
type Handler = (req: IncomingMessage, res: ServerResponse, seen: Seen) => void;
interface LogLine {
  level: 'info' | 'warn';
  obj: Record<string, unknown>;
  msg: string;
}

const DAY = 86_400_000;
const QUESTION = 'How do I get ink out of white linen?';
const PASSAGES = [
  { text: 'Ink stains on white linen may be removed by applying lemon juice and salt.', title: 'The Art of Needlework', heading: 'Stains', page: 12 },
  { text: 'Then lay the cloth in the sun until the stain fades.', title: 'Household Linen', heading: null, page: null },
];

let server: Server;
let base = '';
let handler: Handler;
const seen: Seen[] = [];

function reply(content: string, finish = 'stop'): Handler {
  return (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'mock', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish }] }));
  };
}

function status(code: number, headers: Record<string, string> = {}): Handler {
  return (_req, res) => {
    res.writeHead(code, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify({ error: { message: `mock ${code}` } }));
  };
}

function key(value: string, label: string, rotateBy: number | null = null): AiKey {
  return { key: value, label, rotateBy, rotateByText: rotateBy === null ? null : new Date(rotateBy).toISOString().slice(0, 10) };
}

function plugin(over: Partial<AiPluginSettings> = {}, logs: LogLine[] = []) {
  const log: PluginLog = {
    info: (obj, msg) => logs.push({ level: 'info', obj, msg }),
    warn: (obj, msg) => logs.push({ level: 'warn', obj, msg }),
  };
  return createAiPlugin({ enabled: true, baseUrl: base, model: 'mock-model', timeoutMs: 2000, keys: [key('sk-mock-0001', 'pool-1')], ...over }, { log });
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => (raw += c));
    req.on('end', () => {
      const s: Seen = { path: req.url, auth: req.headers.authorization ?? null, body: JSON.parse(raw || '{}') as Seen['body'] };
      seen.push(s);
      handler(req, res, s);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  seen.length = 0;
  handler = reply('Apply lemon juice and salt to the ink [1], then lay the linen in the sun [2].');
});

describe('switched off', () => {
  it('never calls the service', async () => {
    const p = plugin({ enabled: false });
    expect(p.enabled).toBe(false);
    expect(p.status()).toEqual({ enabled: false, provider: null, model: null });
    expect(await p.summarize(QUESTION, PASSAGES)).toBeNull();
    expect(seen).toHaveLength(0);
  });

  it('the answer path stays unchanged when the server switch is off (the default)', async () => {
    // Even with an address and a model configured, the switch alone decides.
    config.aiPlugin.baseUrl = base;
    config.aiPlugin.model = 'mock-model';
    expect(aiPlugin().status()).toEqual({ enabled: false, provider: null, model: null });
    const card: AnswerCard = {
      id: '1',
      kind: 'answer',
      text: PASSAGES[0]!.text,
      highlight: null,
      score: 0.9,
      source: { documentId: 'd', title: 'The Art of Needlework', heading: 'Stains', page: 12, kind: 'pdf', url: null, viewerToken: null, category: null },
    };
    expect(await summarizeAnswer({}, { channel: 'widget', question: QUESTION, confidence: 'sure', faqHit: false, cards: [card] })).toBeNull();
    expect(seen).toHaveLength(0);
  });

  it('stays off when switched on without an address or a model', async () => {
    const logs: LogLine[] = [];
    const p = plugin({ baseUrl: '' }, logs);
    expect(p.enabled).toBe(false);
    expect(await p.summarize(QUESTION, PASSAGES)).toBeNull();
    expect(seen).toHaveLength(0);
    expect(logs.some((l) => l.level === 'warn' && /stays off/.test(l.msg))).toBe(true);
  });
});

describe('switched on', () => {
  it('rewrites the passages into a short answer that cites them', async () => {
    handler = reply('Apply **lemon juice and salt** to the ink [1], then lay the linen in the sun [2].');
    const p = plugin();
    expect(p.status()).toEqual({ enabled: true, provider: new URL(base).host, model: 'mock-model' });
    const s = await p.summarize(QUESTION, PASSAGES);
    expect(s).toEqual({
      text: 'Apply lemon juice and salt to the ink [1], then lay the linen in the sun [2].',
      citations: [1, 2],
      provider: new URL(base).host,
      model: 'mock-model',
    });
    expect(seen).toHaveLength(1);
    const call = seen[0]!;
    expect(call.path).toBe('/v1/chat/completions');
    expect(call.auth).toBe('Bearer sk-mock-0001');
    expect(call.body.model).toBe('mock-model');
    const user = call.body.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(user).toContain(QUESTION);
    expect(user).toContain('[1] (The Art of Needlework, Stains, page 12)');
    expect(user).toContain('[2] (Household Linen)');
    expect(call.body.messages[0]?.content).toMatch(/\[1\]/);
  });

  it('sends no key to a service that needs none (Ollama)', async () => {
    const s = await plugin({ keys: [] }).summarize(QUESTION, PASSAGES);
    expect(s?.citations).toEqual([1, 2]);
    expect(seen[0]?.auth).toBeNull();
  });

  it('falls back when the service is slower than the time limit', async () => {
    handler = (req, res, s) => {
      const t = setTimeout(() => reply('Too late [1].')(req, res, s), 1500);
      res.on('close', () => clearTimeout(t));
    };
    const logs: LogLine[] = [];
    const t0 = performance.now();
    expect(await plugin({ timeoutMs: 300 }, logs).summarize(QUESTION, PASSAGES)).toBeNull();
    expect(performance.now() - t0).toBeLessThan(1200);
    expect(logs.some((l) => l.obj.reason === 'timeout')).toBe(true);
  });

  it('on 429 rests that key and uses the next one, now and on later questions', async () => {
    handler = (req, res, s) => (s.auth === 'Bearer sk-mock-aaaa' ? status(429, { 'retry-after': '30' }) : reply('Lemon juice and salt lift the ink [1].'))(req, res, s);
    const logs: LogLine[] = [];
    const p = plugin({ keys: [key('sk-mock-aaaa', 'pool-a'), key('sk-mock-bbbb', 'pool-b')] }, logs);
    const first = await p.summarize(QUESTION, PASSAGES);
    expect(first?.text).toBe('Lemon juice and salt lift the ink [1].');
    expect(first?.citations).toEqual([1]);
    expect(seen.map((s) => s.auth)).toEqual(['Bearer sk-mock-aaaa', 'Bearer sk-mock-bbbb']);
    // The rate-limited key rests: the next questions go straight to the other key.
    expect(await p.summarize(QUESTION, PASSAGES)).not.toBeNull();
    expect(await p.summarize(QUESTION, PASSAGES)).not.toBeNull();
    expect(seen.map((s) => s.auth)).toEqual(['Bearer sk-mock-aaaa', 'Bearer sk-mock-bbbb', 'Bearer sk-mock-bbbb', 'Bearer sk-mock-bbbb']);
    const warn = logs.find((l) => l.obj.status === 429);
    expect(warn?.obj).toMatchObject({ label: 'pool-a', restSeconds: 30 });
    expect(JSON.stringify(logs)).not.toContain('sk-mock');
  });

  it('when every key is refused or rate-limited, falls back without further calls', async () => {
    handler = status(401);
    const p = plugin({ keys: [key('sk-mock-aaaa', 'pool-a'), key('sk-mock-bbbb', 'pool-b')] });
    expect(await p.summarize(QUESTION, PASSAGES)).toBeNull();
    expect(seen).toHaveLength(2);
    expect(await p.summarize(QUESTION, PASSAGES)).toBeNull();
    expect(seen).toHaveLength(2);
  });

  it('skips keys past their rotate-by date and warns by label only', async () => {
    const logs: LogLine[] = [];
    const p = plugin({ keys: [key('sk-mock-old1', 'old-key', Date.now() - 2 * DAY), key('sk-mock-new1', 'new-key', Date.now() + 3 * DAY)] }, logs);
    expect(await p.summarize(QUESTION, PASSAGES)).not.toBeNull();
    expect(await p.summarize(QUESTION, PASSAGES)).not.toBeNull();
    expect(seen.map((s) => s.auth)).toEqual(['Bearer sk-mock-new1', 'Bearer sk-mock-new1']);
    expect(logs.some((l) => l.level === 'warn' && l.obj.label === 'old-key' && /past its rotate-by date/.test(l.msg))).toBe(true);
    expect(logs.some((l) => l.level === 'warn' && l.obj.label === 'new-key' && /within 7 days/.test(l.msg))).toBe(true);
    expect(JSON.stringify(logs)).not.toContain('sk-mock');
  });

  it('with only expired keys, never calls the service', async () => {
    const p = plugin({ keys: [key('sk-mock-old1', 'old-key', Date.now() - DAY)] });
    expect(await p.summarize(QUESTION, PASSAGES)).toBeNull();
    expect(seen).toHaveLength(0);
  });

  it('falls back on citations of passages that were not sent, and on other unusable replies', async () => {
    const p = plugin();
    for (const bad of [
      'Apply lemon juice and salt [3].',
      'Apply lemon juice [1] and salt [0].',
      'Apply lemon juice and salt to the stain.',
      'NO_ANSWER',
      '',
      `${'Apply lemon juice and salt to the ink. '.repeat(25)}[1]`,
    ]) {
      handler = reply(bad);
      expect(await p.summarize(QUESTION, PASSAGES), bad).toBeNull();
    }
    handler = reply('Apply lemon juice and salt to the ink [1], then lay it in the sun [2].', 'length');
    expect(await p.summarize(QUESTION, PASSAGES)).toBeNull();
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('not json');
    };
    expect(await p.summarize(QUESTION, PASSAGES)).toBeNull();
  });

  it('pauses for a minute after three server errors in a row, so answers stay quick', async () => {
    handler = status(503);
    const p = plugin();
    for (let i = 0; i < 3; i++) expect(await p.summarize(QUESTION, PASSAGES)).toBeNull();
    expect(seen).toHaveLength(3);
    handler = reply('Apply lemon juice and salt to the ink [1].');
    expect(await p.summarize(QUESTION, PASSAGES)).toBeNull();
    expect(seen).toHaveLength(3);
  });
});

describe('reply checks and key pool', () => {
  it('keeps plain text and normalises citations', () => {
    expect(validateSummary('<think>the user wants…</think>\n**Answer:** Use lemon juice [1, 2].', 2)).toEqual({ text: 'Use lemon juice [1][2].', citations: [1, 2] });
    expect(validateSummary('- Use <b>lemon</b> juice and salt [Passage 2]', 2)).toEqual({ text: 'Use lemon juice and salt [2]', citations: [2] });
    expect(validateSummary('Use lemon juice and salt [1] as in [^2].', 2)).toBeNull();
  });

  it('reads the key pool without ever echoing a key', () => {
    const pool = parseKeyPool(JSON.stringify([{ key: 'sk-mock-a', rotateBy: '2027-01-31', label: 'groq-1' }, 'sk-mock-b', { key: 'sk-mock-c', rotateBy: '31/01/2027', label: 'bad-date' }, { label: 'empty' }]));
    expect(pool.keys.map((k) => [k.label, k.rotateByText])).toEqual([
      ['groq-1', '2027-01-31'],
      ['key-2', null],
    ]);
    expect(pool.keys[0]?.rotateBy).toBe(Date.parse('2027-01-31T23:59:59.999Z'));
    expect(pool.problems).toHaveLength(2);
    expect(parseKeyPool('sk-mock-a, sk-mock-b').keys.map((k) => k.label)).toEqual(['key-1', 'key-2']);
    const broken = parseKeyPool('[{"key": "sk-mock-secret"');
    expect(broken.keys).toHaveLength(0);
    expect(JSON.stringify(broken.problems)).not.toContain('sk-mock');
  });
});
