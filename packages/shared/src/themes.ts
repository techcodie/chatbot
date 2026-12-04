import type { Corners, FontChoice, HeaderStyle, LauncherStyle, Palette, Pattern, ThemePreset, ThemePresetId } from './types';

/** Widget theme presets, named after fabrics. */
export const THEME_PRESETS: Record<ThemePresetId, ThemePreset> = {
  'atelier-noir': {
    id: 'atelier-noir',
    name: 'Atelier Noir',
    description: 'Deep aubergine with brass thread.',
    mode: 'dark',
    accent: '#C9A24A',
    bg: '#17111C',
    surface: '#221A29',
    text: '#F4EDE1',
    muted: '#B8AABF',
    line: '#3A2E42',
    accentText: '#1A1208',
  },
  'ivory-silk': {
    id: 'ivory-silk',
    name: 'Ivory Silk',
    description: 'Warm ivory, ink type, a brass edge.',
    mode: 'light',
    accent: '#8A6420',
    bg: '#FBF7EF',
    surface: '#FFFFFF',
    text: '#1E1824',
    muted: '#5E5466',
    line: '#E6DCCB',
    accentText: '#FFFFFF',
  },
  marigold: {
    id: 'marigold',
    name: 'Marigold',
    description: 'Festive saffron on a cream ground.',
    mode: 'light',
    accent: '#B4530B',
    bg: '#FFF8EC',
    surface: '#FFFFFF',
    text: '#2A1A0E',
    muted: '#6B5444',
    line: '#F0DEC2',
    accentText: '#FFFFFF',
  },
  'indigo-block': {
    id: 'indigo-block',
    name: 'Indigo Block-print',
    description: 'Hand-dyed indigo with chalk white.',
    mode: 'dark',
    accent: '#E8D9B5',
    bg: '#14213D',
    surface: '#1C2C4F',
    text: '#F3EEE3',
    muted: '#AEB9D1',
    line: '#2E4170',
    accentText: '#14213D',
  },
  mehendi: {
    id: 'mehendi',
    name: 'Mehendi',
    description: 'Henna green on a soft cream ground.',
    mode: 'light',
    accent: '#3F6B2A',
    bg: '#F6F8EF',
    surface: '#FFFFFF',
    text: '#1C2414',
    muted: '#4E5A44',
    line: '#DDE5CF',
    accentText: '#FFFFFF',
  },
  peacock: {
    id: 'peacock',
    name: 'Peacock',
    description: 'Peacock teal with a gold edge.',
    mode: 'dark',
    accent: '#E3B34C',
    bg: '#0D2529',
    surface: '#143238',
    text: '#EEF3EF',
    muted: '#A9C2BF',
    line: '#24474D',
    accentText: '#1A1208',
  },
  rani: {
    id: 'rani',
    name: 'Rani Pink',
    description: 'Festive rani pink on ivory.',
    mode: 'light',
    accent: '#A3215F',
    bg: '#FFF6F9',
    surface: '#FFFFFF',
    text: '#2A1420',
    muted: '#6A4A5A',
    line: '#F1D9E3',
    accentText: '#FFFFFF',
  },
};

export const DEFAULT_PRESET: ThemePresetId = 'atelier-noir';

export function isThemePresetId(v: unknown): v is ThemePresetId {
  // An own key only: "toString" and friends are not presets.
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(THEME_PRESETS, v);
}

/** The widget's style options, in the order the dashboard offers them. */
export const LAUNCHER_STYLES: readonly LauncherStyle[] = ['round', 'pill', 'avatar'];
export const CORNER_STYLES: readonly Corners[] = ['soft', 'round', 'square'];
export const PATTERNS: readonly Pattern[] = ['weave', 'bandhani', 'block', 'ikat', 'none'];
export const HEADER_STYLES: readonly HeaderStyle[] = ['plain', 'band'];
export const FONT_CHOICES: readonly FontChoice[] = ['brand', 'site', 'system'];

/** The radii one corners option gives the panel, cards and bubbles, buttons, chips (pill) and the launcher. */
export interface CornerRadii {
  panel: string;
  card: string;
  btn: string;
  pill: string;
  launch: string;
}

/** The widget and the dashboard preview both take their shape from this table. 'soft' is the original look. */
export const CORNER_RADII: Record<Corners, CornerRadii> = {
  soft: { panel: '22px', card: '15px', btn: '12px', pill: '999px', launch: '999px' },
  round: { panel: '28px', card: '20px', btn: '999px', pill: '999px', launch: '999px' },
  // The launcher keeps some roundness: a sharp square would read as part of the page, not a button.
  square: { panel: '10px', card: '6px', btn: '6px', pill: '6px', launch: '16px' },
};

/** The device's own interface font: the 'system' font choice, and what follows a website's own font. */
export const SYSTEM_FONT = 'system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif';

const PALETTE_COLOURS = ['bg', 'surface', 'text', 'muted', 'line'] as const;

/** A palette as it may be stored: a mode and five #rrggbb colours, nothing looser. */
export function isPalette(v: unknown): v is Palette {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = v as Record<string, unknown>;
  const hex6 = (c: unknown) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
  return (p.mode === 'dark' || p.mode === 'light') && PALETTE_COLOURS.every((k) => hex6(p[k]));
}
