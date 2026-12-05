import { describe, expect, it } from 'vitest';
import { fitText, plainAddress } from '../src/lib/counter-card';

describe('the counter card', () => {
  it('prints the chat page address as people type it', () => {
    expect(plainAddress('https://sutra.example/b/costume-atelier')).toBe('sutra.example/b/costume-atelier');
    expect(plainAddress('http://localhost:4800/b/x/')).toBe('localhost:4800/b/x');
  });

  it('cuts a name that does not fit with an ellipsis, and leaves one that fits alone', () => {
    const width = (s: string) => s.length * 10;
    expect(fitText(width, 'Short', 100)).toBe('Short');
    const cut = fitText(width, 'A very long assistant name indeed', 100);
    expect(cut.endsWith('…')).toBe(true);
    expect(width(cut)).toBeLessThanOrEqual(100);
  });
});
