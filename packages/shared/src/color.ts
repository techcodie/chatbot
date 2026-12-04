/**
 * Colour maths shared by the widget, the dashboard preview and the server: reading CSS colours, WCAG
 * contrast, OKLCH, the widget's theme tokens, and choosing a brand colour from the colours a website
 * uses. All of it is small and pure, because the widget ships it to every visitor.
 */
import { DEFAULT_PRESET, isThemePresetId, THEME_PRESETS } from './themes';
import type { Appearance, Palette } from './types';

/** Red, green and blue from 0 to 255. Channels may hold fractions until toHex rounds them. */
export type RGB = [number, number, number];

/** Lightness from 0 to 1, chroma from 0 (grey) to about 0.37, hue in degrees. */
export interface OKLCH {
  l: number;
  c: number;
  h: number;
}

const WHITE: RGB = [255, 255, 255];
const BLACK: RGB = [0, 0, 0];
/** The widget's warm near-black, used for text on light accents. */
const INK: RGB = [26, 18, 8];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// ------------------------------------------------------------------ reading CSS colours

/** The colour names websites actually use; a rarer name is simply not read. */
const NAMED: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  grey: '#808080',
  gray: '#808080',
  silver: '#c0c0c0',
  red: '#ff0000',
  crimson: '#dc143c',
  maroon: '#800000',
  tomato: '#ff6347',
  coral: '#ff7f50',
  orange: '#ffa500',
  gold: '#ffd700',
  yellow: '#ffff00',
  olive: '#808000',
  lime: '#00ff00',
  green: '#008000',
  darkgreen: '#006400',
  forestgreen: '#228b22',
  seagreen: '#2e8b57',
  teal: '#008080',
  aqua: '#00ffff',
  cyan: '#00ffff',
  blue: '#0000ff',
  navy: '#000080',
  royalblue: '#4169e1',
  indigo: '#4b0082',
  purple: '#800080',
  rebeccapurple: '#663399',
  fuchsia: '#ff00ff',
  magenta: '#ff00ff',
  pink: '#ffc0cb',
  hotpink: '#ff69b4',
  brown: '#a52a2a',
};

/** A number with an optional unit, as CSS writes it: "12", "-.5", "40%", "120deg", "0.25turn". */
const NUMBER = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%|deg|grad|rad|turn)?$/;

/** UI kits such as shadcn/ui keep a bare "222 47% 11%" in --primary and wrap it in hsl() where it is used. */
const HSL_TRIPLET = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:deg)?\s+(?:\d+\.?\d*|\.\d+)%\s+(?:\d+\.?\d*|\.\d+)%$/;

function measure(s: string): { n: number; unit: string } | null {
  // CSS Color 4 allows "none" for a missing component; it counts as zero.
  const m = NUMBER.exec(s === 'none' ? '0' : s);
  return m ? { n: Number(m[1]), unit: m[2] ?? '' } : null;
}

/** A plain number or a percentage: "50%" is half of `full`; a bare number is multiplied by `bare`. */
function amount(s: string, full: number, bare: number): number | null {
  const m = measure(s);
  if (!m || (m.unit !== '' && m.unit !== '%')) return null;
  return m.unit === '%' ? (m.n / 100) * full : m.n * bare;
}

/** Degrees from "120", "120deg", "0.5turn", "3rad" or "200grad". */
function hue(s: string): number | null {
  const m = measure(s);
  if (!m || m.unit === '%') return null;
  const deg = m.unit === 'turn' ? m.n * 360 : m.unit === 'rad' ? (m.n * 180) / Math.PI : m.unit === 'grad' ? m.n * 0.9 : m.n;
  return ((deg % 360) + 360) % 360;
}

/** "a, b, c[, alpha]" (the older comma syntax) or "a b c[ / alpha]" (the newer space syntax). */
function splitArgs(body: string): { parts: [string, string, string]; alpha: string | null } | null {
  if (body.includes(',')) {
    const parts = body.split(',').map((p) => p.trim());
    if (parts.length !== 3 && parts.length !== 4) return null;
    return { parts: [parts[0]!, parts[1]!, parts[2]!], alpha: parts[3] ?? null };
  }
  const halves = body.split('/');
  const parts = halves[0]!.trim().split(/\s+/);
  const alpha = halves[1]?.trim() ?? null;
  if (halves.length > 2 || parts.length !== 3 || alpha === '') return null;
  return { parts: [parts[0]!, parts[1]!, parts[2]!], alpha };
}

function hslToRgb(h: number, s: number, l: number): RGB {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [f(0), f(8), f(4)];
}

/** rgb(), rgba(), hsl(), hsla() and oklch(), with commas or spaces and an optional alpha. */
function fromFunction(name: string, body: string): RGB | null {
  const args = splitArgs(body);
  if (!args) return null;
  const opacity = args.alpha === null ? 1 : amount(args.alpha, 1, 1);
  // A mostly transparent colour shows the page behind it rather than a colour of its own.
  if (opacity === null || opacity < 0.5) return null;
  const [x, y, z] = args.parts;
  if (name.startsWith('rgb')) {
    const r = amount(x, 255, 1);
    const g = amount(y, 255, 1);
    const b = amount(z, 255, 1);
    return r === null || g === null || b === null ? null : [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255)];
  }
  if (name.startsWith('hsl')) {
    const h = hue(x);
    const s = amount(y, 1, 0.01);
    const l = amount(z, 1, 0.01);
    return h === null || s === null || l === null ? null : hslToRgb(h, clamp(s, 0, 1), clamp(l, 0, 1));
  }
  const l = amount(x, 1, 1);
  const c = amount(y, 0.4, 1);
  const h = hue(z);
  return l === null || c === null || h === null ? null : oklchToRgb({ l: clamp(l, 0, 1), c: Math.max(0, c), h });
}

/** #rgb, #rgba, #rrggbb and #rrggbbaa. */
function fromHex(s: string): RGB | null {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (!m) return null;
  const digits = m[1]!.length <= 4 ? m[1]!.split('').map((d) => d + d).join('') : m[1]!;
  const byte = (i: number) => parseInt(digits.slice(i * 2, i * 2 + 2), 16);
  if (digits.length === 8 && byte(3) / 255 < 0.5) return null;
  return [byte(0), byte(1), byte(2)];
}

/**
 * Reads a CSS colour: #rgb, #rrggbb, #rrggbbaa, rgb()/rgba(), hsl()/hsla() and oklch() in either
 * syntax, common colour names, and the bare "H S% L%" that UI kits keep in custom properties.
 * Null for anything else (transparent, inherit, var(), gradients) and for colours that are more than
 * half transparent.
 */
export function parseColor(input: string): RGB | null {
  if (typeof input !== 'string') return null;
  const s = input.trim().toLowerCase();
  if (s.startsWith('#')) return fromHex(s);
  if (Object.prototype.hasOwnProperty.call(NAMED, s)) return fromHex(NAMED[s]!);
  const fn = /^(rgba?|hsla?|oklch)\(([^()]*)\)$/.exec(s);
  if (fn) return fromFunction(fn[1]!, fn[2]!.trim());
  return HSL_TRIPLET.test(s) ? fromFunction('hsl', s) : null;
}

// ------------------------------------------------------------------ contrast (WCAG 2)

export function toHex([r, g, b]: RGB): string {
  return `#${[r, g, b].map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('')}`;
}

/** WCAG relative luminance, from 0 (black) to 1 (white). */
export function luminance([r, g, b]: RGB): number {
  const f = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** WCAG contrast ratio, from 1 to 21. */
export function contrast(a: RGB, b: RGB): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

export function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

const round = (c: RGB): RGB => [Math.round(clamp(c[0], 0, 255)), Math.round(clamp(c[1], 0, 255)), Math.round(clamp(c[2], 0, 255))];

const rgba = ([r, g, b]: RGB, a: number) => `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${a})`;

/**
 * Moves `fg` towards black or white in 5% steps until it reaches `target` on every background given;
 * the first background sets the direction. Each step is rounded as it will be drawn, so the contrast
 * holds for the hex that is written out.
 */
export function readableOn(fg: RGB, grounds: [RGB, ...RGB[]], target: number): RGB {
  const toward = luminance(grounds[0]) > 0.4 ? BLACK : WHITE;
  for (let step = 0; step <= 20; step++) {
    const c = round(mix(fg, toward, step / 20));
    if (grounds.every((g) => contrast(c, g) >= target)) return c;
  }
  return toward;
}

/** Moves `fg` towards black or white until it reads on `bg` at the given contrast. */
export function readable(fg: RGB, bg: RGB, target: number): RGB {
  return readableOn(fg, [bg], target);
}

/** Ink or white on the accent, whichever reads better. Mid-tone accents leave both just short of AA; pure black reaches it there. */
function onAccent(accent: RGB): RGB {
  const best = contrast(INK, accent) >= contrast(WHITE, accent) ? INK : WHITE;
  return contrast(best, accent) >= 4.5 ? best : BLACK;
}

// ------------------------------------------------------------------ OKLab and OKLCH (Björn Ottosson's model)

/** Lightness from 0 to 1; a (green to red) and b (blue to yellow) are about -0.4 to 0.4. Averages are meaningful here. */
export interface OKLab {
  l: number;
  a: number;
  b: number;
}

/** sRGB to linear light, with the sRGB standard's threshold (WCAG's luminance above keeps its own, older one). */
const toLinear = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (v: number) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

export function rgbToOklab(rgb: RGB): OKLab {
  const [r, g, b] = rgb.map(toLinear) as RGB;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

/** Linear-light sRGB; outside 0..1 when the colour is beyond what a screen can show. */
function oklabToLinear({ l, a, b }: OKLab): RGB {
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S];
}

export function rgbToOklch(rgb: RGB): OKLCH {
  const { l, a, b } = rgbToOklab(rgb);
  const c = Math.hypot(a, b);
  // A grey has no hue; rounding noise would otherwise give it a random one.
  const h = c < 1e-6 ? 0 : ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  return { l, c, h };
}

const inGamut = (lin: RGB) => lin.every((v) => v >= -1e-6 && v <= 1 + 1e-6);

/** OKLCH to sRGB. A colour a screen cannot show keeps its lightness and hue and loses chroma until it fits. */
export function oklchToRgb({ l, c, h }: OKLCH): RGB {
  const rad = (h * Math.PI) / 180;
  const at = (chroma: number) => oklabToLinear({ l, a: chroma * Math.cos(rad), b: chroma * Math.sin(rad) });
  let lin = at(c);
  if (!inGamut(lin)) {
    let lo = 0;
    let hi = c;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(at(mid))) lo = mid;
      else hi = mid;
    }
    lin = at(lo);
  }
  return lin.map((v) => fromLinear(clamp(v, 0, 1))) as RGB;
}

/** OKLab to sRGB, bringing a colour beyond the screen's range (an average of several, say) into range as oklchToRgb does. */
export function oklabToRgb({ l, a, b }: OKLab): RGB {
  return oklchToRgb({ l, c: Math.hypot(a, b), h: (Math.atan2(b, a) * 180) / Math.PI });
}

/** Distance in OKLab: about 0.02 is barely visible, 0.1 clearly a different colour. */
export function deltaOk(x: RGB, y: RGB): number {
  const p = rgbToOklab(x);
  const q = rgbToOklab(y);
  return Math.hypot(p.l - q.l, p.a - q.a, p.b - q.b);
}

// ------------------------------------------------------------------ a palette from a brand colour

/** Below this chroma a colour reads as grey; near-whites and near-blacks fall below it too. */
const MIN_BRAND_CHROMA = 0.035;

/** The page's own background when it suits the mode: light but not plain white (the surface is white), or dark. */
function pageGround(pageBg: RGB | null | undefined, light: boolean): RGB | null {
  if (!pageBg) return null;
  const own = round(pageBg);
  const { l } = rgbToOklch(own);
  if (light) return l > 0.93 && toHex(own) !== '#ffffff' ? own : null;
  return l < 0.3 ? own : null;
}

/**
 * The widget's colours for a website, tinted with its brand's hue. A light or dark page background is
 * reused, so the chat sits on the same ground as the page. Text and muted text are then pushed until
 * they reach 7:1 and 4.6:1 on both the background and the surface.
 */
export function paletteFromBrand(brand: RGB, mode: 'light' | 'dark', pageBg?: RGB | null): Palette {
  const { c, h } = rgbToOklch(brand);
  // A grey has no real hue: fade the tint out rather than tint everything with an arbitrary one.
  const tint = Math.min(1, c / MIN_BRAND_CHROMA);
  const tone = (l: number, chroma: number) => round(oklchToRgb({ l, c: chroma * tint, h }));
  const light = mode === 'light';
  const bg = pageGround(pageBg, light) ?? (light ? tone(0.985, Math.min(0.012, c * 0.12)) : tone(0.19, 0.025));
  const surface = light ? WHITE : tone(0.235, 0.03);
  const text = readableOn(light ? tone(0.24, 0.02) : tone(0.96, 0.01), [bg, surface], 7);
  const muted = readableOn(light ? tone(0.47, 0.025) : tone(0.78, 0.02), [bg, surface], 4.6);
  const line = light ? tone(0.9, 0.02) : tone(0.34, 0.03);
  return { mode, bg: toHex(bg), surface: toHex(surface), text: toHex(text), muted: toHex(muted), line: toHex(line) };
}

// ------------------------------------------------------------------ the widget's theme tokens

interface Ground {
  bg: RGB;
  surface: RGB;
  text: RGB;
  muted: RGB;
  line: RGB;
}

/** Preset colours are constants written as #rrggbb, so the grey never shows. */
const presetRgb = (hex: string): RGB => parseColor(hex) ?? [128, 128, 128];

/** A palette's colours, or null when it is missing or a colour does not read (a host page's script may pass anything). */
function paletteGround(p: Palette | null | undefined): Ground | null {
  if (!p || typeof p !== 'object') return null;
  const bg = parseColor(p.bg);
  const surface = parseColor(p.surface);
  const text = parseColor(p.text);
  const muted = parseColor(p.muted);
  const line = parseColor(p.line);
  return bg && surface && text && muted && line ? { bg, surface, text, muted, line } : null;
}

/**
 * The CSS custom properties the widget draws with. The colours come from a preset the page names
 * (data-theme), else the owner's palette, else the saved preset; the accent is the owner's unless the
 * page named a preset. Text is pushed to 7:1, and muted text, links and errors to 4.6:1, on both the
 * background and the surface.
 */
export function themeTokens(a: Pick<Appearance, 'preset' | 'accent' | 'palette'>, override: string | null): Record<string, string> {
  const forced = override && isThemePresetId(override) ? THEME_PRESETS[override] : null;
  const preset = forced ?? THEME_PRESETS[isThemePresetId(a.preset) ? a.preset : DEFAULT_PRESET];
  const ground = (forced ? null : paletteGround(a.palette)) ?? {
    bg: presetRgb(preset.bg),
    surface: presetRgb(preset.surface),
    text: presetRgb(preset.text),
    muted: presetRgb(preset.muted),
    line: presetRgb(preset.line),
  };
  const { bg, surface, line } = ground;
  const accent = (forced ? null : parseColor(a.accent)) ?? presetRgb(preset.accent);
  const dark = luminance(bg) < 0.4;
  const text = readableOn(ground.text, [bg, surface], 7);
  const muted = readableOn(ground.muted, [surface, bg], 4.6);
  const danger = readableOn(dark ? [255, 155, 143] : [180, 35, 24], [bg, surface], 4.6);
  return {
    '--bg': toHex(bg),
    '--surface': toHex(surface),
    '--raise': toHex(mix(surface, text, dark ? 0.05 : 0.025)),
    '--text': toHex(text),
    '--muted': toHex(muted),
    '--line': toHex(line),
    '--hover': rgba(text, dark ? 0.07 : 0.05),
    '--accent': toHex(accent),
    '--accent-text': toHex(onAccent(accent)),
    '--accent-strong': toHex(readableOn(accent, [bg, surface], 4.6)),
    '--accent-soft': rgba(accent, dark ? 0.14 : 0.1),
    '--accent-line': rgba(accent, dark ? 0.45 : 0.42),
    '--accent-line2': rgba(accent, 0.8),
    '--marker': rgba(accent, dark ? 0.32 : 0.26),
    '--spoken': rgba(accent, dark ? 0.42 : 0.32),
    '--danger': toHex(danger),
    '--shadow': dark ? 'rgba(5,2,8,.6)' : 'rgba(40,25,10,.22)',
    '--weave': rgba(text, dark ? 0.025 : 0.035),
  };
}

/** Whether a token map from themeTokens is a dark look. */
export function isDarkTokens(tokens: Record<string, string>): boolean {
  const bg = parseColor(tokens['--bg'] ?? '');
  return bg !== null && luminance(bg) < 0.4;
}

// ------------------------------------------------------------------ the header band

/** Where two pattern layers cross, their ink adds up. */
const crossed = (alpha: number) => 1 - (1 - alpha) ** 2;

/**
 * The header band's colours, from a token map made by themeTokens: words in accent-text on the
 * accent. The band's pattern is drawn in accent-text as strongly as the words allow, keeping them at
 * 4.5:1 even where two pattern layers cross; the subtitle is softened to 85% only if it still reads
 * at 4.5:1 there. The widget and the dashboard preview both draw the band from these.
 */
export function bandTokens(tokens: Record<string, string>): Record<string, string> {
  const ground = parseColor(tokens['--accent'] ?? '');
  const ink = parseColor(tokens['--accent-text'] ?? '');
  if (!ground || !ink) return {};
  let alpha = 0;
  for (let k = 7; k > 0 && !alpha; k--) {
    if (contrast(ink, mix(ground, ink, crossed(k * 0.02))) >= 4.5) alpha = k * 0.02;
  }
  const worst = mix(ground, ink, crossed(alpha));
  const soft = parseColor(toHex(mix(ground, ink, 0.85))) ?? ink;
  return { '--band-ink': rgba(ink, alpha), '--band-sub': toHex(contrast(soft, worst) >= 4.5 ? soft : ink), '--band-hover': rgba(ink, 0.16) };
}

// ------------------------------------------------------------------ choosing the brand colour

export interface BrandCandidate {
  rgb: RGB;
  /** How strongly the place it was found points at the brand: a theme-color tag counts more than a link. */
  weight: number;
  /** Where it was found, in words an owner understands ("theme-color tag", "buttons"). */
  source: string;
}

export interface BrandPick {
  brand: RGB;
  alternatives: RGB[];
  evidence: { hex: string; source: string }[];
}

/** Colours closer than this in OKLab count as one (a hover shade, a rounding difference). */
const SAME_COLOUR = 0.06;

interface Group {
  rgb: RGB;
  weight: number;
  sources: string[];
}

function nearestGroup(groups: Group[], rgb: RGB): Group | null {
  let best: Group | null = null;
  let bestDistance = SAME_COLOUR;
  for (const g of groups) {
    const d = deltaOk(g.rgb, rgb);
    if (d < bestDistance) {
      best = g;
      bestDistance = d;
    }
  }
  return best;
}

/**
 * The website's brand colour from weighted samples. Greys, near-whites and near-blacks are dropped,
 * and near-identical colours merged: their weights add up and the heaviest sample's colour is kept.
 * The heaviest group is the brand and the next three are alternatives; the evidence lists where each
 * was found. Null when nothing has colour.
 */
export function pickBrand(cands: BrandCandidate[]): BrandPick | null {
  const chromatic = cands.filter((c) => Number.isFinite(c.weight) && c.weight > 0 && rgbToOklch(c.rgb).c >= MIN_BRAND_CHROMA).sort((x, y) => y.weight - x.weight);
  const groups: Group[] = [];
  for (const c of chromatic) {
    const near = nearestGroup(groups, c.rgb);
    if (!near) {
      groups.push({ rgb: c.rgb, weight: c.weight, sources: [c.source] });
      continue;
    }
    near.weight += c.weight;
    if (!near.sources.includes(c.source)) near.sources.push(c.source);
  }
  const kept = groups.sort((x, y) => y.weight - x.weight).slice(0, 4);
  const [first, ...rest] = kept;
  if (!first) return null;
  return {
    brand: first.rgb,
    alternatives: rest.map((g) => g.rgb),
    evidence: kept.flatMap((g) => g.sources.map((source) => ({ hex: toHex(g.rgb), source }))),
  };
}
