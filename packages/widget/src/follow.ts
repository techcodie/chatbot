import { luminance, paletteFromBrand, parseColor, pickBrand, toHex, type BrandCandidate, type Corners, type Palette, type RGB } from '@sutra/shared';

/**
 * Follow mode: the widget wears the colours of the page it is on. It reads colours only (never the
 * page's words), picks the brand colour the way the dashboard's "Match my website" does, and reads
 * again when the page switches between light and dark.
 */

/** Colour strings read from the host page, as getComputedStyle and the page's tags give them. */
export interface PageSamples {
  /** The theme-color meta tag that applies now. */
  themeColor: string | null;
  /** Brand custom properties set on <html>, by name. */
  vars: Record<string, string>;
  /** Background colours of visible buttons. */
  buttons: string[];
  /** Text colours of visible links in the page's main, nav and header. */
  links: string[];
  /** The first background that is not transparent, from <body> up to <html>. */
  background: string | null;
  /** The corner radius of the page's first visible button, as computed ("8px"). */
  radius?: string | null;
}

/** The look a page suggests: its brand colour as the accent, and colours built around it. */
export interface PageLook {
  accent: string;
  palette: Palette;
  /** The page's own button shape, when it has buttons: the chat's corners follow it. */
  corners?: Corners;
}

/** A button's computed radius as one of the chat's corner styles: 6px or less is square, a pill is round. */
export function cornersOf(radius: string | null | undefined): Corners | null {
  const px = parseFloat(radius ?? '');
  if (!Number.isFinite(px)) return null;
  if (px <= 6) return 'square';
  if (px >= 20) return 'round';
  return 'soft';
}

/**
 * Whether to wear the page's colours: when the page asks (data-theme="follow"), or when the owner has
 * turned following on, except on Sutra's own pages (the hosted chat page, the landing page and the
 * dashboard). Those load the script from their own address, and their colours are Sutra's, not the
 * shop's, so the saved look stays there.
 */
export function followsPage(theme: string | null, ownerFollows: unknown, scriptOrigin: string, pageOrigin: string): boolean {
  return theme === 'follow' || (ownerFollows === true && scriptOrigin !== pageOrigin);
}

/** Custom properties that sites, WordPress themes and UI kits such as Bootstrap use for the brand colour. */
export const BRAND_VARS = ['--primary', '--brand', '--brand-color', '--color-primary', '--primary-color', '--accent', '--theme-color', '--wp--preset--color--primary', '--bs-primary', '--color-brand'];

/** How strongly each place points at the brand: a theme-color tag is chosen on purpose, a link colour often is not. */
const WEIGHT = { themeColor: 5, cssVar: 4, button: 1, link: 0.5 };
/** Enough buttons and links to outvote a stray one without reading the whole page. */
const MAX_SAMPLES = 30;
const WHITE: RGB = [255, 255, 255];

function candidates(s: PageSamples): BrandCandidate[] {
  const out: BrandCandidate[] = [];
  const add = (css: string | null | undefined, weight: number, source: string) => {
    const rgb = css ? parseColor(css) : null;
    if (rgb) out.push({ rgb, weight, source });
  };
  add(s.themeColor, WEIGHT.themeColor, 'theme-color tag');
  for (const [name, value] of Object.entries(s.vars)) add(value, WEIGHT.cssVar, `${name} in the page's CSS`);
  for (const c of s.buttons.slice(0, MAX_SAMPLES)) add(c, WEIGHT.button, 'buttons');
  for (const c of s.links.slice(0, MAX_SAMPLES)) add(c, WEIGHT.link, 'links');
  return out;
}

/**
 * Scores the page's colours and builds the look: the brand pickBrand chooses becomes the accent, and
 * the palette is dark when the page background is. Null when the page has no colour to follow, so the
 * saved look stays.
 */
export function brandFromSamples(s: PageSamples): PageLook | null {
  const pick = pickBrand(candidates(s));
  if (!pick) return null;
  const ground = (s.background ? parseColor(s.background) : null) ?? WHITE;
  const mode = luminance(ground) < 0.35 ? 'dark' : 'light';
  const corners = cornersOf(s.radius);
  return { accent: toHex(pick.brand), palette: paletteFromBrand(pick.brand, mode, ground), ...(corners ? { corners } : {}) };
}

// ------------------------------------------------------------------ reading the page

const BUTTONS = 'button, .btn, .button, [class*="btn-"], a[class*="button"], input[type=submit], [role=button]';
const LINKS = 'main a[href], nav a[href], header a[href]';
/** A page with thousands of buttons is still read quickly. */
const MAX_LOOKED_AT = 300;

function mediaMatches(query: string): boolean {
  try {
    return window.matchMedia(query).matches;
  } catch {
    return false;
  }
}

/** The tag that applies now (no media query, or one that matches), else the first. */
function themeColor(): string | null {
  const tags = Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
  const tag = tags.find((m) => !m.media || mediaMatches(m.media)) ?? tags[0];
  return tag?.content ?? null;
}

function brandVars(): Record<string, string> {
  const style = getComputedStyle(document.documentElement);
  const out: Record<string, string> = {};
  for (const name of BRAND_VARS) {
    const value = style.getPropertyValue(name).trim();
    if (value) out[name] = value;
  }
  return out;
}

/** The element's computed style if it is on show, else null. */
function shown(el: Element): CSSStyleDeclaration | null {
  const box = el.getBoundingClientRect();
  if (box.width < 1 || box.height < 1) return null;
  const style = getComputedStyle(el);
  return style.visibility !== 'hidden' && style.opacity !== '0' ? style : null;
}

/** One computed colour from each of the first visible elements matching `selector`. */
function colours(selector: string, prop: 'backgroundColor' | 'color'): string[] {
  const out: string[] = [];
  const els = document.querySelectorAll(selector);
  for (let i = 0; i < els.length && i < MAX_LOOKED_AT && out.length < MAX_SAMPLES; i++) {
    const style = shown(els[i]!);
    if (style) out.push(style[prop]);
  }
  return out;
}

function background(): string | null {
  for (let el: Element | null = document.body; el; el = el.parentElement) {
    const bg = getComputedStyle(el).backgroundColor;
    if (parseColor(bg)) return bg;
  }
  return null;
}

/** The radius of the first visible button with a background of its own (not a bare link styled as text). */
function buttonRadius(): string | null {
  const els = document.querySelectorAll(BUTTONS);
  for (let i = 0; i < els.length && i < MAX_LOOKED_AT; i++) {
    const style = shown(els[i]!);
    if (style && parseColor(style.backgroundColor)) return style.borderTopLeftRadius;
  }
  return null;
}

export function readPage(): PageSamples {
  return { themeColor: themeColor(), vars: brandVars(), buttons: colours(BUTTONS, 'backgroundColor'), links: colours(LINKS, 'color'), background: background(), radius: buttonRadius() };
}

/** Attributes that sites flip to switch theme. */
const THEME_ATTRIBUTES = ['class', 'style', 'data-theme', 'data-bs-theme'];

/**
 * Reads the page now, again once it has finished loading, and whenever it may have changed theme: a
 * class, style or data-theme change on <html> or <body> (150 ms after the last one), or the device
 * switching between light and dark. Calls back only when the look changes. Returns a function that
 * stops following.
 */
export function followPage(onLook: (look: PageLook | null) => void): () => void {
  let last = '';
  let timer = 0;
  const read = () => {
    const look = brandFromSamples(readPage());
    const key = JSON.stringify(look);
    if (key === last) return;
    last = key;
    onLook(look);
  };
  const soon = () => {
    clearTimeout(timer);
    timer = window.setTimeout(read, 150);
  };
  read();
  const watcher = new MutationObserver(soon);
  watcher.observe(document.documentElement, { attributes: true, attributeFilter: THEME_ATTRIBUTES });
  if (document.body) watcher.observe(document.body, { attributes: true, attributeFilter: THEME_ATTRIBUTES });
  let scheme: MediaQueryList | null = null;
  try {
    scheme = window.matchMedia('(prefers-color-scheme: dark)');
    scheme.addEventListener('change', soon);
  } catch {
    scheme = null;
  }
  if (document.readyState !== 'complete') window.addEventListener('load', soon, { once: true });
  return () => {
    watcher.disconnect();
    clearTimeout(timer);
    scheme?.removeEventListener('change', soon);
    window.removeEventListener('load', soon);
  };
}
