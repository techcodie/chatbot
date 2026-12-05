import { contrast, parseColor, themeTokens, toHex, type RGB } from '@sutra/shared';
import { describe, expect, it } from 'vitest';
import { BRAND_VARS, brandFromSamples, cornersOf, followsPage, type PageSamples } from '../src/follow';

const GREEN = '#2F6B3A';
const RED = 'rgb(200, 30, 30)';
const PURPLE = '#7B2CBF';

/** A page with nothing on it; each test adds what it needs. */
function page(s: Partial<PageSamples>): PageSamples {
  return { themeColor: null, vars: {}, buttons: [], links: [], background: null, ...s };
}

function rgb(css: string): RGB {
  const c = parseColor(css);
  if (!c) throw new Error(`not a colour: ${css}`);
  return c;
}

const times = (n: number, c: string) => Array.from({ length: n }, () => c);

describe('brandFromSamples: which colour wins', () => {
  it('takes the theme-color tag over a few buttons of another colour', () => {
    expect(brandFromSamples(page({ themeColor: GREEN, buttons: times(3, RED) }))?.accent).toBe('#2f6b3a');
  });

  it('takes a brand custom property when there is no tag, including the bare "H S% L%" of UI kits', () => {
    expect(brandFromSamples(page({ vars: { '--primary': PURPLE }, buttons: times(3, RED) }))?.accent).toBe('#7b2cbf');
    expect(brandFromSamples(page({ vars: { '--primary': '271 62% 46%' }, buttons: times(3, RED) }))?.accent).toBe(toHex(rgb('hsl(271, 62%, 46%)')));
  });

  it('falls back to the colour of the buttons, ignoring grey and white ones', () => {
    const look = brandFromSamples(page({ buttons: [...times(4, 'rgb(47, 107, 58)'), ...times(6, 'rgb(255, 255, 255)'), ...times(6, 'rgb(34, 34, 34)')] }));
    expect(look?.accent).toBe('#2f6b3a');
  });

  it('adds up the weights: enough buttons outvote the tag, links count half as much as buttons', () => {
    // Six buttons (6) beat one tag (5).
    expect(brandFromSamples(page({ themeColor: GREEN, buttons: times(6, RED) }))?.accent).toBe('#c81e1e');
    // Nine links (4.5) beat one custom property (4); seven (3.5) do not.
    expect(brandFromSamples(page({ vars: { '--brand': PURPLE }, links: times(9, RED) }))?.accent).toBe('#c81e1e');
    expect(brandFromSamples(page({ vars: { '--brand': PURPLE }, links: times(7, RED) }))?.accent).toBe('#7b2cbf');
  });

  it('counts at most 30 buttons and 30 links, so a page full of one button cannot drown the tag and properties', () => {
    const vars = Object.fromEntries(BRAND_VARS.slice(0, 7).map((n) => [n, GREEN]));
    // 5 + 7 x 4 = 33 for green; 40 red buttons would be 40, but only 30 count.
    expect(brandFromSamples(page({ themeColor: GREEN, vars, buttons: times(40, RED) }))?.accent).toBe('#2f6b3a');
    expect(brandFromSamples(page({ links: times(80, RED), buttons: times(16, GREEN) }))?.accent).toBe('#2f6b3a');
  });

  it('merges near-identical shades of one brand (a hover colour, rounding) before comparing', () => {
    const look = brandFromSamples(page({ themeColor: PURPLE, buttons: ['rgb(47, 107, 58)', 'rgb(49, 109, 60)', 'rgb(45, 105, 57)', 'rgb(48, 108, 59)', 'rgb(47, 106, 58)', 'rgb(46, 107, 58)'] }));
    expect(look?.accent).toBe('#2f6b3a');
  });

  it('returns null for a page with no colour of its own, so the saved look stays', () => {
    expect(brandFromSamples(page({}))).toBeNull();
    expect(brandFromSamples(page({ themeColor: '#ffffff', buttons: ['#333333', 'rgb(240, 240, 240)'], links: times(5, 'rgb(0, 0, 0)'), background: '#ffffff' }))).toBeNull();
  });

  it('ignores values that are not colours or are mostly transparent', () => {
    const look = brandFromSamples(page({ themeColor: 'var(--green)', vars: { '--accent': 'linear-gradient(red, blue)' }, buttons: ['rgba(0, 0, 0, 0)', 'transparent', 'rgba(200, 30, 30, 0.2)', 'color(srgb 1 0 0)'] }));
    expect(look).toBeNull();
  });
});

describe('brandFromSamples: the palette around the brand', () => {
  it('is light on a light page and reuses its cream background', () => {
    const look = brandFromSamples(page({ themeColor: GREEN, background: 'rgb(251, 248, 238)' }));
    expect(look?.palette.mode).toBe('light');
    expect(look?.palette.bg).toBe('#fbf8ee');
    expect(look?.palette.surface).toBe('#ffffff');
  });

  it('is dark on a dark page and reuses its background', () => {
    const look = brandFromSamples(page({ themeColor: GREEN, background: 'rgb(15, 29, 20)' }));
    expect(look?.palette.mode).toBe('dark');
    expect(look?.palette.bg).toBe('#0f1d14');
  });

  it('treats a missing or transparent background as white: light, with its own tinted ground', () => {
    for (const background of [null, 'rgba(0, 0, 0, 0)']) {
      const look = brandFromSamples(page({ themeColor: GREEN, background }));
      expect(look?.palette.mode).toBe('light');
      expect(look?.palette.bg).not.toBe('#ffffff');
    }
  });

  it('keeps every text colour readable once drawn, for brands of many hues on light and dark pages', () => {
    const brands = ['#2F6B3A', '#C0392B', '#1F6FEB', '#F5A524', '#8E44AD', '#00A3A3', '#E91E63', '#795548', '#FFD400', '#0B1F4B'];
    for (const brand of brands) {
      for (const background of ['#ffffff', '#fbf8ee', '#0f1d14', '#121212']) {
        const look = brandFromSamples(page({ themeColor: brand, background }));
        if (!look) throw new Error(`no look for ${brand}`);
        const t = themeTokens({ preset: 'atelier-noir', accent: look.accent, palette: look.palette }, null);
        for (const ground of ['--bg', '--surface']) {
          expect(contrast(rgb(t['--text']!), rgb(t[ground]!)), `${brand} on ${background}: text on ${ground}`).toBeGreaterThanOrEqual(7);
          expect(contrast(rgb(t['--muted']!), rgb(t[ground]!)), `${brand} on ${background}: muted on ${ground}`).toBeGreaterThanOrEqual(4.5);
          expect(contrast(rgb(t['--accent-strong']!), rgb(t[ground]!)), `${brand} on ${background}: links on ${ground}`).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrast(rgb(t['--accent-text']!), rgb(t['--accent']!)), `${brand}: words on the accent`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('followsPage: where the widget wears the page colours', () => {
  const sutra = 'https://chat.sutra.example';
  const shop = 'https://hariyali.example';

  it("follows when the page asks for it, and on the owner's website once the owner turns it on", () => {
    expect(followsPage('follow', false, sutra, shop)).toBe(true);
    expect(followsPage(null, true, sutra, shop)).toBe(true);
    expect(followsPage(null, false, sutra, shop)).toBe(false);
    expect(followsPage('ivory-silk', false, sutra, shop)).toBe(false);
  });

  it("keeps the saved look on Sutra's own pages, which load the script from their own address", () => {
    // The hosted chat page /b/<name>: its colours are Sutra's own, not the shop's.
    expect(followsPage(null, true, sutra, sutra)).toBe(false);
  });

  it('takes only a real true from the setting, which window.Sutra.setAppearance can set to anything', () => {
    for (const v of ['yes', 1, {}, undefined]) expect(followsPage(null, v, sutra, shop), String(v)).toBe(false);
  });
});

describe("the page's button shape", () => {
  it('maps a computed radius to the chat corners: square up to 6px, round from 20px (pills), soft between', () => {
    expect(cornersOf('0px')).toBe('square');
    expect(cornersOf('6px')).toBe('square');
    expect(cornersOf('8px')).toBe('soft');
    expect(cornersOf('999px')).toBe('round');
    expect(cornersOf('24px')).toBe('round');
    expect(cornersOf('')).toBeNull();
    expect(cornersOf(null)).toBeNull();
  });
  it('comes with the look only when the page has a button to read', () => {
    expect(brandFromSamples(page({ themeColor: GREEN, radius: '8px' }))?.corners).toBe('soft');
    expect(brandFromSamples(page({ themeColor: GREEN }))).not.toHaveProperty('corners');
  });
});
