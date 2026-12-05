import { describe, expect, it } from 'vitest';
import { fitText, logoPlacement, plainAddress } from '../src/lib/counter-card';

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

  it('never stretches the logo: a square one fills the face, a wordmark fits whole with its own shape', () => {
    const square = logoPlacement(512, 512, 220);
    expect(square).toMatchObject({ sx: 0, sy: 0, sw: 512, sh: 512, dx: 0, dy: 0, dw: 220, dh: 220 });
    const nearly = logoPlacement(500, 460, 220);
    expect(nearly.sw).toBe(nearly.sh);
    expect(nearly.sx).toBe(20);
    const wide = logoPlacement(1200, 300, 220);
    expect(wide.dw / wide.dh).toBeCloseTo(4);
    expect(wide.dw).toBeLessThanOrEqual(220);
    expect(wide.dx + wide.dw / 2).toBeCloseTo(110);
    expect(wide.dy + wide.dh / 2).toBeCloseTo(110);
    const tall = logoPlacement(300, 900, 220);
    expect(tall.dh / tall.dw).toBeCloseTo(3);
  });
});
