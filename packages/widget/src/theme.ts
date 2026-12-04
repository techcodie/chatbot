import { bandTokens, CORNER_RADII, CORNER_STYLES, FONT_CHOICES, isDarkTokens, SYSTEM_FONT, themeTokens, type Appearance } from '@sutra/shared';

/** What the look depends on. All but the preset and accent may be missing before the config arrives or from older callers of window.Sutra. */
export type Look = Pick<Appearance, 'preset' | 'accent'> & Partial<Pick<Appearance, 'palette' | 'corners' | 'font' | 'header'>>;

/** The look before the config arrives: the original fabric. */
export const FIRST_LOOK: Look = { preset: 'atelier-noir', accent: '#C9A24A' };

/** One of `list`, else the fallback: window.Sutra.setAppearance passes on whatever the page gives it. */
export function oneOf<T extends string>(list: readonly T[], v: unknown, fallback: T): T {
  return list.find((x) => x === v) ?? fallback;
}

/** Text for the widget to show, for the same reason: anything but a string counts as none. */
export function textOf(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** CSS custom properties for the saved look (a fabric or the website's own colours) plus the owner's accent. Every text colour meets WCAG AA. */
export function themeVars(appearance: Look, override: string | null): Record<string, string> {
  return themeTokens({ preset: appearance.preset, accent: appearance.accent, palette: appearance.palette ?? null }, override);
}

export function isDark(appearance: Look, override: string | null): boolean {
  return isDarkTokens(themeVars(appearance, override));
}

// ------------------------------------------------------------------ corners

/** Panel, card, button, pill (chips) and launcher radii, from the table the dashboard preview draws with too. 'soft' is the original look. */
export function shapeVars(corners: unknown): Record<string, string> {
  const r = CORNER_RADII[oneOf(CORNER_STYLES, corners, 'soft')];
  return { '--r-panel': r.panel, '--r-card': r.card, '--r-btn': r.btn, '--r-pill': r.pill, '--r-launch': r.launch };
}

// ------------------------------------------------------------------ fonts

/** The device's own interface font; kept in shared, so the dashboard preview shows the same 'system' choice. */
export { SYSTEM_FONT };

/** Names for a kind of font rather than a font; quoted, they would stop working. */
const KEYWORD = /^(serif|sans-serif|monospace|cursive|fantasy|math|emoji|fangsong|system-ui|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|-apple-system|BlinkMacSystemFont)$/i;

/**
 * A font-family list from the host page, rewritten so it can only name fonts: each name loses its
 * quotes, backslashes and control characters and is quoted again, so nothing in it can end the
 * declaration it is written into. The system font follows unless the list already ends in a keyword.
 */
export function fontStack(css: string): string {
  const names = css
    .split(',')
    .map((n) => n.replace(/["'\\\u0000-\u001f]/g, '').trim())
    .filter(Boolean)
    .slice(0, 8);
  const last = names[names.length - 1];
  if (!last) return SYSTEM_FONT;
  const list = names.map((n) => (KEYWORD.test(n) ? n : `"${n}"`)).join(',');
  return KEYWORD.test(last) ? list : `${list},${SYSTEM_FONT}`;
}

/** The host page's own font, read once as the widget starts. Fonts the page loads with @font-face work inside the widget by name. */
export function readSiteFont(): string {
  try {
    return fontStack(getComputedStyle(document.body).fontFamily);
  } catch {
    return SYSTEM_FONT;
  }
}

/** 'brand' keeps the stylesheet's Fraunces and Manrope stacks; 'site' and 'system' use one face for headings and text. */
export function fontVars(font: unknown, siteFont: string): Record<string, string> {
  const choice = oneOf(FONT_CHOICES, font, 'brand');
  if (choice === 'brand') return {};
  const stack = choice === 'site' ? siteFont : SYSTEM_FONT;
  return { '--sans': stack, '--serif': stack };
}

// ------------------------------------------------------------------ header band

/**
 * The header band's colours: words in accent-text on the accent, its pattern as strong as the words
 * allow (4.5:1 where two layers cross). Shared, so the dashboard preview draws the same band.
 */
export const bandVars = bandTokens;

// ------------------------------------------------------------------ all together

/** The root element's inline style: colours, corner radii, fonts, the header band's colours and the visitor's text size. */
export function rootStyle(look: Look, override: string | null, siteFont: string, scale: number): string {
  const colours = themeVars(look, override);
  // color-scheme draws the browser's own checkbox and scrollbars dark in a dark look, not as bright white boxes.
  const scheme = isDarkTokens(colours) ? 'dark' : 'light';
  const vars = { ...colours, ...(look.header === 'band' ? bandVars(colours) : {}), ...shapeVars(look.corners), ...fontVars(look.font, siteFont), '--s': String(scale), 'color-scheme': scheme };
  return Object.entries(vars)
    .map(([k, v]) => `${k}:${v}`)
    .join(';');
}
