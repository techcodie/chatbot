/**
 * The optional AI plugin. It is off by default.
 *
 * It is a server-wide switch that only the people who run the server control: AI_PLUGIN_ENABLED in
 * the server's environment. Owners cannot turn it on from the dashboard. When it is off, nothing is
 * sent anywhere and every answer is exactly what the engine found.
 *
 * When it is on, one OpenAI-compatible endpoint (Ollama, Groq, OpenRouter, Gemini…) rewrites the
 * passages an answer shows into a short answer that cites them as [1], [2]. The reply is checked:
 * plain text, short, and citing only passages that were really sent. On any failure the normal
 * answer is returned unchanged.
 *
 * Keys come from a pool and are used in turn. Each key may carry a "rotate by" date: a key past that
 * date is skipped, and a key refused with 401, 403 or 429 rests for a while. Keys never appear in
 * logs; only their labels do.
 */
import { readFileSync } from 'node:fs';
import type { AnswerCard, Confidence } from '@sutra/shared';
import { config } from '../config';
import { createLogger } from '../log';

export interface AiKey {
  key: string;
  /** A name for logs, e.g. "groq-1". Never the key itself. */
  label: string;
  /** End of the rotate-by day in ms since the epoch, or null when no date was given. */
  rotateBy: number | null;
  /** The date as written in the configuration, for logs. */
  rotateByText: string | null;
}

export interface AiPluginSettings {
  enabled: boolean;
  /** OpenAI-compatible base URL, e.g. https://api.groq.com/openai/v1 or http://127.0.0.1:11434/v1 */
  baseUrl: string;
  model: string;
  timeoutMs: number;
  /** Empty for services that need no key (Ollama). */
  keys: AiKey[];
}

export interface AnswerSummary {
  /** A short answer in plain text that cites the answer's cards as [1], [2]… */
  text: string;
  /** The card numbers it cites (1 is the first card), each once, in ascending order. */
  citations: number[];
  /** Host of the AI service that wrote it, e.g. api.groq.com. */
  provider: string;
  model: string;
}

export interface SummaryPassage {
  text: string;
  title?: string;
  heading?: string | null;
  page?: number | null;
}

export interface AiPluginStatus {
  enabled: boolean;
  /** Host that receives visitor questions and passages, or null when the plugin is off. */
  provider: string | null;
  model: string | null;
}

type LogFn = (obj: Record<string, unknown>, msg: string) => void;
export interface PluginLog {
  info: LogFn;
  warn: LogFn;
}

export interface AiPlugin {
  readonly enabled: boolean;
  status(): AiPluginStatus;
  /** Never throws: any failure resolves to null, and the caller shows the normal answer. */
  summarize(question: string, passages: SummaryPassage[]): Promise<AnswerSummary | null>;
}

const DAY = 86_400_000;
/** Warn this long before a key's rotate-by date. */
const WARN_BEFORE_MS = 7 * DAY;
/** Rotate-by dates are checked at start and then at most this often. */
const ROTATION_CHECK_MS = 12 * 3600_000;
/** A rate-limited key (429) rests this long unless the service says otherwise (Retry-After). */
const REST_RATE_LIMITED_MS = 60_000;
const REST_MIN_MS = 5_000;
const REST_MAX_MS = 10 * 60_000;
/** A refused key (401/403) rests longer: it will not fix itself. */
const REST_REFUSED_MS = 30 * 60_000;
/** After this many timeouts or server errors in a row, summaries pause so answers stay quick. */
const PAUSE_AFTER_FAILURES = 3;
const PAUSE_MS = 60_000;
const MAX_TOKENS = 220;
const PASSAGE_MAX_CHARS = 1200;
const REPLY_MAX_BYTES = 256 * 1024;
export const SUMMARY_MIN_CHARS = 12;
export const SUMMARY_MAX_CHARS = 700;

// ---------------------------------------------------------------------------------------------
// Configuration

/** "2027-01-31" means the key may be used through that whole day (UTC). A full ISO timestamp is used as written. */
export function parseRotateBy(value: string): number | null {
  const s = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const t = Date.parse(`${s}T23:59:59.999Z`);
    return Number.isFinite(t) ? t : null;
  }
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s)) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/**
 * Reads the key pool: a JSON list such as [{"key":"…","rotateBy":"2027-01-31","label":"groq-1"}]
 * (plain strings are allowed too), or keys separated by commas. Problems name labels, never keys.
 */
export function parseKeyPool(raw: string): { keys: AiKey[]; problems: string[] } {
  const keys: AiKey[] = [];
  const problems: string[] = [];
  const text = raw.trim();
  if (!text) return { keys, problems };
  let entries: unknown[];
  if (text.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Never echo the text: it holds keys.
      return { keys, problems: ['the key list is not valid JSON, so no key is used'] };
    }
    if (!Array.isArray(parsed)) return { keys, problems: ['the key list is not a JSON list, so no key is used'] };
    entries = parsed;
  } else {
    entries = text.split(/[\s,]+/).filter(Boolean);
  }
  entries.forEach((entry, i) => {
    const fallback = `key-${i + 1}`;
    if (typeof entry === 'string') {
      if (entry.trim()) keys.push({ key: entry.trim(), label: fallback, rotateBy: null, rotateByText: null });
      return;
    }
    if (!entry || typeof entry !== 'object') {
      problems.push(`${fallback} is not a key`);
      return;
    }
    const o = entry as Record<string, unknown>;
    const key = typeof o.key === 'string' ? o.key.trim() : '';
    const named = typeof o.label === 'string' ? o.label.trim().slice(0, 40) : '';
    const label = named && named !== key ? named : fallback;
    if (!key) {
      problems.push(`${label} has no key`);
      return;
    }
    let rotateBy: number | null = null;
    let rotateByText: string | null = null;
    if (o.rotateBy !== undefined && o.rotateBy !== null && o.rotateBy !== '') {
      rotateByText = typeof o.rotateBy === 'string' ? o.rotateBy.trim().slice(0, 40) : String(o.rotateBy).slice(0, 40);
      rotateBy = typeof o.rotateBy === 'string' ? parseRotateBy(o.rotateBy) : null;
      if (rotateBy === null) {
        problems.push(`${label} has a rotateBy date that is not YYYY-MM-DD, so it is not used`);
        return;
      }
    }
    keys.push({ key, label, rotateBy, rotateByText });
  });
  return { keys, problems };
}

/** The plugin's settings from the server's environment (AI_PLUGIN_* in apps/api/src/config.ts). */
export function settingsFromConfig(c: typeof config.aiPlugin = config.aiPlugin): { settings: AiPluginSettings; problems: string[] } {
  const problems: string[] = [];
  let raw = c.keys;
  if (c.keysFile) {
    try {
      raw = readFileSync(c.keysFile, 'utf8');
    } catch {
      problems.push('the key file (AI_PLUGIN_KEYS_FILE) could not be read, so no key is used');
      raw = '';
    }
  }
  const pool = parseKeyPool(raw);
  return {
    settings: { enabled: c.enabled, baseUrl: c.baseUrl, model: c.model, timeoutMs: c.timeoutMs, keys: pool.keys },
    problems: [...problems, ...pool.problems],
  };
}

// ---------------------------------------------------------------------------------------------
// Prompt and reply checks

const SYSTEM_PROMPT = [
  "You help a business answer questions on its website, using only passages from the business's own documents.",
  "Write a short answer to the visitor's question from the numbered passages: at most three sentences and under 80 words.",
  'After each sentence, cite the passages it uses by number in square brackets, like [1] or [2].',
  'Use plain text only: no markdown, headings, lists, links or HTML.',
  'Do not add facts, advice or opinions that are not in the passages.',
  'If the passages do not answer the question, reply with exactly NO_ANSWER.',
].join(' ');

export function buildMessages(question: string, passages: SummaryPassage[]): { role: 'system' | 'user'; content: string }[] {
  const blocks = passages.map((p, i) => {
    const where = [p.title, p.heading, p.page ? `page ${p.page}` : null].filter((x): x is string => !!x).join(', ');
    return `[${i + 1}]${where ? ` (${where})` : ''}\n${p.text.slice(0, PASSAGE_MAX_CHARS)}`;
  });
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `Visitor's question: ${question.slice(0, 500)}\n\nPassages:\n\n${blocks.join('\n\n')}` },
  ];
}

/** Plain text from a model reply: no reasoning blocks, HTML, markdown or control characters. */
export function stripMarkup(s: string): string {
  return (
    s
      .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
      .replace(/```[a-z]*/gi, ' ')
      .replace(/<\/?[a-z][^>]*>/gi, ' ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\((?:https?:|mailto:|\/|#)[^)]*\)/gi, '$1')
      .replace(/^[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]?|[-*+•][ \t]+|\d{1,2}[.)][ \t]+)/gm, '')
      .replace(/\*\*|__|~~|[*`]/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

const CITATION = /\[(\d{1,3}(?:\s*[,;]\s*\d{1,3})*)\]/g;
const WORDED_CITATION = /\[(?:passage|source|ref(?:erence)?|doc(?:ument)?)\s*#?\s*(\d{1,3})\]/gi;

/**
 * Checks a model reply: plain text after clean-up, not empty, not "NO_ANSWER", between
 * SUMMARY_MIN_CHARS and SUMMARY_MAX_CHARS, and citing at least one passage and only passages 1..count.
 * Returns null when the reply cannot be used.
 */
export function validateSummary(reply: string, passageCount: number): { text: string; citations: number[] } | null {
  let text = stripMarkup(reply).replace(/^(?:answer|summary|short answer)\s*:\s*/i, '');
  if (!text || /\bNO_ANSWER\b/.test(text)) return null;
  text = text.replace(WORDED_CITATION, '[$1]');
  const cited = new Set<number>();
  let outOfRange = false;
  text = text.replace(CITATION, (_m, list: string) => {
    const nums = list.split(/[,;]/).map((x) => Number(x.trim()));
    for (const n of nums) {
      if (Number.isInteger(n) && n >= 1 && n <= passageCount) cited.add(n);
      else outOfRange = true;
    }
    return nums.map((n) => `[${n}]`).join('');
  });
  if (outOfRange || !cited.size) return null;
  const words = text.replace(/\[\d+\]/g, ' ');
  // Other bracketed references ([^1], [2a]) point at nothing the visitor can see.
  if (/\[\^?\s*\d/.test(words)) return null;
  if ((words.match(/\p{L}+/gu)?.length ?? 0) < 3) return null;
  text = text.replace(/\s+(\[\d+\])/g, ' $1').replace(/\s+([.,;:!?])/g, '$1');
  if (text.length < SUMMARY_MIN_CHARS || text.length > SUMMARY_MAX_CHARS) return null;
  return { text, citations: [...cited].sort((a, b) => a - b) };
}

function replyContent(json: unknown): { content: string; finish: string | null } | null {
  if (!json || typeof json !== 'object') return null;
  const choices = (json as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || !choices.length) return null;
  const first = choices[0] as { message?: { content?: unknown }; finish_reason?: unknown } | null;
  const content = first?.message?.content;
  let text: string | null = null;
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    text = content.map((p) => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : '')).join('');
  }
  if (text === null) return null;
  return { content: text, finish: typeof first?.finish_reason === 'string' ? first.finish_reason : null };
}

function retryAfterMs(value: string | null, now: number): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  return Number.isFinite(at) ? at - now : null;
}

// ---------------------------------------------------------------------------------------------
// The client

interface KeyState extends AiKey {
  restUntil: number;
}

export function createAiPlugin(settings: AiPluginSettings, deps: { log?: PluginLog; now?: () => number } = {}): AiPlugin {
  const log: PluginLog = deps.log ?? { info: () => undefined, warn: () => undefined };
  const now = deps.now ?? Date.now;

  let endpoint: URL | null = null;
  if (settings.enabled) {
    try {
      const u = new URL(`${settings.baseUrl.trim().replace(/\/+$/, '')}/chat/completions`);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password) endpoint = u;
    } catch {
      endpoint = null;
    }
    if (!endpoint || !settings.model.trim()) {
      log.warn({}, 'AI plugin is switched on but AI_PLUGIN_BASE_URL or AI_PLUGIN_MODEL is missing or not a web address, so it stays off');
    }
  }
  const model = settings.model.trim();
  const on = settings.enabled && !!endpoint && !!model;
  const provider = on && endpoint ? endpoint.host : null;
  const timeoutMs = Math.max(200, settings.timeoutMs);

  const pool: KeyState[] = settings.keys.map((k) => ({ ...k, restUntil: 0 }));
  let turn = 0;
  let failuresInRow = 0;
  let pausedUntil = 0;
  let rotationCheckedAt = Number.NEGATIVE_INFINITY;
  const lastWarned = new Map<string, number>();

  const warnEvery = (what: string, everyMs: number, obj: Record<string, unknown>, msg: string) => {
    const t = now();
    if (t - (lastWarned.get(what) ?? Number.NEGATIVE_INFINITY) < everyMs) return;
    lastWarned.set(what, t);
    log.warn(obj, msg);
  };

  /** Warns (label only) about keys past or within 7 days of their rotate-by date. */
  const checkRotation = (t: number) => {
    if (t - rotationCheckedAt < ROTATION_CHECK_MS) return;
    rotationCheckedAt = t;
    for (const k of pool) {
      if (k.rotateBy === null) continue;
      if (t > k.rotateBy) log.warn({ label: k.label, rotateBy: k.rotateByText }, 'AI plugin key is past its rotate-by date and is no longer used: replace it');
      else if (k.rotateBy - t <= WARN_BEFORE_MS) {
        log.warn({ label: k.label, rotateBy: k.rotateByText, daysLeft: Math.max(0, Math.floor((k.rotateBy - t) / DAY)) }, 'AI plugin key reaches its rotate-by date within 7 days: rotate it');
      }
    }
  };

  /** Keys that may be used now, starting with the next one in turn. */
  const usableKeys = (t: number): KeyState[] => {
    const out: KeyState[] = [];
    for (let i = 0; i < pool.length; i++) {
      const k = pool[(turn + i) % pool.length];
      if (!k || (k.rotateBy !== null && t > k.rotateBy) || k.restUntil > t) continue;
      out.push(k);
    }
    if (pool.length) turn = (turn + 1) % pool.length;
    return out;
  };

  const rest = (k: KeyState, status: number, retryAfter: string | null) => {
    const t = now();
    const ms =
      status === 429 ? Math.min(REST_MAX_MS, Math.max(REST_MIN_MS, retryAfterMs(retryAfter, t) ?? REST_RATE_LIMITED_MS)) : REST_REFUSED_MS;
    k.restUntil = t + ms;
    log.warn(
      { label: k.label, status, restSeconds: Math.round(ms / 1000) },
      status === 429 ? 'AI plugin key is rate-limited: resting it and using the next key' : 'AI plugin key was refused: resting it; check or replace it',
    );
  };

  /** Timeouts, network errors and server errors count towards a short pause; the service itself is in trouble. */
  const serviceFailed = (reason: string) => {
    failuresInRow++;
    if (failuresInRow >= PAUSE_AFTER_FAILURES) {
      failuresInRow = 0;
      pausedUntil = now() + PAUSE_MS;
      log.warn({ reason, pauseSeconds: PAUSE_MS / 1000 }, 'AI service keeps failing: AI summaries pause for a minute, answers are unchanged');
    } else {
      log.warn({ reason }, 'AI summary failed: the normal answer was shown');
    }
  };

  if (on) {
    log.info({ provider, model, keys: pool.length, timeoutMs }, 'AI plugin is on: visitor questions and matching passages are sent to this provider');
    checkRotation(now());
  }

  async function attempt(question: string, passages: SummaryPassage[]): Promise<AnswerSummary | null> {
    if (!on || !endpoint || !passages.length) return null;
    const t = now();
    checkRotation(t);
    if (pausedUntil > t) return null;
    const candidates: (KeyState | null)[] = pool.length ? usableKeys(t) : [null];
    if (!candidates.length) {
      warnEvery('no-key', 10 * 60_000, { keys: pool.length }, 'AI plugin has no usable key (all are past their rotate-by date or resting): normal answers are shown');
      return null;
    }
    const body = JSON.stringify({ model, messages: buildMessages(question, passages), temperature: 0.1, max_tokens: MAX_TOKENS, stream: false });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      for (const key of candidates) {
        let res: Response;
        try {
          res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json', ...(key ? { authorization: `Bearer ${key.key}` } : {}) },
            body,
            signal: ctrl.signal,
          });
        } catch {
          serviceFailed(ctrl.signal.aborted ? 'timeout' : 'network');
          return null;
        }
        if (key && (res.status === 401 || res.status === 403 || res.status === 429)) {
          await res.body?.cancel().catch(() => undefined);
          rest(key, res.status, res.headers.get('retry-after'));
          continue;
        }
        if (!res.ok) {
          await res.body?.cancel().catch(() => undefined);
          serviceFailed(`http ${res.status}`);
          return null;
        }
        if (Number(res.headers.get('content-length') ?? 0) > REPLY_MAX_BYTES) {
          await res.body?.cancel().catch(() => undefined);
          log.warn({ reason: 'reply too large' }, 'AI summary not used: the normal answer was shown');
          return null;
        }
        let json: unknown;
        try {
          json = await res.json();
        } catch {
          if (ctrl.signal.aborted) serviceFailed('timeout');
          else log.warn({ reason: 'reply is not JSON' }, 'AI summary not used: the normal answer was shown');
          return null;
        }
        failuresInRow = 0;
        const reply = replyContent(json);
        const checked = reply && reply.finish !== 'length' && reply.content.length <= 20_000 ? validateSummary(reply.content, passages.length) : null;
        if (!checked) {
          log.info({ reason: reply?.finish === 'length' ? 'reply cut off' : 'reply failed the checks' }, 'AI summary not used: the normal answer was shown');
          return null;
        }
        return { ...checked, provider: endpoint.host, model };
      }
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    enabled: on,
    status: () => ({ enabled: on, provider, model: on ? model : null }),
    async summarize(question, passages) {
      try {
        return await attempt(question, passages);
      } catch {
        log.warn({ reason: 'unexpected error' }, 'AI summary failed: the normal answer was shown');
        return null;
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The server's plugin and the answer path's hook

let shared: AiPlugin | null = null;

/** The server's plugin, configured from the environment. Off unless the operator switched it on. */
export function aiPlugin(): AiPlugin {
  if (!shared) {
    const { settings, problems } = settingsFromConfig();
    const logger = createLogger('sutra-ai-plugin');
    const log: PluginLog = { info: (o, m) => logger.info(o, m), warn: (o, m) => logger.warn(o, m) };
    if (settings.enabled) for (const problem of problems) log.warn({ problem }, 'AI plugin key pool');
    shared = createAiPlugin(settings, { log });
  }
  return shared;
}

/** Answers that reach visitors. The dashboard's own playground and teaching tools are left alone. */
const VISITOR_CHANNELS = new Set(['widget', 'share', 'api']);

/** Summaries kept with the engine result they were made from. */
const made = new WeakMap<object, Promise<AnswerSummary | null>>();

export interface SummaryInput {
  channel: string;
  question: string;
  confidence: Confidence;
  faqHit: boolean;
  cards: AnswerCard[];
}

/**
 * The hook in the answer path (services/ask.ts). Only visitor answers that are sure or partly sure
 * and show passages are summarised; an FAQ answer is already the owner's own words.
 *
 * `answer` is the engine's result object. A cached answer is the same object, so its summary is
 * reused, and the summary is dropped together with it when the bot's documents change. The cache is
 * per bot, so a summary never crosses bots. Failed attempts are not kept.
 */
export function summarizeAnswer(answer: object, input: SummaryInput): Promise<AnswerSummary | null> {
  const plugin = aiPlugin();
  if (!plugin.enabled) return Promise.resolve(null);
  if (!VISITOR_CHANNELS.has(input.channel) || input.faqHit || input.confidence === 'none' || !input.cards.length) return Promise.resolve(null);
  const known = made.get(answer);
  if (known) return known;
  const passages = input.cards.map((c) => ({ text: c.text, title: c.source.title, heading: c.source.heading, page: c.source.page }));
  const pending = plugin.summarize(input.question, passages);
  made.set(answer, pending);
  void pending.then((s) => {
    if (!s && made.get(answer) === pending) made.delete(answer);
  });
  return pending;
}
