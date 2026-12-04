import { describe, expect, it } from 'vitest';
import {
  contrast,
  deltaOk,
  isDarkTokens,
  luminance,
  mix,
  oklabToRgb,
  oklchToRgb,
  paletteFromBrand,
  parseColor,
  pickBrand,
  readable,
  readableOn,
  rgbToOklab,
  rgbToOklch,
  themeTokens,
  toHex,
  type BrandCandidate,
  type RGB,
} from '../src/color';
import { isPalette, THEME_PRESETS } from '../src/themes';
import type { Palette } from '../src/types';

function rgb(css: string): RGB {
  const c = parseColor(css);
  if (!c) throw new Error(`not a colour: ${css}`);
  return c;
}

/** Hue difference in degrees, 0 to 180. */
const hueGap = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/** A fixed sequence, so a failure always repeats. */
function seeded(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
}

// ------------------------------------------------------------------ reading CSS colours

describe('parseColor', () => {
  it('reads hex in three, four, six and eight digits', () => {
    expect(parseColor('#fff')).toEqual([255, 255, 255]);
    expect(parseColor('#2F6B3A')).toEqual([47, 107, 58]);
    expect(parseColor('  #abcdef  ')).toEqual([171, 205, 239]);
    expect(parseColor('#2f6b3acc')).toEqual([47, 107, 58]);
    expect(parseColor('#f00a')).toEqual([255, 0, 0]);
  });

  it('refuses malformed hex and colours that are more than half transparent', () => {
    for (const s of ['#2f6b3a40', '#f004', '#12345', '#ggg', '2f6b3a', '#']) expect(parseColor(s), s).toBeNull();
  });

  it('reads rgb() and rgba() with commas or spaces, numbers or percentages', () => {
    expect(parseColor('rgb(47, 107, 58)')).toEqual([47, 107, 58]);
    expect(parseColor('rgb(47 107 58)')).toEqual([47, 107, 58]);
    expect(parseColor('RGBA(47,107,58,0.9)')).toEqual([47, 107, 58]);
    expect(parseColor('rgb(47 107 58 / 90%)')).toEqual([47, 107, 58]);
    expect(parseColor('rgba(47, 107, 58, .5)')).toEqual([47, 107, 58]);
    expect(parseColor('rgb(100%, 0%, 50%)')).toEqual([255, 0, 127.5]);
    expect(parseColor('rgb(300, -20, 0)')).toEqual([255, 0, 0]);
  });

  it('refuses rgb() that is faint or malformed', () => {
    for (const s of ['rgba(47, 107, 58, 0.3)', 'rgb(47 107 58 / 0.2)', 'rgba(0,0,0,0)', 'rgb(1, 2)', 'rgb(1 2 3 4)', 'rgb(1 2 3 /)', 'rgb(a, b, c)', 'rgb(10deg, 0, 0)']) {
      expect(parseColor(s), s).toBeNull();
    }
  });

  it('reads hsl(), hsla() and oklch()', () => {
    expect(parseColor('hsl(120, 100%, 25%)')).toEqual([0, 127.5, 0]);
    expect(parseColor('hsl(120deg 100% 25% / 0.8)')).toEqual([0, 127.5, 0]);
    expect(parseColor('hsla(0, 100%, 50%, 1)')).toEqual([255, 0, 0]);
    expect(parseColor('hsl(0.5turn 100% 50%)')).toEqual([0, 255, 255]);
    expect(parseColor('hsla(0, 100%, 50%, .2)')).toBeNull();
    const red = rgb('oklch(62.8% 0.2577 29.23)');
    red.forEach((v, i) => expect(Math.abs(v - [255, 0, 0][i]!)).toBeLessThan(1));
    expect(toHex(rgb('oklch(0.628 0.2577 29.23deg / 1)'))).toBe('#ff0000');
  });

  it('reads common colour names and the bare "H S% L%" that UI kits keep in custom properties', () => {
    expect(parseColor('green')).toEqual([0, 128, 0]);
    expect(parseColor(' Teal ')).toEqual([0, 128, 128]);
    expect(parseColor('grey')).toEqual(parseColor('gray'));
    expect(parseColor('222.2 47.4% 11.2%')).toEqual(parseColor('hsl(222.2, 47.4%, 11.2%)'));
  });

  it('returns null for transparent, keywords, var(), gradients and unknown words', () => {
    const none = ['transparent', 'inherit', 'initial', 'currentcolor', 'none', '', 'var(--brand)', 'rgb(var(--r), 0, 0)', 'linear-gradient(red, blue)', 'url(logo.png)', 'blurple', 'constructor', '__proto__', '12 34 56'];
    for (const s of none) expect(parseColor(s), s).toBeNull();
  });
});

// ------------------------------------------------------------------ contrast

describe('contrast helpers', () => {
  it('measures WCAG luminance and contrast', () => {
    expect(luminance([255, 255, 255])).toBeCloseTo(1, 6);
    expect(luminance([0, 0, 0])).toBe(0);
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 6);
    expect(contrast([47, 107, 58], [246, 248, 239])).toBeCloseTo(contrast([246, 248, 239], [47, 107, 58]), 9);
    expect(mix([0, 0, 0], [255, 255, 255], 0.5)).toEqual([127.5, 127.5, 127.5]);
    expect(toHex([255, 0, 127.5])).toBe('#ff0080');
    expect(toHex([300, -5, 0])).toBe('#ff0000');
  });

  it('leaves a readable colour alone and pushes an unreadable one until it reads', () => {
    expect(readable([201, 162, 74], [23, 17, 28], 4.6)).toEqual([201, 162, 74]);
    const grey: RGB = [150, 150, 150];
    const pushed = readable(grey, [255, 255, 255], 4.5);
    expect(contrast(pushed, [255, 255, 255])).toBeGreaterThanOrEqual(4.5);
    expect(luminance(pushed)).toBeLessThan(luminance(grey));
    const onBoth = readableOn([227, 75, 120], [[23, 17, 28], [60, 50, 70]], 4.6);
    expect(contrast(onBoth, [23, 17, 28])).toBeGreaterThanOrEqual(4.6);
    expect(contrast(onBoth, [60, 50, 70])).toBeGreaterThanOrEqual(4.6);
  });
});

// ------------------------------------------------------------------ OKLCH

describe('OKLCH', () => {
  it('matches the published values for the sRGB primaries', () => {
    const red = rgbToOklch([255, 0, 0]);
    expect(red.l).toBeCloseTo(0.628, 3);
    expect(red.c).toBeCloseTo(0.2577, 3);
    expect(red.h).toBeCloseTo(29.23, 1);
    const blue = rgbToOklch([0, 0, 255]);
    expect(blue.l).toBeCloseTo(0.452, 3);
    expect(blue.h).toBeCloseTo(264.05, 1);
    expect(rgbToOklch([255, 255, 255])).toMatchObject({ h: 0 });
    expect(rgbToOklch([128, 128, 128]).c).toBeLessThan(1e-6);
  });

  it('round-trips sRGB colours within 1/255', () => {
    let worst = 0;
    for (let r = 0; r <= 255; r += 15) {
      for (let g = 0; g <= 255; g += 15) {
        for (let b = 0; b <= 255; b += 15) {
          const back = oklchToRgb(rgbToOklch([r, g, b]));
          worst = Math.max(worst, Math.abs(back[0] - r), Math.abs(back[1] - g), Math.abs(back[2] - b));
          if (toHex(back) !== toHex([r, g, b])) throw new Error(`${toHex([r, g, b])} came back as ${toHex(back)}`);
        }
      }
    }
    expect(worst).toBeLessThanOrEqual(1);
  });

  it('keeps lightness and hue, and gives up chroma, to bring a colour into range', () => {
    const c = oklchToRgb({ l: 0.7, c: 0.4, h: 150 });
    for (const v of c) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(255);
    }
    const back = rgbToOklch(c);
    expect(back.l).toBeCloseTo(0.7, 3);
    expect(back.h).toBeCloseTo(150, 0);
    expect(back.c).toBeLessThan(0.4);
    expect(back.c).toBeGreaterThan(0.15);
  });

  it('converts to OKLab and back, and an average of colours there lands in range', () => {
    for (const hex of ['#2f6b3a', '#c9a24a', '#1565c0', '#ffffff', '#000000']) expect(toHex(oklabToRgb(rgbToOklab(rgb(hex))))).toBe(hex);
    const red = rgbToOklab([255, 0, 0]);
    const blue = rgbToOklab([0, 0, 255]);
    const middle = oklabToRgb({ l: (red.l + blue.l) / 2, a: (red.a + blue.a) / 2, b: (red.b + blue.b) / 2 });
    for (const v of middle) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(255);
    }
    // Purple: between red (29°) and blue (264°), the short way round.
    expect(rgbToOklch(middle).h).toBeGreaterThan(290);
  });

  it('measures distance in OKLab', () => {
    expect(deltaOk([0, 0, 0], [255, 255, 255])).toBeCloseTo(1, 5);
    expect(deltaOk([47, 107, 58], [47, 107, 58])).toBe(0);
    expect(deltaOk(rgb('#2F6B3A'), rgb('#306C3B'))).toBeLessThan(0.01);
    expect(deltaOk(rgb('#2F6B3A'), rgb('#C9A24A'))).toBeGreaterThan(0.1);
  });
});

// ------------------------------------------------------------------ palettes

/** Twelve brands around the colour wheel, from pale yellow to deep indigo. */
const BRANDS = ['#e53935', '#f57c00', '#fdd835', '#9e9d24', '#2f6b3a', '#00897b', '#00acc1', '#1565c0', '#283593', '#6a1b9a', '#ad1457', '#f06292'];
const PAGES: (string | null)[] = [null, '#fff8ec', '#ffffff', '#f9fafb', '#808080', '#101418', '#000000', '#1e293b'];

describe('paletteFromBrand', () => {
  it('keeps text at 7:1 and muted text at 4.5:1 on the background and the surface, for brands of every hue', () => {
    expect(new Set(BRANDS.map((b) => Math.round(rgbToOklch(rgb(b)).h / 30))).size).toBeGreaterThanOrEqual(10);
    for (const brand of BRANDS) {
      for (const mode of ['light', 'dark'] as const) {
        for (const page of PAGES) {
          const p = paletteFromBrand(rgb(brand), mode, page ? rgb(page) : null);
          const label = `${brand} ${mode} on ${page ?? 'no page colour'}`;
          expect(isPalette(p), label).toBe(true);
          expect(p.mode).toBe(mode);
          for (const ground of [p.bg, p.surface]) {
            expect(contrast(rgb(p.text), rgb(ground)), `${label}: text`).toBeGreaterThanOrEqual(7);
            expect(contrast(rgb(p.muted), rgb(ground)), `${label}: muted`).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });

  it('tints its colours with the brand hue', () => {
    for (const brand of BRANDS) {
      const hue = rgbToOklch(rgb(brand)).h;
      const light = paletteFromBrand(rgb(brand), 'light');
      const dark = paletteFromBrand(rgb(brand), 'dark');
      expect(light.surface).toBe('#ffffff');
      for (const c of [light.text, light.muted, light.line, dark.bg, dark.surface, dark.muted, dark.line]) expect(hueGap(rgbToOklch(rgb(c)).h, hue), `${brand} ${c}`).toBeLessThan(10);
    }
  });

  it('reuses a light page background (but not plain white) in light mode, and a dark one in dark mode', () => {
    const green = rgb('#2f6b3a');
    const tinted = paletteFromBrand(green, 'light').bg;
    expect(tinted).not.toBe('#ffffff');
    expect(paletteFromBrand(green, 'light', rgb('#fff8ec')).bg).toBe('#fff8ec');
    expect(paletteFromBrand(green, 'light', rgb('#ffffff')).bg).toBe(tinted);
    expect(paletteFromBrand(green, 'light', rgb('#808080')).bg).toBe(tinted);
    expect(paletteFromBrand(green, 'dark', rgb('#101418')).bg).toBe('#101418');
    expect(paletteFromBrand(green, 'dark', rgb('#fff8ec')).bg).toBe(paletteFromBrand(green, 'dark').bg);
  });

  it('gives a grey brand a neutral palette rather than an arbitrary tint', () => {
    for (const mode of ['light', 'dark'] as const) {
      const p = paletteFromBrand([128, 128, 128], mode);
      for (const c of [p.bg, p.surface, p.text, p.muted, p.line]) expect(rgbToOklch(rgb(c)).c, `${mode} ${c}`).toBeLessThan(0.005);
    }
  });
});

// ------------------------------------------------------------------ theme tokens

const TOKEN_KEYS = ['--bg', '--surface', '--raise', '--text', '--muted', '--line', '--hover', '--accent', '--accent-text', '--accent-strong', '--accent-soft', '--accent-line', '--accent-line2', '--marker', '--spoken', '--danger', '--shadow', '--weave'];

describe('themeTokens', () => {
  const green = rgb('#2f6b3a');
  const palette = paletteFromBrand(green, 'light', rgb('#fff8ec'));

  it('sets the same custom properties the widget always has', () => {
    expect(Object.keys(themeTokens({ preset: 'marigold', accent: '#B4530B', palette: null }, null))).toEqual(TOKEN_KEYS);
    expect(Object.keys(themeTokens({ preset: 'marigold', accent: '#2f6b3a', palette }, null))).toEqual(TOKEN_KEYS);
  });

  it('draws with the palette when one is set, with the owner accent', () => {
    const t = themeTokens({ preset: 'atelier-noir', accent: '#2F6B3A', palette }, null);
    expect(t).toMatchObject({ '--bg': palette.bg, '--surface': palette.surface, '--text': palette.text, '--muted': palette.muted, '--line': palette.line, '--accent': '#2f6b3a', '--accent-text': '#ffffff' });
    expect(isDarkTokens(t)).toBe(false);
    expect(isDarkTokens(themeTokens({ preset: 'ivory-silk', accent: '#2F6B3A', palette: paletteFromBrand(green, 'dark') }, null))).toBe(true);
  });

  it('lets a preset named by the page (data-theme) win over the palette and the accent', () => {
    const t = themeTokens({ preset: 'mehendi', accent: '#ff0000', palette }, 'peacock');
    expect(t['--bg']).toBe(THEME_PRESETS.peacock.bg.toLowerCase());
    expect(t['--accent']).toBe(THEME_PRESETS.peacock.accent.toLowerCase());
    // A value that is not a preset (such as "follow") is not an override: the owner's look stays.
    expect(themeTokens({ preset: 'mehendi', accent: '#ff0000', palette }, 'follow')).toEqual(themeTokens({ preset: 'mehendi', accent: '#ff0000', palette }, null));
  });

  it('falls back to the preset when the palette or the preset is not valid', () => {
    const plain = themeTokens({ preset: 'rani', accent: '#A3215F', palette: null }, null);
    const broken = { ...palette, bg: 'nope' };
    expect(themeTokens({ preset: 'rani', accent: '#A3215F', palette: broken }, null)).toEqual(plain);
    const unknown = { preset: 'toString', accent: 'not a colour', palette: null } as unknown as Parameters<typeof themeTokens>[0];
    const noir = THEME_PRESETS['atelier-noir'];
    expect(themeTokens(unknown, null)).toEqual(themeTokens({ preset: 'atelier-noir', accent: noir.accent, palette: null }, null));
  });

  it('pushes the colours of a hand-made palette until they read', () => {
    const poor: Palette = { mode: 'light', bg: '#f4f4f4', surface: '#ffffff', text: '#eeeeee', muted: '#dddddd', line: '#e0e0e0' };
    const t = themeTokens({ preset: 'ivory-silk', accent: '#ffd54f', palette: poor }, null);
    for (const ground of [t['--bg']!, t['--surface']!]) {
      expect(contrast(rgb(t['--text']!), rgb(ground))).toBeGreaterThanOrEqual(7);
      for (const fg of ['--muted', '--accent-strong', '--danger']) expect(contrast(rgb(t[fg]!), rgb(ground)), fg).toBeGreaterThanOrEqual(4.6);
    }
  });

  it('puts readable text on any accent', () => {
    const next = seeded(11);
    for (let i = 0; i < 400; i++) {
      const accent = toHex([next() * 255, next() * 255, next() * 255]);
      const t = themeTokens({ preset: 'atelier-noir', accent, palette: null }, null);
      expect(contrast(rgb(t['--accent-text']!), rgb(accent)), accent).toBeGreaterThanOrEqual(4.5);
      for (const ground of [t['--bg']!, t['--surface']!]) expect(contrast(rgb(t['--accent-strong']!), rgb(ground)), accent).toBeGreaterThanOrEqual(4.6);
    }
  });
});

// ------------------------------------------------------------------ choosing the brand colour

describe('pickBrand', () => {
  it('merges near-duplicates, adding their weights and keeping the heaviest colour', () => {
    const cands: BrandCandidate[] = [
      { rgb: rgb('#306C3B'), weight: 1, source: 'buttons' },
      { rgb: rgb('#2F6B3A'), weight: 5, source: 'theme-color tag' },
      { rgb: rgb('#306C3B'), weight: 1, source: 'buttons' },
      { rgb: rgb('#2E6A39'), weight: 0.5, source: 'links' },
      { rgb: rgb('#C9A24A'), weight: 2, source: 'logo' },
    ];
    const pick = pickBrand(cands);
    expect(pick && toHex(pick.brand)).toBe('#2f6b3a');
    expect(pick?.alternatives.map(toHex)).toEqual(['#c9a24a']);
    expect(pick?.evidence).toEqual([
      { hex: '#2f6b3a', source: 'theme-color tag' },
      { hex: '#2f6b3a', source: 'buttons' },
      { hex: '#2f6b3a', source: 'links' },
      { hex: '#c9a24a', source: 'logo' },
    ]);
  });

  it('lets several samples of one colour outweigh a single heavier one', () => {
    const pick = pickBrand([
      { rgb: rgb('#1565C0'), weight: 3, source: 'buttons' },
      { rgb: rgb('#C62828'), weight: 2, source: 'links' },
      { rgb: rgb('#C52727'), weight: 2, source: 'header' },
    ]);
    expect(pick && toHex(pick.brand)).toBe('#c62828');
    expect(pick?.alternatives.map(toHex)).toEqual(['#1565c0']);
  });

  it('ignores greys, near-whites and near-blacks however heavy they are', () => {
    const greys = ['#ffffff', '#000000', '#777777', '#f5f5f5', '#111111', '#fafaf7'].map((c) => ({ rgb: rgb(c), weight: 10, source: 'page' }));
    const pick = pickBrand([...greys, { rgb: rgb('#B4530B'), weight: 0.5, source: 'links' }]);
    expect(pick && toHex(pick.brand)).toBe('#b4530b');
    expect(pick?.alternatives).toEqual([]);
    expect(pick?.evidence).toEqual([{ hex: '#b4530b', source: 'links' }]);
  });

  it('returns null when everything is grey or nothing was found', () => {
    expect(pickBrand([{ rgb: [250, 250, 250], weight: 5, source: 'theme-color tag' }, { rgb: [30, 30, 30], weight: 4, source: 'buttons' }])).toBeNull();
    expect(pickBrand([])).toBeNull();
  });

  it('offers at most three alternatives, heaviest first, and skips samples without weight', () => {
    const hues = ['#c62828', '#ef6c00', '#2e7d32', '#1565c0', '#6a1b9a', '#ad1457'];
    const cands: BrandCandidate[] = hues.map((c, i) => ({ rgb: rgb(c), weight: 6 - i, source: `sample ${i}` }));
    cands.push({ rgb: rgb('#00897b'), weight: 0, source: 'nothing' }, { rgb: rgb('#00acc1'), weight: -3, source: 'negative' }, { rgb: rgb('#fdd835'), weight: Number.NaN, source: 'broken' });
    const pick = pickBrand(cands);
    expect(pick && toHex(pick.brand)).toBe('#c62828');
    expect(pick?.alternatives.map(toHex)).toEqual(['#ef6c00', '#2e7d32', '#1565c0']);
    expect(pick?.evidence.map((e) => e.source)).toEqual(['sample 0', 'sample 1', 'sample 2', 'sample 3']);
  });
});
