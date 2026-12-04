import { describe, expect, it } from 'vitest';
import { patternLayers } from '../src/patterns';
import { PATTERNS } from '../src/themes';
import type { Pattern } from '../src/types';

const INK = 'var(--ink)';

/** Splits a CSS list at its top-level commas (not the ones inside gradients). */
function layers(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of list) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

describe('patternLayers', () => {
  it('draws every pattern with gradients in the given ink, downloading nothing', () => {
    for (const p of PATTERNS.filter((x) => x !== 'none')) {
      const { image } = patternLayers(p, INK);
      expect(image, p).not.toMatch(/url\(/i);
      for (const layer of layers(image)) {
        expect(layer, p).toMatch(/^(repeating-)?(linear|radial)-gradient\(/);
        expect(layer, p).toContain(INK);
      }
    }
  });

  it('gives one size and position per layer, or one for all', () => {
    for (const p of PATTERNS) {
      const { image, size, position } = patternLayers(p, INK);
      const n = layers(image).length;
      for (const list of [size, position]) expect([1, n], `${p}: ${list}`).toContain(layers(list).length);
    }
  });

  it("keeps the original weave exactly, so 'weave' looks as the widget always has", () => {
    expect(patternLayers('weave', INK)).toEqual({
      image: `repeating-linear-gradient(0deg,${INK} 0 1px,transparent 1px 4px),repeating-linear-gradient(90deg,${INK} 0 1px,transparent 1px 4px)`,
      size: 'auto',
      position: '0 0',
    });
  });

  it("draws nothing for 'none', and the weave for anything unknown", () => {
    expect(patternLayers('none', INK).image).toBe('none');
    expect(patternLayers('paisley' as Pattern, INK)).toEqual(patternLayers('weave', INK));
  });

  it('tiles the rosette and the dots on their own grids', () => {
    expect(patternLayers('block', INK).size).toBe('18px 18px');
    expect(patternLayers('bandhani', INK).size).toBe('16px 16px');
  });
});
