import type { ThemePreset, ThemePresetId } from './types';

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
};

export const DEFAULT_PRESET: ThemePresetId = 'atelier-noir';

export function isThemePresetId(v: unknown): v is ThemePresetId {
  return typeof v === 'string' && v in THEME_PRESETS;
}
