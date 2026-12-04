import { describe, expect, it } from 'vitest';
import { matchParts, placeIn, segments, sourceLine, sourceTrouble, waitLabel } from '../src/util';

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

describe('placeIn', () => {
  it('keeps only the last part of a heading path, never the title again', () => {
    expect(placeIn('Shop Guide', 'Costume Atelier: Shop Guide › Contact')).toBe('Contact');
    expect(placeIn('Shop Guide', 'Costume Atelier: Shop Guide')).toBe('');
    expect(placeIn('Shop Guide', 'Shop Guide')).toBe('');
    expect(placeIn('Price List', 'Silk')).toBe('Silk');
    expect(placeIn('Price List', 'Returns: within 7 days')).toBe('Returns: within 7 days');
    expect(placeIn('Price List', null)).toBe('');
  });

  it('gives saved answers the short line too', () => {
    expect(sourceLine({ title: 'Shop Guide', heading: 'Costume Atelier: Shop Guide › Contact', kind: 'pdf' } as Parameters<typeof sourceLine>[0])).toBe('Shop Guide, Contact');
  });
});

describe('sourceTrouble', () => {
  it('speaks of the document, not the assistant, and offers a retry only when it could help', () => {
    expect(sourceTrouble(new TypeError('Failed to fetch'))).toEqual({ text: 'The full document could not be opened right now.', retry: true });
    expect(sourceTrouble({ status: 500, code: 'error' })).toEqual({ text: 'The full document could not be opened right now.', retry: true });
    expect(sourceTrouble({ status: 410, code: 'expired' }).retry).toBe(false);
    expect(sourceTrouble({ status: 410, code: 'expired' }).text).toMatch(/expired/);
    expect(sourceTrouble({ status: 404, code: 'gone' })).toEqual({ text: 'The full document is no longer available.', retry: false });
    expect(sourceTrouble(null).retry).toBe(true);
  });
});
