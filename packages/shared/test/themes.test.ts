import { describe, expect, it } from 'vitest';
import { contrast, isDarkTokens, parseColor, themeTokens, type RGB } from '../src/color';
import { isPalette, isThemePresetId, THEME_PRESETS } from '../src/themes';

function rgb(css: string): RGB {
  const c = parseColor(css);
  if (!c) throw new Error(`not a colour: ${css}`);
  return c;
}

const PRESETS = Object.values(THEME_PRESETS);
const tokensOf = (id: keyof typeof THEME_PRESETS) => themeTokens({ preset: id, accent: THEME_PRESETS[id].accent, palette: null }, null);

describe('theme presets', () => {
  it('offers seven fabrics, the original four first so the dashboard mode switch still lands on Atelier Noir and Ivory Silk', () => {
    expect(Object.keys(THEME_PRESETS)).toEqual(['atelier-noir', 'ivory-silk', 'marigold', 'indigo-block', 'mehendi', 'peacock', 'rani']);
    expect(PRESETS.find((p) => p.mode === 'dark')?.id).toBe('atelier-noir');
    expect(PRESETS.find((p) => p.mode === 'light')?.id).toBe('ivory-silk');
    for (const [id, p] of Object.entries(THEME_PRESETS)) {
      expect(p.id).toBe(id);
      expect(p.name.trim()).not.toBe('');
      expect(p.description.trim()).not.toBe('');
      expect(isDarkTokens(tokensOf(p.id)), id).toBe(p.mode === 'dark');
    }
  });

  it('keeps text, muted text and links at 4.5:1 or more on the background and the surface of every preset', () => {
    for (const p of PRESETS) {
      const t = tokensOf(p.id);
      for (const fg of ['--text', '--muted', '--accent-strong']) {
        for (const ground of ['--bg', '--surface']) expect(contrast(rgb(t[fg]!), rgb(t[ground]!)), `${p.id}: ${fg} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(rgb(t['--accent-text']!), rgb(t['--accent']!)), `${p.id}: text on the accent`).toBeGreaterThanOrEqual(4.5);
      // The design page shows each fabric's own accent text on its accent.
      expect(contrast(rgb(p.accentText), rgb(p.accent)), `${p.id}: accentText`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('meets contrast as designed, so the widget draws every preset colour unchanged', () => {
    for (const p of PRESETS) {
      const t = tokensOf(p.id);
      const designed = { '--bg': p.bg, '--surface': p.surface, '--text': p.text, '--muted': p.muted, '--line': p.line, '--accent': p.accent, '--accent-strong': p.accent };
      for (const [k, v] of Object.entries(designed)) expect(t[k], `${p.id} ${k}`).toBe(v.toLowerCase());
    }
  });

  it('draws the original fabrics exactly as before the colour maths moved into this package', () => {
    // Recorded from the widget's own theme code before the move (hex written in lower case).
    expect(tokensOf('atelier-noir')).toEqual({
      '--bg': '#17111c',
      '--surface': '#221a29',
      '--raise': '#2d2532',
      '--text': '#f4ede1',
      '--muted': '#b8aabf',
      '--line': '#3a2e42',
      '--hover': 'rgba(244,237,225,0.07)',
      '--accent': '#c9a24a',
      '--accent-text': '#1a1208',
      '--accent-strong': '#c9a24a',
      '--accent-soft': 'rgba(201,162,74,0.14)',
      '--accent-line': 'rgba(201,162,74,0.45)',
      '--accent-line2': 'rgba(201,162,74,0.8)',
      '--marker': 'rgba(201,162,74,0.32)',
      '--spoken': 'rgba(201,162,74,0.42)',
      '--danger': '#ff9b8f',
      '--shadow': 'rgba(5,2,8,.6)',
      '--weave': 'rgba(244,237,225,0.025)',
    });
    expect(tokensOf('ivory-silk')).toEqual({
      '--bg': '#fbf7ef',
      '--surface': '#ffffff',
      '--raise': '#f9f9fa',
      '--text': '#1e1824',
      '--muted': '#5e5466',
      '--line': '#e6dccb',
      '--hover': 'rgba(30,24,36,0.05)',
      '--accent': '#8a6420',
      '--accent-text': '#ffffff',
      '--accent-strong': '#8a6420',
      '--accent-soft': 'rgba(138,100,32,0.1)',
      '--accent-line': 'rgba(138,100,32,0.42)',
      '--accent-line2': 'rgba(138,100,32,0.8)',
      '--marker': 'rgba(138,100,32,0.26)',
      '--spoken': 'rgba(138,100,32,0.32)',
      '--danger': '#b42318',
      '--shadow': 'rgba(40,25,10,.22)',
      '--weave': 'rgba(30,24,36,0.035)',
    });
  });
});

describe('isThemePresetId and isPalette', () => {
  it('knows the presets and nothing inherited from plain objects', () => {
    expect(isThemePresetId('mehendi')).toBe(true);
    for (const v of ['toString', 'constructor', '__proto__', 'Mehendi', '', null, 3]) expect(isThemePresetId(v), String(v)).toBe(false);
  });

  it('accepts a mode and five #rrggbb colours, and nothing looser', () => {
    const ok = { mode: 'light', bg: '#F6F8EF', surface: '#ffffff', text: '#1C2414', muted: '#4E5A44', line: '#DDE5CF' };
    expect(isPalette(ok)).toBe(true);
    const bad: unknown[] = [null, 'palette', [], { ...ok, mode: 'neon' }, { ...ok, bg: '#fff' }, { ...ok, text: 'green' }, { ...ok, line: '#DDE5CF80' }, { ...ok, muted: undefined }];
    for (const v of bad) expect(isPalette(v), JSON.stringify(v)).toBe(false);
  });
});
