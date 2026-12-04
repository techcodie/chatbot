import { DEFAULT_PRESET, isThemePresetId, THEME_PRESETS, type Appearance, type ThemePreset } from '@sutra/shared';

type RGB = [number, number, number];

function hex(h: string): RGB | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(h.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex([r, g, b]: RGB): string {
  return `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
}

function lum([r, g, b]: RGB): number {
  const f = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrast(a: RGB, b: RGB): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function rgba([r, g, b]: RGB, a: number): string {
  return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${a})`;
}

/** Moves `fg` towards black or white until it reads on `bg` at the given contrast. */
function readable(fg: RGB, bg: RGB, target: number): RGB {
  if (contrast(fg, bg) >= target) return fg;
  const toward: RGB = lum(bg) > 0.4 ? [0, 0, 0] : [255, 255, 255];
  for (let t = 0.05; t <= 1; t += 0.05) {
    const c = mix(fg, toward, t);
    if (contrast(c, bg) >= target) return c;
  }
  return toward;
}

/** CSS custom properties for a preset plus the owner's accent. Every text colour meets WCAG AA. */
export function themeVars(appearance: Pick<Appearance, 'preset' | 'accent'>, override: string | null): Record<string, string> {
  const id = override && isThemePresetId(override) ? override : isThemePresetId(appearance.preset) ? appearance.preset : DEFAULT_PRESET;
  const p: ThemePreset = THEME_PRESETS[id];
  const bg = hex(p.bg) ?? [23, 17, 28];
  const surface = hex(p.surface) ?? bg;
  const text = hex(p.text) ?? [244, 237, 225];
  const accent = (override ? hex(p.accent) : hex(appearance.accent)) ?? hex(p.accent) ?? [201, 162, 74];
  const dark = lum(bg) < 0.4;
  const accentText: RGB = contrast([26, 18, 8], accent) >= contrast([255, 255, 255], accent) ? [26, 18, 8] : [255, 255, 255];
  const strong = readable(accent, bg, 4.6);
  const muted = readable(hex(p.muted) ?? mix(text, bg, 0.35), surface, 4.6);
  return {
    '--bg': toHex(bg),
    '--surface': toHex(surface),
    '--raise': toHex(mix(surface, text, dark ? 0.05 : 0.025)),
    '--text': toHex(text),
    '--muted': toHex(muted),
    '--line': p.line,
    '--hover': rgba(text, dark ? 0.07 : 0.05),
    '--accent': toHex(accent),
    '--accent-text': toHex(accentText),
    '--accent-strong': toHex(strong),
    '--accent-soft': rgba(accent, dark ? 0.14 : 0.1),
    '--accent-line': rgba(accent, dark ? 0.45 : 0.42),
    '--accent-line2': rgba(accent, 0.8),
    '--marker': rgba(accent, dark ? 0.32 : 0.26),
    '--spoken': rgba(accent, dark ? 0.42 : 0.32),
    '--danger': dark ? '#FF9B8F' : '#B42318',
    '--shadow': dark ? 'rgba(5,2,8,.6)' : 'rgba(40,25,10,.22)',
    '--weave': rgba(text, dark ? 0.025 : 0.035),
  };
}

export function isDark(appearance: Pick<Appearance, 'preset'>, override: string | null): boolean {
  const id = override && isThemePresetId(override) ? override : isThemePresetId(appearance.preset) ? appearance.preset : DEFAULT_PRESET;
  return THEME_PRESETS[id].mode === 'dark';
}
