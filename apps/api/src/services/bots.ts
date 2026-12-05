import type { AnySql, Sql } from '@sutra/db';
import { contentWords, headingQuestion } from '@sutra/engine';
import {
  CORNER_STYLES,
  DEFAULT_PRESET,
  FONT_CHOICES,
  HEADER_STYLES,
  isPalette,
  isThemePresetId,
  LAUNCHER_STYLES,
  PATTERNS,
  PRODUCT_NAME,
  swatchById,
  THEME_PRESETS,
  type Appearance,
  type Availability,
  type QuickButton,
  type VoiceEngineSetting,
  type VoiceLang,
  type WidgetConfig,
} from '@sutra/shared';
import { newPublishableKey } from '../lib/security';

export interface BotSettings {
  appearance: Appearance;
  voice: { lang: VoiceLang; handsFree: boolean; enabled: boolean; engine: VoiceEngineSetting };
  contact: { enabled: boolean; prompt: string; notifyEmail: string };
  quickButtons: QuickButton[];
  suggestions: string[];
  synonyms: string;
}

export function defaultSettings(name: string): BotSettings {
  const p = THEME_PRESETS[DEFAULT_PRESET];
  return {
    appearance: {
      preset: p.id,
      accent: p.accent,
      mode: p.mode,
      botName: name,
      welcome: `Namaste! Ask me anything about ${name}.`,
      logoUrl: null,
      position: 'right',
      // The style options start at the original look, so nothing changes until the owner opts in.
      palette: null,
      follow: false,
      font: 'brand',
      launcher: 'round',
      launcherLabel: 'Ask us',
      nudge: '',
      corners: 'soft',
      pattern: 'weave',
      header: 'plain',
    },
    voice: { lang: 'en-IN', handsFree: true, enabled: true, engine: 'auto' },
    contact: { enabled: true, prompt: 'Leave your details and we will get back to you.', notifyEmail: '' },
    quickButtons: [],
    suggestions: [],
    synonyms: '',
  };
}

type StyleFields = Pick<Appearance, 'palette' | 'follow' | 'font' | 'launcher' | 'launcherLabel' | 'nudge' | 'corners' | 'pattern' | 'header'>;

function oneOf<T extends string>(choices: readonly T[], v: unknown, fallback: T): T {
  return choices.find((c) => c === v) ?? fallback;
}

/**
 * The style options, each checked on its own: a missing, malformed or retired value falls back. Reading
 * a stored row falls back to the defaults; applying an owner's edit falls back to the current value.
 */
export function styleFields(src: Partial<Record<keyof StyleFields, unknown>>, fallback: StyleFields): StyleFields {
  const p = src.palette;
  return {
    // Only the six known keys are kept, so nothing else rides along into the stored settings.
    palette: p === null ? null : isPalette(p) ? { mode: p.mode, bg: p.bg, surface: p.surface, text: p.text, muted: p.muted, line: p.line } : fallback.palette,
    follow: typeof src.follow === 'boolean' ? src.follow : fallback.follow,
    font: oneOf(FONT_CHOICES, src.font, fallback.font),
    launcher: oneOf(LAUNCHER_STYLES, src.launcher, fallback.launcher),
    // A pill needs words: an empty label keeps the one before.
    launcherLabel: (typeof src.launcherLabel === 'string' && src.launcherLabel.trim().slice(0, 24)) || fallback.launcherLabel,
    nudge: typeof src.nudge === 'string' ? src.nudge.trim().slice(0, 90) : fallback.nudge,
    corners: oneOf(CORNER_STYLES, src.corners, fallback.corners),
    pattern: oneOf(PATTERNS, src.pattern, fallback.pattern),
    header: oneOf(HEADER_STYLES, src.header, fallback.header),
  };
}

/** Merges stored settings over defaults, so older rows always have every field. */
export function readSettings(name: string, raw: unknown): BotSettings {
  const d = defaultSettings(name);
  const s = (raw ?? {}) as Partial<BotSettings>;
  const stored = s.appearance ?? {};
  const appearance: Appearance = { ...d.appearance, ...stored, ...styleFields(stored, d.appearance) };
  if (!isThemePresetId(appearance.preset)) appearance.preset = DEFAULT_PRESET;
  return {
    appearance,
    voice: { ...d.voice, ...(s.voice ?? {}) },
    contact: { ...d.contact, ...(s.contact ?? {}) },
    quickButtons: Array.isArray(s.quickButtons) ? s.quickButtons.slice(0, 6) : [],
    suggestions: Array.isArray(s.suggestions) ? s.suggestions.slice(0, 8) : [],
    synonyms: typeof s.synonyms === 'string' ? s.synonyms : '',
  };
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'bot'
  );
}

/** Takes AnySql so POST /api/bots can insert inside the transaction that holds the assistants lock. */
export async function createBot(sql: AnySql, workspaceId: string, name: string, allowedDomains: string[] = []): Promise<{ id: string; slug: string; publishableKey: string }> {
  const base = slugify(name);
  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = attempt === 0 ? base : `${base}-${Math.random().toString(36).slice(2, 6)}`;
    const pk = newPublishableKey();
    const rows = await sql<{ id: string }[]>`
      INSERT INTO bots (workspace_id, name, slug, publishable_key, allowed_domains, settings)
      VALUES (${workspaceId}, ${name}, ${slug}, ${pk}, ${allowedDomains}, ${sql.json(defaultSettings(name) as never)})
      ON CONFLICT (slug) DO NOTHING RETURNING id`;
    if (rows[0]) return { id: rows[0].id, slug, publishableKey: pk };
  }
  throw new Error('could not allocate a slug');
}

/** Suggested questions: the owner's own, else recent FAQs, else questions built from headings. */
export async function autoSuggestions(sql: Sql, botId: string, own: string[], limit = 4): Promise<string[]> {
  const out = [...own.filter(Boolean)].slice(0, limit);
  if (out.length >= limit) return out;
  const faqs = await sql<{ question: string }[]>`
    SELECT question FROM faqs WHERE bot_id = ${botId} AND deleted_at IS NULL AND origin <> 'learned' ORDER BY created_at LIMIT 12`;
  for (const f of faqs) if (out.length < limit && !out.includes(f.question)) out.push(f.question);
  if (out.length >= limit) return out;
  const heads = await sql<{ heading: string }[]>`
    SELECT DISTINCT ON (c.file_id) c.heading FROM chunks c
    WHERE c.file_id IN (SELECT file_id FROM documents WHERE bot_id = ${botId} AND deleted_at IS NULL)
      AND c.heading IS NOT NULL AND c.ord BETWEEN 3 AND 400 AND length(c.heading) < 90
    ORDER BY c.file_id, md5(c.heading || ${botId}::text)
    LIMIT 24`;
  for (const h of heads) {
    const q = headingQuestion(h.heading);
    if (q && out.length < limit && !out.includes(q)) out.push(q);
  }
  return out;
}

/** Everything the widget needs to draw itself; contains nothing secret. */
/** `availability` only when the server runs plans: while taking messages, the chips are FAQ questions (the only
 *  questions answered then). */
export async function widgetConfig(sql: Sql, bot: { id: string; name: string; settings: unknown }, sttFallback: boolean, availability?: Availability): Promise<WidgetConfig> {
  const s = readSettings(bot.name, bot.settings);
  const cats = await sql<{ id: string; name: string; swatch: string }[]>`
    SELECT c.id, c.name, c.swatch FROM categories c
    WHERE c.bot_id = ${bot.id} AND c.deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM documents d WHERE d.category_id = c.id AND d.deleted_at IS NULL)
    ORDER BY c.position, c.created_at`;
  const faqs = await sql<{ question: string }[]>`
    SELECT question FROM faqs WHERE bot_id = ${bot.id} AND deleted_at IS NULL AND origin <> 'learned' ORDER BY created_at LIMIT 40`;
  return {
    botId: bot.id,
    name: s.appearance.botName || bot.name || PRODUCT_NAME,
    appearance: s.appearance,
    voice: s.voice,
    categories: cats.map((c) => ({ id: c.id, name: c.name, swatch: swatchById(c.swatch).id })),
    suggestions: availability === 'limited' ? faqs.slice(0, 4).map((f) => f.question) : await autoSuggestions(sql, bot.id, s.suggestions),
    quickButtons: s.quickButtons,
    contact: { enabled: s.contact.enabled, prompt: s.contact.prompt },
    faqHints: faqs.map((f) => ({ q: f.question, k: [...new Set(contentWords(f.question))].slice(0, 8) })),
    sttFallback,
    ...(availability !== undefined ? { availability } : {}),
  };
}
