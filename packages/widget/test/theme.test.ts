import { contrast, mix, parseColor, THEME_PRESETS, themeTokens, toHex, type RGB } from '@sutra/shared';
import { describe, expect, it } from 'vitest';
import { CSS } from '../src/styles';
import { bandVars, followLook, fontStack, fontVars, rootStyle, shapeVars, SYSTEM_FONT, textOf } from '../src/theme';

function rgb(css: string): RGB {
  const c = parseColor(css);
  if (!c) throw new Error(`not a colour: ${css}`);
  return c;
}

/** The ink of an rgba() string, and its alpha. */
function rgbaParts(css: string): { ink: RGB; alpha: number } {
  const m = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(css);
  if (!m) throw new Error(`not rgba: ${css}`);
  return { ink: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: Number(m[4]) };
}

describe('corners', () => {
  it("keeps the original radii for 'soft' and for anything unknown", () => {
    const soft = { '--r-panel': '22px', '--r-card': '15px', '--r-btn': '12px', '--r-pill': '999px', '--r-launch': '999px' };
    expect(shapeVars('soft')).toEqual(soft);
    for (const v of [undefined, null, 'bogus', 'toString', 7]) expect(shapeVars(v)).toEqual(soft);
  });

  it('rounds everything for round, and squares it for square while the launcher keeps some roundness', () => {
    expect(shapeVars('round')).toEqual({ '--r-panel': '28px', '--r-card': '20px', '--r-btn': '999px', '--r-pill': '999px', '--r-launch': '999px' });
    expect(shapeVars('square')).toEqual({ '--r-panel': '10px', '--r-card': '6px', '--r-btn': '6px', '--r-pill': '6px', '--r-launch': '16px' });
  });
});

describe('fonts', () => {
  it("leaves the stylesheet's own stacks alone for 'brand' and anything unknown", () => {
    expect(fontVars('brand', '"Poppins",sans-serif')).toEqual({});
    expect(fontVars('comic', '"Poppins",sans-serif')).toEqual({});
  });

  it('uses one face for headings and text with the system or the site font', () => {
    expect(fontVars('system', '"Poppins",sans-serif')).toEqual({ '--sans': SYSTEM_FONT, '--serif': SYSTEM_FONT });
    expect(fontVars('site', '"Poppins",sans-serif')).toEqual({ '--sans': '"Poppins",sans-serif', '--serif': '"Poppins",sans-serif' });
  });

  it("takes the page's heading face for the titles with the site font, when the page has one", () => {
    expect(fontVars('site', '"Inter",sans-serif', '"Archivo Black",sans-serif')).toEqual({ '--sans': '"Inter",sans-serif', '--serif': '"Archivo Black",sans-serif' });
    expect(fontVars('system', '"Inter",sans-serif', '"Archivo Black",sans-serif')).toEqual({ '--sans': SYSTEM_FONT, '--serif': SYSTEM_FONT });
    expect(fontVars('brand', '"Inter",sans-serif', '"Archivo Black",sans-serif')).toEqual({});
  });

  it("quotes the page's font names and keeps keywords bare", () => {
    expect(fontStack('Poppins, "Segoe UI", ui-sans-serif, system-ui, -apple-system, sans-serif')).toBe('"Poppins","Segoe UI",ui-sans-serif,system-ui,-apple-system,sans-serif');
  });

  it('adds the system font when the page list does not end in a keyword, and uses it alone for an empty list', () => {
    expect(fontStack('Hind')).toBe(`"Hind",${SYSTEM_FONT}`);
    expect(fontStack('')).toBe(SYSTEM_FONT);
    expect(fontStack(' , ,')).toBe(SYSTEM_FONT);
  });

  it('cannot be used to end the declaration it is written into', () => {
    const out = fontStack('Evil"; } .x{color:red} \\"/*, \'Other\'\n');
    expect(out).toBe(`"Evil; } .x{color:red} /*","Other",${SYSTEM_FONT}`);
    // Every quote opens or closes a name.
    expect(out.replace(/"[^"]*"/g, '')).not.toContain('"');
  });

  it('keeps at most eight names', () => {
    const many = Array.from({ length: 20 }, (_, i) => `Font${i}`).join(',');
    expect(fontStack(many).split(',').filter((n) => n.startsWith('"Font'))).toHaveLength(8);
  });
});

describe('header band', () => {
  const accents = [
    ...Object.values(THEME_PRESETS).map((p) => p.accent),
    // Mid-tone accents leave the least room for a pattern behind the words.
    '#767676', '#808080', '#2F6B3A', '#C0392B', '#1F6FEB', '#F5A524', '#FFD400', '#E91E63', '#00A3A3', '#5E8C3A', '#9B59B6', '#000000', '#FFFFFF',
  ];

  it('keeps the title and the subtitle at 4.5:1 even where the pattern is strongest', () => {
    for (const accent of accents) {
      const t = themeTokens({ preset: 'ivory-silk', accent, palette: null }, null);
      const band = bandVars(t);
      const ground = rgb(t['--accent']!);
      const { ink, alpha } = rgbaParts(band['--band-ink']!);
      expect(toHex(ink), accent).toBe(t['--accent-text']);
      // Two layers crossing put down the most ink.
      const worst = mix(ground, ink, 1 - (1 - alpha) ** 2);
      expect(contrast(rgb(t['--accent-text']!), worst), `${accent}: title`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(rgb(band['--band-sub']!), worst), `${accent}: subtitle`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('shows the pattern on every fabric', () => {
    for (const p of Object.values(THEME_PRESETS)) {
      const band = bandVars(themeTokens({ preset: p.id, accent: p.accent, palette: null }, null));
      expect(rgbaParts(band['--band-ink']!).alpha, p.id).toBeGreaterThan(0);
    }
  });

  it('softens the subtitle to 85% where that still reads, and keeps it full where it would not', () => {
    const fabric = (id: 'indigo-block' | 'atelier-noir') => {
      const t = themeTokens({ preset: id, accent: THEME_PRESETS[id].accent, palette: null }, null);
      return { t, sub: bandVars(t)['--band-sub'] };
    };
    // Ink on chalk has room to spare.
    const indigo = fabric('indigo-block');
    expect(indigo.sub).toBe(toHex(mix(rgb(indigo.t['--accent']!), rgb(indigo.t['--accent-text']!), 0.85)));
    // On brass the strongest pattern leaves room only for full ink.
    const noir = fabric('atelier-noir');
    expect(noir.sub).toBe(noir.t['--accent-text']);
  });

  it('draws nothing when the accent colours are missing', () => {
    expect(bandVars({})).toEqual({});
  });
});

describe('rootStyle', () => {
  const declarations = (style: string) => Object.fromEntries(style.split(';').map((d) => [d.slice(0, d.indexOf(':')), d.slice(d.indexOf(':') + 1)]));

  it('writes the colour tokens, the soft radii, the text size and the colour scheme for the original look, and nothing else', () => {
    const look = { preset: 'atelier-noir' as const, accent: '#C9A24A' };
    const d = declarations(rootStyle(look, null, SYSTEM_FONT, 1.1));
    expect(d).toEqual({ ...themeTokens({ ...look, palette: null }, null), ...shapeVars('soft'), '--s': '1.1', 'color-scheme': 'dark' });
  });

  it('adds the band colours, the corners and the font when chosen', () => {
    const d = declarations(rootStyle({ preset: 'mehendi', accent: '#3F6B2A', header: 'band', corners: 'square', font: 'site' }, null, '"Poppins",sans-serif', 1));
    expect(d['--band-ink']).toMatch(/^rgba\(/);
    expect(d['--r-panel']).toBe('10px');
    expect(d['--sans']).toBe('"Poppins",sans-serif');
  });
});

describe('text from the page', () => {
  it('takes strings as they are and anything else as no text, so a bad setAppearance call cannot stop the widget drawing', () => {
    expect(textOf('  Ask us  ')).toBe('  Ask us  ');
    for (const v of [5, null, undefined, {}, ['Ask'], true]) expect(textOf(v)).toBe('');
  });
});

describe('the stylesheet', () => {
  /** Each rule's selectors and declarations, as far as this flat stylesheet needs. */
  const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(',').map((s) => s.trim()), body: m[2]! }));
  const ruleFor = (selector: string, declaration: string) => rules.find((r) => r.selectors.includes(selector) && r.body.split(';').includes(declaration));

  it("resets every button's colour and font with a rule that outranks one class", () => {
    expect(ruleFor('.root button', 'color:inherit')).toBeDefined();
    expect(ruleFor('.root button', 'font:inherit')).toBeDefined();
  });

  it('draws the launcher and send icons in accent-text, with a selector strong enough to beat that reset', () => {
    // A lone .launcher or .send would lose, and the icons would be drawn in the text colour, which can be 1.2:1 on the accent.
    expect(ruleFor('.root .launcher', 'color:var(--accent-text)')).toBeDefined();
    expect(ruleFor('.root .send', 'color:var(--accent-text)')).toBeDefined();
  });

  it("keeps the greeting bubble's own type and its muted dismiss button", () => {
    expect(rules.find((r) => r.selectors.includes('.nudge .nudge-t'))?.body).toMatch(/font:500 /);
    expect(ruleFor('.nudge .nudge-x', 'color:var(--muted)')).toBeDefined();
  });
});

describe('followLook', () => {
  const palette = { bg: '#F4F1E8', surface: '#FFFFFF', text: '#1D2A1A', muted: '#5B6656', line: '#DAD6C8' } as never;
  it("wears the page's colours and its type, unless the owner chose a font", () => {
    const saved = { preset: 'atelier-noir', accent: '#C9A24A', font: 'brand', corners: 'round' } as const;
    expect(followLook(saved, { accent: '#2F7D32', palette })).toEqual({ preset: 'atelier-noir', accent: '#2F7D32', palette, font: 'site', corners: 'round' });
    expect(followLook({ ...saved, font: undefined }, { accent: '#2F7D32', palette }).font).toBe('site');
    expect(followLook({ ...saved, font: 'system' }, { accent: '#2F7D32', palette }).font).toBe('system');
  });
  it('leaves the saved look alone until the page has been read', () => {
    const saved = { preset: 'rani', accent: '#A3215F' } as const;
    expect(followLook(saved, null)).toBe(saved);
  });
});
