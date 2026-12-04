/**
 * "Match my website": reads the owner's page, its stylesheets, its app manifest and one icon, and works
 * out the brand colour, a widget palette built from it, the page's font and a logo.
 *
 * Every request goes through the crawler's guarded GET, so private addresses are refused at every hop
 * and every response has a size and a time limit. Nothing read from the website is logged: errors carry
 * only short codes, and the owner sees the plain-words `friendly` message.
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { Parser } from 'htmlparser2';
import {
  luminance,
  oklabToRgb,
  paletteFromBrand,
  parseColor,
  pickBrand,
  rgbToOklab,
  rgbToOklch,
  toHex,
  type BrandCandidate,
  type BrandScan,
  type OKLab,
  type RGB,
} from '@sutra/shared';
import { safeGet, type GetOptions, type Got } from './extract/crawl';
import { ExtractError } from './extract/types';

export type { BrandScan };

export interface ScanOptions {
  /** Local development only: lets the scan read pages such as http://localhost:4802. */
  allowPrivate: boolean;
  signal?: AbortSignal;
}

const LIMITS = {
  page: { maxBytes: 1.5 * 1024 * 1024, timeoutMs: 10_000 },
  manifest: { maxBytes: 100 * 1024, timeoutMs: 5000 },
  sheet: { maxBytes: 400 * 1024, timeoutMs: 5000 },
  icon: { maxBytes: 1024 * 1024, timeoutMs: 5000 },
  /** Linked stylesheets read per page. */
  sheets: 4,
  /** <style> blocks read per page: far more than real pages have, so a page of thousands of tiny ones is still read quickly. */
  styleBlocks: 1000,
  /** Google Fonts families kept from one stylesheet or font address; the scan names only one. */
  fontFamilies: 10,
  /** Larger images are not decoded: a small compressed file can unpack to gigabytes. */
  iconSide: 2048,
  /** Plenty for real stylesheets, and a bound on the work a hostile page can cause. */
  rules: 40_000,
  /**
   * What reading colours out of one website's CSS may cost, so a hostile page cannot hold up the
   * server: characters of declaration values (with var() put in), and colours tried. Real websites
   * stay far below both; a page that reaches either has the rest of its CSS left unread.
   */
  cssChars: 3_000_000,
  colourTries: 100_000,
  /** Distinct colours handed to pickBrand, heaviest first, so a page with thousands of colours stays quick. */
  candidates: 200,
  /** Colours kept for the long tail; past this many, more change nothing. */
  others: 20_000,
  /** Longer declaration values are skipped: colours, even gradients, are far shorter. */
  value: 2000,
  /** var() expansion: only values this short are put in, at most this many times per value. */
  varValue: 200,
  varRefs: 16,
};

/** How strongly each place on a website points at its brand colour. */
const WEIGHT = {
  themeColor: 5,
  /** A theme-color for dark mode is often a dark shade for the browser bar rather than the brand itself. */
  darkThemeColor: 2.5,
  manifest: 5,
  brandVar: 4,
  button: 3,
  logo: 3,
  header: 2,
  link: 1.5,
  other: 0.15,
  /** All the other colours together never outweigh a button. */
  otherCap: 3,
};

/** Below this OKLCH chroma a colour reads as grey (the same line pickBrand draws). */
const MIN_CHROMA = 0.035;

/** The logo is sampled at this size: enough to find its main colour, small enough to be instant. */
const SAMPLE = 48;

const SAY = {
  badUrl: 'That web address is not valid.',
  unreachable: 'We could not open that page. Check the address and try again.',
  slow: 'That website took too long to answer. Try again in a moment.',
  notHtml: 'That address is not a web page. Try the address of your home page.',
  tooLarge: 'That page is larger than 1.5 MB, so it was not read. Try the address of your home page.',
  noColours: 'We could not find brand colours on that page. Pick a fabric or set the accent yourself.',
};

/**
 * parseColor for text taken from a website. No colour is longer than this, and parseColor's number
 * pattern backtracks badly on a very long run of digits, so longer text is not tried.
 */
function colour(s: string): RGB | null {
  return s.length <= 100 ? parseColor(s) : null;
}

// ------------------------------------------------------------------ fetching

type Fetched = { url: URL; got: Got };

function getOptions(accept: string, limit: { maxBytes: number; timeoutMs: number }, opts: ScanOptions): GetOptions {
  return { allowPrivate: opts.allowPrivate, accept, maxBytes: limit.maxBytes, timeoutMs: limit.timeoutMs, signal: opts.signal };
}

function startUrl(url: string): URL {
  try {
    return new URL(url.trim());
  } catch {
    throw new ExtractError('bad url', SAY.badUrl);
  }
}

function errorCode(err: unknown): string {
  return err instanceof Error && 'code' in err && typeof err.code === 'string' ? err.code : 'error';
}

/** The owner's page itself: every way it can fail is the owner's to hear about, in plain words. */
async function fetchPage(url: URL, opts: ScanOptions): Promise<{ url: URL; html: string }> {
  let r: Fetched | null;
  try {
    opts.signal?.throwIfAborted();
    r = await safeGet(url, getOptions('text/html,application/xhtml+xml', LIMITS.page, opts));
  } catch (err) {
    // A private address or a protocol other than http(s): the crawler's own words.
    if (err instanceof ExtractError) throw err;
    const slow = opts.signal?.aborted === true || (err instanceof Error && err.message === 'timeout');
    throw slow ? new ExtractError('page timed out', SAY.slow) : new ExtractError(`page unreachable (${errorCode(err)})`, SAY.unreachable);
  }
  if (!r) throw new ExtractError('too many redirects', SAY.unreachable);
  const { status, type, truncated, body } = r.got;
  if (status < 200 || status >= 300) {
    throw new ExtractError(`status ${status}`, `That page could not be opened: the website answered ${status}. Check the address and try again.`);
  }
  if (!/text\/html|application\/xhtml/i.test(type)) throw new ExtractError('not html', SAY.notHtml);
  if (truncated) throw new ExtractError('page too large', SAY.tooLarge);
  return { url: r.url, html: body.toString('utf8') };
}

/** A stylesheet, manifest or icon: any failure (refused, missing, too large, too slow) just means it is not there. */
async function quietGet(url: URL, accept: string, limit: { maxBytes: number; timeoutMs: number }, opts: ScanOptions): Promise<Fetched | null> {
  if (opts.signal?.aborted) return null;
  try {
    const r = await safeGet(url, getOptions(accept, limit, opts));
    return r && r.got.status >= 200 && r.got.status < 300 && !r.got.truncated ? r : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ the page's HTML

type StyleSource = { href: URL } | { css: string };

interface IconRef {
  url: URL;
  /** The largest side declared in sizes="…"; 0 when unknown. */
  size: number;
  png: boolean;
}

interface CssRule {
  selector: string;
  decls: [string, string][];
}

interface PageFacts {
  themeColors: { value: string; dark: boolean }[];
  colorScheme: string;
  ogSiteName: string | null;
  appName: string | null;
  title: string | null;
  manifest: URL | null;
  /** Linked stylesheets and <style> blocks, in document order. */
  styles: StyleSource[];
  /** style="" on buttons, links, headers, navs, body and html, as rules with a stand-in selector. */
  inline: CssRule[];
  touchIcons: IconRef[];
  icons: IconRef[];
  logoImg: URL | null;
  ogImage: URL | null;
  googleFonts: string[];
}

/** An absolute http(s) address from an attribute; data:, javascript: and malformed values are skipped. */
function absolute(href: string | undefined, base: URL): URL | null {
  if (!href) return null;
  try {
    const u = new URL(href.trim(), base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
}

/** The largest side in sizes="32x32 180x180"; 0 for "any" or nothing. */
function largestSize(sizes: string | undefined): number {
  let best = 0;
  for (const m of (sizes ?? '').matchAll(/(\d{1,5})x(\d{1,5})/gi)) best = Math.max(best, Number(m[1]), Number(m[2]));
  return best;
}

function isPng(url: URL, type: string | undefined): boolean {
  return /png/i.test(type ?? '') || /\.png$/i.test(url.pathname);
}

/** A family name worth showing: letters, digits, spaces and a little punctuation, never a var() or a list. */
const FAMILY_NAME = /^[\p{L}\p{N} ._-]{1,60}$/u;

/** Families named in a Google Fonts address: css2?family=Poppins:wght@400&family=Lora, or css?family=Open+Sans|Roboto. */
function googleFamilies(u: URL): string[] {
  if (u.hostname !== 'fonts.googleapis.com') return [];
  return u.searchParams
    .getAll('family')
    .flatMap((f) => f.split('|'))
    .map((f) => (f.split(':')[0] ?? '').trim())
    .filter((f) => FAMILY_NAME.test(f))
    .slice(0, LIMITS.fontFamilies);
}

/** A dark-mode or print look: its colours are not the website's everyday ones. */
function offLook(prelude: string): boolean {
  if (prelude.startsWith('@')) return /prefers-color-scheme\s*:\s*dark|^@media\s+(?:only\s+)?print\b/i.test(prelude);
  return /dark/i.test(prelude);
}

/**
 * Stand-in selectors for inline styles, so they are read exactly like stylesheet rules. A link styled
 * as a button counts as a button.
 */
function inlineSelector(tag: string, attrs: Record<string, string>): string | null {
  if (tag === 'button' || attrs.role === 'button' || (tag === 'input' && /^(?:submit|button)$/i.test(attrs.type ?? ''))) return 'button';
  if (tag === 'a') return /\b(?:btn|button|cta)\b/i.test(attrs.class ?? '') ? 'button' : 'a';
  if (tag === 'header' || tag === 'nav' || tag === 'body' || tag === 'html') return tag;
  return null;
}

function readMeta(facts: PageFacts, attrs: Record<string, string>, base: URL): void {
  const key = (attrs.name || attrs.property || '').trim().toLowerCase();
  const content = (attrs.content ?? '').trim();
  if (!content) return;
  if (key === 'theme-color') facts.themeColors.push({ value: content, dark: /prefers-color-scheme\s*:\s*dark/i.test(attrs.media ?? '') });
  else if (key === 'color-scheme') facts.colorScheme = content.toLowerCase();
  else if (key === 'og:site_name') facts.ogSiteName ??= content;
  else if (key === 'application-name') facts.appName ??= content;
  else if (key === 'og:image' || key === 'og:image:secure_url') facts.ogImage ??= absolute(content, base);
}

/** media="print" sheets are skipped, except the common trick of loading a sheet as print and switching it on in onload. */
function printOnly(attrs: Record<string, string>): boolean {
  return /^\s*print\s*$/i.test(attrs.media ?? '') && !attrs.onload;
}

function readLink(facts: PageFacts, attrs: Record<string, string>, base: URL): void {
  const rel = (attrs.rel ?? '').toLowerCase().split(/\s+/);
  const url = absolute(attrs.href, base);
  if (!url) return;
  const fonts = googleFamilies(url);
  // Google Fonts sheets hold only @font-face rules: their address names the families, so they are not fetched.
  if (fonts.length) facts.googleFonts.push(...fonts);
  else if (rel.includes('stylesheet') && !rel.includes('alternate') && !printOnly(attrs)) facts.styles.push({ href: url });
  else if (rel.includes('manifest')) facts.manifest ??= url;
  else if (rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed')) facts.touchIcons.push({ url, size: largestSize(attrs.sizes), png: true });
  else if (rel.includes('icon')) facts.icons.push({ url, size: largestSize(attrs.sizes), png: isPng(url, attrs.type) });
}

function readImg(facts: PageFacts, attrs: Record<string, string>, base: URL): void {
  if (!facts.logoImg && /logo/i.test([attrs.src, attrs.alt, attrs.class, attrs.id].join(' '))) facts.logoImg = absolute(attrs.src, base);
}

/** Everything the scan needs from the page's HTML, in one pass. */
function readPage(html: string, pageUrl: URL): PageFacts {
  const facts: PageFacts = {
    themeColors: [],
    colorScheme: '',
    ogSiteName: null,
    appName: null,
    title: null,
    manifest: null,
    styles: [],
    inline: [],
    touchIcons: [],
    icons: [],
    logoImg: null,
    ogImage: null,
    googleFonts: [],
  };
  let base = pageUrl;
  let sawBase = false;
  // An inline <svg> has <title> elements of its own; the page's title is outside them.
  let svgDepth = 0;
  let open: 'style' | 'title' | null = null;
  let text = '';
  let styleBlocks = 0;
  const parser = new Parser(
    {
      onopentag(tag, attrs) {
        if (tag === 'svg') svgDepth++;
        else if (tag === 'base' && !sawBase) {
          sawBase = true;
          base = absolute(attrs.href, pageUrl) ?? base;
        } else if (tag === 'meta') readMeta(facts, attrs, base);
        else if (tag === 'link') readLink(facts, attrs, base);
        else if (tag === 'img') readImg(facts, attrs, base);
        else if (tag === 'style' || (tag === 'title' && svgDepth === 0 && facts.title === null)) {
          open = tag === 'style' ? 'style' : 'title';
          text = '';
        }
        const selector = attrs.style ? inlineSelector(tag, attrs) : null;
        if (selector && facts.inline.length < 500) facts.inline.push({ selector, decls: declarations(cleanCss(attrs.style ?? '')) });
      },
      ontext(chunk) {
        if (open) text += chunk;
      },
      onclosetag(tag) {
        if (tag === 'svg') svgDepth = Math.max(0, svgDepth - 1);
        else if (tag === open) {
          if (open === 'title') facts.title = text;
          else if (styleBlocks++ < LIMITS.styleBlocks) facts.styles.push({ css: text });
          open = null;
        }
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(html);
  parser.end();
  return facts;
}

// ------------------------------------------------------------------ the page's CSS

/**
 * CSS without comments, and with the inside of every url(…) dropped: data URIs there can hold braces,
 * semicolons and colour words. One pass with indexOf, so a hostile stylesheet cannot make it slow.
 */
function cleanCss(css: string): string {
  const out: string[] = [];
  let from = 0;
  let i = 0;
  while (i < css.length) {
    const ch = css.charCodeAt(i);
    let skipTo = -1;
    if (ch === 47 /* / */ && css.charCodeAt(i + 1) === 42 /* * */) {
      out.push(css.slice(from, i));
      const end = css.indexOf('*/', i + 2);
      skipTo = end < 0 ? css.length : end + 2;
    } else if ((ch === 117 || ch === 85) /* u, U */ && css.slice(i, i + 4).toLowerCase() === 'url(') {
      out.push(css.slice(from, i), 'url()');
      const end = css.indexOf(')', i + 4);
      skipTo = end < 0 ? css.length : end + 1;
    }
    if (skipTo < 0) i++;
    else i = from = skipTo;
  }
  out.push(css.slice(from));
  return out.join('');
}

/** A rule's declarations as [property, value]; custom property names keep their case, as CSS does. */
function declarations(body: string): [string, string][] {
  const out: [string, string][] = [];
  for (const part of body.split(';')) {
    const colon = part.indexOf(':');
    if (colon < 1) continue;
    const name = part.slice(0, colon).trim();
    const value = part.slice(colon + 1).replace(/!important\s*$/i, '').trim();
    if (name && value) out.push([name.startsWith('--') ? name : name.toLowerCase(), value]);
  }
  return out;
}

/**
 * Adds the innermost rules of a stylesheet to `rules`, until it holds `max`: each with its selector
 * (what came before its "{"), leaving out dark-mode and print looks at any depth. Rules that hold
 * nested rules keep only the nested ones. One pass over the text, in place of a CSS parser.
 */
function cssRules(css: string, rules: CssRule[], max: number): void {
  const open: { selector: string; off: boolean }[] = [];
  let offDepth = 0;
  let from = 0;
  let innermost = false;
  for (let i = 0; i < css.length && rules.length < max; i++) {
    const ch = css.charCodeAt(i);
    if (ch !== 123 /* { */ && ch !== 125 /* } */) continue;
    if (ch === 123) {
      const prelude = css.slice(from, i);
      // After "@import …;" or a nested rule's "color: red;", the selector is what follows the last semicolon.
      const selector = prelude.slice(prelude.lastIndexOf(';') + 1).trim();
      const off = offLook(selector);
      open.push({ selector, off });
      if (off) offDepth++;
      innermost = true;
    } else {
      const block = open.pop();
      if (block) {
        if (innermost && offDepth === 0 && !block.selector.startsWith('@')) rules.push({ selector: block.selector, decls: declarations(css.slice(from, i)) });
        if (block.off) offDepth--;
      }
      innermost = false;
    }
    from = i + 1;
  }
}

interface Kinds {
  /** The rule styles the body (which paints the page) or the root element. */
  page: 'body' | 'root' | null;
  button: boolean;
  header: boolean;
  link: boolean;
}

const BODY = /^body(?:[.#:[][^\s>+~]*)?$/i;
const ROOT = /^(?:html|:root)(?:[.#:[][^\s>+~]*)?$/i;
const BUTTON = /button|\bbtn\b|\[type=["']?submit|\bcta\b/i;
const HEADER = /^(?:header|nav)\b|[.#][\w-]*(?:header|navbar|masthead|topbar)\b/i;
const LINK = /^a(?:$|[.:#[])/i;

/** What a rule styles, judged by the last compound of each selector in its list ("nav .menu a:hover" → "a:hover"). */
function kinds(selector: string): Kinds {
  const k: Kinds = { page: null, button: false, header: false, link: false };
  for (const part of selector.split(',')) {
    const subject = part.trim().split(/[\s>+~]+/).pop() ?? '';
    if (BODY.test(subject)) k.page = 'body';
    else if (ROOT.test(subject)) k.page ??= 'root';
    if (BUTTON.test(subject)) k.button = true;
    if (HEADER.test(subject)) k.header = true;
    if (LINK.test(subject)) k.link = true;
  }
  return k;
}

function rootish(selector: string): boolean {
  return selector.split(',').some((part) => {
    const p = part.trim();
    return BODY.test(p) || ROOT.test(p) || p === ':host';
  });
}

interface Vars {
  /** Declared on :root, html or body (later ones win, as in the cascade). */
  root: Map<string, string>;
  /** Declared anywhere else (the first one wins). */
  other: Map<string, string>;
}

function collectVars(rules: CssRule[]): Vars {
  const vars: Vars = { root: new Map(), other: new Map() };
  for (const rule of rules) {
    const root = rootish(rule.selector);
    for (const [name, value] of rule.decls) {
      if (!name.startsWith('--')) continue;
      if (root) vars.root.set(name, value);
      else if (!vars.other.has(name)) vars.other.set(name, value);
    }
  }
  return vars;
}

const VAR_REF = /var\(\s*(--[\w-]+)\s*(?:,([^()]*))?\)/g;

/**
 * Replaces var(--x) with its value, one level deep: the rule's own declaration first, then the page's,
 * then the fallback. Only short values, a few times per value, so a stylesheet cannot make it balloon.
 */
function resolve(value: string, local: Map<string, string>, vars: Vars): string {
  if (!value.includes('var(')) return value;
  let refs = 0;
  return value.replace(VAR_REF, (_m, name: string, fallback: string | undefined) => {
    if (++refs > LIMITS.varRefs) return '';
    const v = local.get(name) ?? vars.root.get(name) ?? vars.other.get(name) ?? fallback?.trim() ?? '';
    return v.length <= LIMITS.varValue ? v : '';
  });
}

/** What reading colours out of the CSS may still cost: see LIMITS.cssChars and LIMITS.colourTries. */
interface Allowance {
  chars: number;
  tries: number;
}

/** parseColor for text from the CSS, while the allowance lasts. */
function tryColour(allowance: Allowance, s: string): RGB | null {
  if (allowance.tries <= 0) return null;
  allowance.tries--;
  return colour(s);
}

const QUOTED = /"[^"]*"|'[^']*'/g;
const COLOUR_TOKEN = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\([^()]{0,80}\)|\b[a-z]{3,20}\b/gi;

/**
 * The first `max` colours written in a CSS value, in order: no more are tried than are wanted. Quoted
 * text is skipped, so a font called "Green" is not a colour.
 */
function coloursIn(allowance: Allowance, value: string, max: number): RGB[] {
  const out: RGB[] = [];
  if (max <= 0) return out;
  for (const m of value.replace(QUOTED, '').matchAll(COLOUR_TOKEN)) {
    if (allowance.tries <= 0) break;
    const c = tryColour(allowance, m[0]);
    if (!c) continue;
    out.push(c);
    if (out.length >= max) break;
  }
  return out;
}

/** Properties whose values are, or hold, colours (borders, shadows and gradients included). */
const COLOUR_PROPERTY = /color|^background|^border|^outline|^fill$|^stroke$|shadow|^text-decoration|^column-rule/;

/** Custom properties whose names point at the brand: --primary, --brand-color, --bs-btn-bg, --link-color… */
const BRAND_VAR = /primary|brand|accent|theme|cta|main-color|button|btn|link|highlight/i;

/** CSS-wide keywords, generic families and the names for the device's own font. */
const NOT_A_FAMILY = new Set([
  'inherit',
  'initial',
  'unset',
  'revert',
  'revert-layer',
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'math',
  'emoji',
  'fangsong',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  '-apple-system',
  'blinkmacsystemfont',
]);

/**
 * The family list at the end of a font shorthand: whatever follows the size and line height. The s flag
 * lets the list run over line breaks, so the first size found settles it in one pass.
 */
function shorthandFamilies(value: string): string {
  return /(?:^|\s)[\d.]+(?:px|r?em|%|pt|vw|vh|vmin|vmax|ch|ex)(?:\s*\/\s*[^\s,]+)?\s+(.+)$/is.exec(value)?.[1] ?? '';
}

/**
 * The first family of a font-family list (or a font shorthand). A list that starts with the device's
 * own font means the website uses the device's font, so there is no family to name.
 */
function firstFamily(property: string, value: string): string | null {
  const list = property === 'font' ? shorthandFamilies(value) : value;
  const first = (list.split(',')[0] ?? '').trim().replace(/^["']|["']$/g, '').trim();
  return first && !NOT_A_FAMILY.has(first.toLowerCase()) && FAMILY_NAME.test(first) ? first : null;
}

interface CssFacts {
  candidates: BrandCandidate[];
  /** Every other colour seen: the long tail. */
  others: RGB[];
  bodyBg: RGB | null;
  rootBg: RGB | null;
  pageText: RGB | null;
  bodyFont: string | null;
  rootFont: string | null;
  /** color-scheme: dark on the root or the body. */
  dark: boolean;
  googleFonts: string[];
  /** What reading the rest of the CSS may still cost. */
  allowance: Allowance;
}

/** Up to `max` colours of a value join the long tail, while it has room; none are tried once it is full. */
function addOthers(facts: CssFacts, value: string, max: number = LIMITS.others): void {
  const room = Math.min(max, LIMITS.others - facts.others.length);
  if (room > 0) facts.others.push(...coloursIn(facts.allowance, value, room));
}

/** --primary and friends name the brand; any other custom property only adds to the long tail. */
function readCustomProperty(facts: CssFacts, name: string, value: string, seen: Set<string>): void {
  // WordPress sets --wp-admin-theme-color for its own editor on many public pages: it is not the site's brand.
  const brandName = BRAND_VAR.test(name) && !/wp-admin/i.test(name);
  const whole = brandName ? tryColour(facts.allowance, value) : null;
  if (!whole) return addOthers(facts, value);
  const key = `${name} ${toHex(whole)}`;
  if (seen.has(key)) return;
  seen.add(key);
  facts.candidates.push({ rgb: whole, weight: WEIGHT.brandVar, source: `${name} in your CSS` });
}

/** The first colour of a page, button or header background counts; any other background adds its colours to the long tail. */
function readBackground(facts: CssFacts, kind: Kinds, value: string): void {
  if (!kind.page && !kind.button && !kind.header) return addOthers(facts, value);
  const first = coloursIn(facts.allowance, value, 1)[0];
  if (!first) return;
  if (kind.page === 'body') facts.bodyBg = first;
  else if (kind.page === 'root') facts.rootBg = first;
  else if (kind.button) facts.candidates.push({ rgb: first, weight: WEIGHT.button, source: 'buttons' });
  else facts.candidates.push({ rgb: first, weight: WEIGHT.header, source: 'header' });
}

/** A text colour: the page's own, a link's (which may be the brand), or one more for the long tail. */
function readTextColour(facts: CssFacts, kind: Kinds, value: string): void {
  if (!kind.page && !kind.link) return addOthers(facts, value, 1);
  const first = coloursIn(facts.allowance, value, 1)[0];
  if (!first) return;
  if (kind.page) facts.pageText = first;
  else facts.candidates.push({ rgb: first, weight: WEIGHT.link, source: 'links' });
}

function readDeclaration(facts: CssFacts, kind: Kinds, name: string, value: string): void {
  if (name === 'background' || name === 'background-color') readBackground(facts, kind, value);
  else if (name === 'color') readTextColour(facts, kind, value);
  else if (kind.page && (name === 'font-family' || name === 'font')) {
    const family = firstFamily(name, value);
    if (kind.page === 'body') facts.bodyFont = family ?? facts.bodyFont;
    else facts.rootFont = family ?? facts.rootFont;
  } else if (kind.page && name === 'color-scheme') facts.dark = /^\s*(?:only\s+)?dark\b/i.test(value);
  else if (COLOUR_PROPERTY.test(name)) addOthers(facts, value);
}

const GOOGLE_FONTS_URL = /https?:\/\/fonts\.googleapis\.com\/css2?\?[^\s"')]+/gi;

/** Families from Google Fonts sheets pulled in with @import, read before url(…) contents are dropped. Only the first few are looked at. */
function importedGoogleFonts(css: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(GOOGLE_FONTS_URL)) {
    if (out.length >= LIMITS.fontFamilies) break;
    try {
      out.push(...googleFamilies(new URL(m[0])));
    } catch {
      // Not a web address after all.
    }
  }
  return out.slice(0, LIMITS.fontFamilies);
}

/**
 * Reads one rule's declarations, using up the allowance. False once it has run out: a hostile page can
 * do no more than that, and the rest of its CSS is left unread.
 */
function readRule(facts: CssFacts, rule: CssRule, vars: Vars, seen: Set<string>): boolean {
  const kind = kinds(rule.selector);
  const local = new Map(rule.decls.filter(([name]) => name.startsWith('--')));
  for (const [name, raw] of rule.decls) {
    if (raw.length > LIMITS.value) continue;
    const value = resolve(raw, local, vars);
    facts.allowance.chars -= value.length;
    if (facts.allowance.chars < 0 || facts.allowance.tries <= 0) return false;
    if (name.startsWith('--')) readCustomProperty(facts, name, value, seen);
    else readDeclaration(facts, kind, name, value);
  }
  return true;
}

/** Reads the colours, the page background and text, and the font from the CSS, inline styles last (they win). */
function readCss(sheets: string[], inline: CssRule[]): CssFacts {
  const facts: CssFacts = {
    candidates: [],
    others: [],
    bodyBg: null,
    rootBg: null,
    pageText: null,
    bodyFont: null,
    rootFont: null,
    dark: false,
    googleFonts: [],
    allowance: { chars: LIMITS.cssChars, tries: LIMITS.colourTries },
  };
  const rules: CssRule[] = [];
  for (const css of sheets) {
    if (rules.length >= LIMITS.rules) break;
    facts.googleFonts.push(...importedGoogleFonts(css));
    cssRules(cleanCss(css), rules, LIMITS.rules);
  }
  rules.push(...inline);
  const vars = collectVars(rules);
  const seen = new Set<string>();
  for (const rule of rules) {
    if (!readRule(facts, rule, vars, seen)) break;
  }
  return facts;
}

/** The page's CSS in document order: the first four linked stylesheets that load, and its <style> blocks. */
async function readSheets(styles: StyleSource[], opts: ScanOptions): Promise<string[]> {
  let linked = 0;
  const texts = await Promise.all(
    styles.map(async (s) => {
      if ('css' in s) return s.css;
      if (linked++ >= LIMITS.sheets) return '';
      const r = await quietGet(s.href, 'text/css,*/*;q=0.1', LIMITS.sheet, opts);
      // A "not found" page served as HTML with status 200 is not a stylesheet.
      return r && !/text\/html/i.test(r.got.type) ? r.got.body.toString('utf8') : '';
    }),
  );
  return texts.filter(Boolean);
}

// ------------------------------------------------------------------ the app manifest

interface ManifestFacts {
  themeColor: RGB | null;
  background: RGB | null;
  name: string | null;
  icons: IconRef[];
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function manifestIcon(icon: unknown, base: URL): IconRef[] {
  if (!icon || typeof icon !== 'object') return [];
  const i = icon as Record<string, unknown>;
  const url = absolute(str(i.src), base);
  // A monochrome icon is a one-colour silhouette for the system to tint, not the brand's colours.
  if (!url || /monochrome/i.test(str(i.purpose))) return [];
  return [{ url, size: largestSize(str(i.sizes)), png: isPng(url, str(i.type)) }];
}

async function readManifest(url: URL | null, opts: ScanOptions): Promise<ManifestFacts | null> {
  if (!url) return null;
  const r = await quietGet(url, 'application/manifest+json,application/json', LIMITS.manifest, opts);
  if (!r) return null;
  let data: unknown;
  try {
    data = JSON.parse(r.got.body.toString('utf8'));
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const m = data as Record<string, unknown>;
  return {
    themeColor: colour(str(m.theme_color)),
    background: colour(str(m.background_color)),
    name: str(m.name) || str(m.short_name) || null,
    icons: Array.isArray(m.icons) ? m.icons.flatMap((icon) => manifestIcon(icon, r.url)) : [],
  };
}

// ------------------------------------------------------------------ the logo

interface LogoChoice {
  url: URL;
  /** Whether it may be offered as the widget's logo, not only lend a colour. */
  logo: boolean;
}

/** Images to try, best first: the apple-touch-icon, a large PNG app icon, an <img> called "logo", then og:image. */
function logoChoices(page: PageFacts, manifest: ManifestFacts | null): LogoChoice[] {
  const bySize = (a: IconRef, b: IconRef) => b.size - a.size;
  const largePng = (i: IconRef) => i.png && i.size >= 96;
  const icons = [...[...page.touchIcons].sort(bySize), ...(manifest?.icons ?? []).filter(largePng).sort(bySize), ...page.icons.filter(largePng).sort(bySize)];
  const out: LogoChoice[] = icons.map((i) => ({ url: i.url, logo: true }));
  if (page.logoImg) out.push({ url: page.logoImg, logo: true });
  // A share picture is usually a photograph: it may lend a colour, but it is a logo only when it says so.
  if (page.ogImage) out.push({ url: page.ogImage, logo: /logo/i.test(page.ogImage.pathname) });
  return out;
}

/**
 * Markers that have no length: a stuffed zero, TEM, RST0 to RST7, SOI and EOI. None belongs before the
 * frame header, and the decoder steps over them where a reader of lengths would jump, so it could read a
 * decoy size while the decoder reads the real one.
 */
function lengthless(marker: number): boolean {
  return marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9);
}

/** The size from a JPEG's start-of-frame segment; null if the markers do not read as the decoder reads them. */
function jpegSize(b: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (lengthless(marker)) return null;
    // SOF0 to SOF15, except DHT (C4), JPG (C8) and DAC (CC), which share the range.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    const length = b.readUInt16BE(i + 2);
    if (length < 2) return null;
    i += 2 + length;
  }
  return null;
}

function webpSize(b: Buffer): { width: number; height: number } | null {
  const chunk = b.toString('latin1', 12, 16);
  if (chunk === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (chunk === 'VP8L') {
    const bits = b.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
  return null;
}

/** Width and height from a PNG, JPEG or WebP header; null for anything else (SVG, ICO), which is not decoded. */
function rasterSize(b: Buffer): { width: number; height: number } | null {
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('latin1', 12, 16) === 'IHDR') return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length >= 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return webpSize(b);
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) return jpegSize(b);
  return null;
}

/** OKLab of each pixel that is at least half opaque and has colour; greys, near-whites and near-blacks are left out. */
function colouredPixels(data: Uint8ClampedArray): { points: OKLab[]; visible: number } {
  const points: OKLab[] = [];
  let visible = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3]! < 128) continue;
    visible++;
    const lab = rgbToOklab([data[i]!, data[i + 1]!, data[i + 2]!]);
    if (Math.hypot(lab.a, lab.b) >= MIN_CHROMA && lab.l <= 0.95 && lab.l >= 0.12) points.push(lab);
  }
  return { points, visible };
}

function nearest(centres: OKLab[], p: OKLab): number {
  let best = 0;
  let bestDistance = Infinity;
  for (let j = 0; j < centres.length; j++) {
    const c = centres[j]!;
    const d = (c.l - p.l) ** 2 + (c.a - p.a) ** 2 + (c.b - p.b) ** 2;
    if (d < bestDistance) {
      bestDistance = d;
      best = j;
    }
  }
  return best;
}

/** k-means in OKLab, started from points spread evenly by lightness, so the same image always gives the same answer. */
function kMeans(points: OKLab[], k: number, rounds: number): { centre: OKLab; size: number }[] {
  const byLightness = [...points].sort((p, q) => p.l - q.l);
  const n = Math.min(k, points.length);
  let centres = Array.from({ length: n }, (_, j) => byLightness[Math.floor(((j + 0.5) * points.length) / n)]!);
  for (let round = 0; round < rounds; round++) {
    const sums = centres.map(() => ({ l: 0, a: 0, b: 0, size: 0 }));
    for (const p of points) {
      const s = sums[nearest(centres, p)]!;
      s.l += p.l;
      s.a += p.a;
      s.b += p.b;
      s.size++;
    }
    // A centre that lost all its points stays where it was.
    centres = sums.map((s, j) => (s.size ? { l: s.l / s.size, a: s.a / s.size, b: s.b / s.size } : centres[j]!));
  }
  const sizes = centres.map(() => 0);
  for (const p of points) {
    const j = nearest(centres, p);
    sizes[j] = (sizes[j] ?? 0) + 1;
  }
  return centres.map((centre, j) => ({ centre, size: sizes[j] ?? 0 }));
}

/** The logo's main colour (its biggest coloured cluster) and that cluster's share of the visible pixels. */
async function mainColour(image: Buffer): Promise<{ rgb: RGB; share: number } | null> {
  const size = rasterSize(image);
  if (!size || !size.width || !size.height || Math.max(size.width, size.height) > LIMITS.iconSide) return null;
  // Always a Buffer: given a string, the library would fetch the address or open the file itself, past the guard.
  const decoded = await loadImage(image);
  const canvas = createCanvas(SAMPLE, SAMPLE);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(decoded, 0, 0, SAMPLE, SAMPLE);
  const { points, visible } = colouredPixels(ctx.getImageData(0, 0, SAMPLE, SAMPLE).data);
  const best = kMeans(points, 4, 10)
    .filter((c) => Math.hypot(c.centre.a, c.centre.b) >= MIN_CHROMA)
    .sort((x, y) => y.size - x.size)[0];
  const share = best ? best.size / visible : 0;
  return best && share > 0.08 ? { rgb: oklabToRgb(best.centre), share } : null;
}

interface Logo {
  url: string | null;
  colour: { rgb: RGB; share: number } | null;
}

/** The first image that loads (two tries at most) and its main colour. Any failure leaves the scan to the CSS. */
async function readLogo(choices: LogoChoice[], opts: ScanOptions): Promise<Logo> {
  for (const choice of choices.slice(0, 2)) {
    const r = await quietGet(choice.url, 'image/png,image/jpeg,image/webp,image/*;q=0.8', LIMITS.icon, opts);
    if (!r || !/^image\//i.test(r.got.type)) continue;
    // The widget shows https logos only (a data: URI would work too, but is not worth storing).
    const https = [choice.url, r.url].find((u) => u.protocol === 'https:');
    const main = await mainColour(r.got.body).catch(() => null);
    return { url: choice.logo && https ? https.href : null, colour: main };
  }
  return { url: null, colour: null };
}

// ------------------------------------------------------------------ choosing

function pageCandidates(page: PageFacts, manifest: ManifestFacts | null, logo: Logo): BrandCandidate[] {
  const out: BrandCandidate[] = [];
  for (const t of page.themeColors) {
    const rgb = colour(t.value);
    if (rgb) out.push({ rgb, weight: t.dark ? WEIGHT.darkThemeColor : WEIGHT.themeColor, source: 'theme-color tag' });
  }
  if (manifest?.themeColor) out.push({ rgb: manifest.themeColor, weight: WEIGHT.manifest, source: 'app manifest' });
  if (logo.colour) out.push({ rgb: logo.colour.rgb, weight: WEIGHT.logo * logo.colour.share, source: 'logo' });
  return out;
}

/** The long tail: 0.15 a colour, scaled down so that together they never pass 3, however colourful the page. */
function longTail(others: RGB[]): BrandCandidate[] {
  const chromatic = others.filter((c) => rgbToOklch(c).c >= MIN_CHROMA);
  const each = Math.min(WEIGHT.other, WEIGHT.otherCap / Math.max(1, chromatic.length));
  return chromatic.map((rgb) => ({ rgb, weight: each, source: 'other colours in your CSS' }));
}

/** Adds up repeats of one colour from one place, and keeps the heaviest few hundred. */
function tally(cands: BrandCandidate[]): BrandCandidate[] {
  const byKey = new Map<string, BrandCandidate>();
  for (const c of cands) {
    const key = `${toHex(c.rgb)} ${c.source}`;
    const seen = byKey.get(key);
    if (seen) seen.weight += c.weight;
    else byKey.set(key, { ...c });
  }
  return [...byKey.values()].sort((x, y) => y.weight - x.weight).slice(0, LIMITS.candidates);
}

/** At most three places per colour, the strongest first, so the dashboard can show them on one line. */
function shortEvidence(evidence: { hex: string; source: string }[]): { hex: string; source: string }[] {
  const perColour = new Map<string, number>();
  return evidence.filter((e) => {
    const n = perColour.get(e.hex) ?? 0;
    perColour.set(e.hex, n + 1);
    return n < 3;
  });
}

/** Dark when the page's background is; without one, when the page says so (color-scheme) or its text is light. */
function pickMode(pageBg: RGB | null, colorScheme: string, css: CssFacts): 'light' | 'dark' {
  if (pageBg) return luminance(pageBg) < 0.35 ? 'dark' : 'light';
  if (/^\s*(?:only\s+)?dark\b/.test(colorScheme) || css.dark) return 'dark';
  return css.pageText && luminance(css.pageText) > 0.5 ? 'dark' : 'light';
}

/** A Google Fonts family wins (the one the body uses, if it is among them), else the body's own family. */
function pickFont(google: string[], cssFont: string | null): BrandScan['font'] {
  if (google.length) {
    const used = cssFont ? google.find((g) => g.toLowerCase() === cssFont.toLowerCase()) : undefined;
    return { family: used ?? google[0]!, source: 'Google Fonts' };
  }
  return cssFont ? { family: cssFont, source: 'your CSS' } : null;
}

function clip(s: string | null | undefined): string | null {
  return s?.replace(/\s+/g, ' ').trim().slice(0, 80) || null;
}

/**
 * Reads a website's brand: its colour (with up to three alternatives and where each was found), a widget
 * palette built from it on the page's own background, light or dark, its font and a logo. Fails with an
 * ExtractError whose `friendly` message is meant for the owner: unreachable, private, not a page, too
 * large, or no brand colours at all.
 */
export async function scanBrand(url: string, opts: ScanOptions): Promise<BrandScan> {
  const page = await fetchPage(startUrl(url), opts);
  const facts = readPage(page.html, page.url);
  const [manifest, sheets] = await Promise.all([readManifest(facts.manifest, opts), readSheets(facts.styles, opts)]);
  const css = readCss(sheets, facts.inline);
  const logo = await readLogo(logoChoices(facts, manifest), opts);
  const pick = pickBrand(tally([...pageCandidates(facts, manifest, logo), ...css.candidates, ...longTail(css.others)]));
  if (!pick) throw new ExtractError('no brand colours', SAY.noColours);
  const pageBg = css.bodyBg ?? css.rootBg ?? manifest?.background ?? null;
  const mode = pickMode(pageBg, facts.colorScheme, css);
  return {
    url: page.url.href,
    siteName: clip(facts.ogSiteName ?? facts.appName ?? manifest?.name ?? facts.title),
    brand: toHex(pick.brand),
    alternatives: pick.alternatives.map(toHex),
    mode,
    palette: paletteFromBrand(pick.brand, mode, pageBg),
    font: pickFont([...facts.googleFonts, ...css.googleFonts], css.bodyFont ?? css.rootFont),
    logoUrl: logo.url,
    evidence: shortEvidence(pick.evidence),
  };
}
