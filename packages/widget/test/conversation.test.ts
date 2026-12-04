import { describe, expect, it } from 'vitest';
import { matchParts, segments, waitLabel } from '../src/util';

describe('segments', () => {
  it('rounds only the two ends of the pinpointed answer, so the marker reads as one stroke', () => {
    const text = 'Call us on 98765 43210 any day.';
    const at = text.indexOf('98765');
    const runs = segments(text, [at, at + '98765 43210'.length], null).filter((s) => s.hl);
    expect(runs.map((s) => s.edge)).toEqual(['start', 'end']);
    expect(runs.map((s) => s.w)).toEqual([0, 1]);
  });

  it('marks a one-word answer as both ends, and plain text as neither', () => {
    const runs = segments('Rent is 350 a day', [8, 11], null);
    expect(runs.filter((s) => s.hl).map((s) => s.edge)).toEqual(['both']);
    expect(runs.filter((s) => !s.hl).every((s) => s.edge === null)).toBe(true);
  });
});

describe('waitLabel', () => {
  it('moves on as the search takes longer, naming the collection searched', () => {
    expect(waitLabel(0, 'Bridal Wear')).toBe('Reading your question…');
    expect(waitLabel(1000, 'Bridal Wear')).toBe('Searching Bridal Wear…');
    expect(waitLabel(3000, 'Bridal Wear')).toBe('Checking the best passage…');
  });
});

describe('matchParts', () => {
  it('keeps the typed words plain and sets the rest apart', () => {
    const parts = matchParts('Do you rent jewellery?', 'do you re');
    expect(parts.map((p) => p.t).join('')).toBe('Do you rent jewellery?');
    expect(parts.filter((p) => !p.typed).map((p) => p.t.trim())).toEqual(['jewellery?']);
  });

  it('returns the suggestion whole when nothing was typed', () => {
    expect(matchParts('Store hours', '')).toEqual([{ t: 'Store hours', typed: false }]);
  });
});
