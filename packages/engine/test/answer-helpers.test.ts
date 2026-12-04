import { describe, expect, it } from 'vitest';
import { buildTsQuery, contactBlock, excerptFromWindow, headingAt, levenshtein, preselectWindows, questionIntent, sentenceWindows, stemWord } from '../src/answer';
import { countWords, sentenceSpans } from '../src/text';

/** A sentence of exactly `n` words, starting with a capital letter so it is recognised as a sentence. */
const sentence = (n: number, tag: string) => ['Start' + tag, ...Array.from({ length: n - 1 }, (_, i) => `${tag}w${i}`)].join(' ') + '.';

describe('sentenceWindows', () => {
  it('groups whole sentences into windows of about 45-90 words', () => {
    const text = Array.from({ length: 6 }, (_, i) => sentence(16, `s${i}`)).join(' ');
    const windows = sentenceWindows(text);
    expect(windows.map(([a, b]) => countWords(text.slice(a, b)))).toEqual([48, 48, 32]);
  });

  it('covers every sentence, starts and ends on sentence boundaries, and overlaps windows of three or more sentences', () => {
    const lengths = [10, 22, 7, 31, 12, 12, 40, 5, 18, 9, 27, 14, 3, 33];
    const text = lengths.map((n, i) => sentence(n, `s${i}`)).join(' ');
    const spans = sentenceSpans(text);
    expect(spans).toHaveLength(lengths.length);
    const windows = sentenceWindows(text);
    const starts = new Set(spans.map(([a]) => a));
    const ends = new Set(spans.map(([, b]) => b));
    for (const [a, b] of windows) {
      expect(starts.has(a)).toBe(true);
      expect(ends.has(b)).toBe(true);
      expect(countWords(text.slice(a, b))).toBeLessThanOrEqual(90);
    }
    // Every sentence sits inside at least one window.
    for (const [a, b] of spans) expect(windows.some(([wa, wb]) => wa <= a && b <= wb)).toBe(true);
    // A window of three or more sentences shares its last sentence with the next window.
    windows.slice(0, -1).forEach(([a, b], i) => {
      const inside = spans.filter(([sa, sb]) => sa >= a && sb <= b).length;
      if (inside >= 3) expect(windows[i + 1]![0]).toBeLessThan(b);
    });
  });

  it('keeps a single sentence longer than the maximum as one window, and handles empty text', () => {
    const long = sentence(140, 'x');
    expect(sentenceWindows(long)).toEqual([[0, long.length]]);
    expect(sentenceWindows('')).toEqual([]);
    expect(sentenceWindows('   \n\n  ')).toEqual([]);
  });
});

describe('excerptFromWindow', () => {
  const text = 'Caring for velvet\n\nVelvet should never be pressed flat. Steam the _back_ of the fabric instead.';
  const range: [number, number] = [0, text.length];

  it('drops the heading line (the card shows it separately), cleans emphasis and highlights the pinpointed words', () => {
    const at = text.indexOf('pressed flat');
    const r = excerptFromWindow(text, range, [at, at + 'pressed flat'.length]);
    expect(r.excerpt).toBe('Velvet should never be pressed flat. Steam the back of the fabric instead.');
    expect(r.highlight).not.toBeNull();
    expect(r.excerpt.slice(r.highlight![0], r.highlight![1])).toBe('pressed flat');
    expect(r.range).toEqual(range);
  });

  it('gives no highlight when there is no span or it lies outside the window', () => {
    expect(excerptFromWindow(text, range, null).highlight).toBeNull();
    const inner: [number, number] = [text.indexOf('Velvet should'), text.indexOf(' Steam')];
    const at = text.indexOf('fabric');
    expect(excerptFromWindow(text, inner, [at, at + 6]).highlight).toBeNull();
    expect(excerptFromWindow(text, inner, null).excerpt).toBe('Velvet should never be pressed flat.');
  });
});

describe('headingAt', () => {
  const text = 'Short intro sentence for the chunk.\n\nCaring for velvet\n\nVelvet should never be pressed flat.\n\nZari pieces\n\nReal zari tarnishes when it touches moisture.';

  it('finds the short section heading in force at an offset inside the chunk', () => {
    expect(headingAt(text, text.indexOf('Velvet should'), 'Handbook')).toBe('Handbook › Caring for velvet');
    expect(headingAt(text, text.indexOf('Real zari'), 'Handbook')).toBe('Handbook › Zari pieces');
    expect(headingAt(text, text.indexOf('Real zari'), null)).toBe('Zari pieces');
  });

  it('falls back to the chunk heading before the first inner heading, and does not repeat a heading', () => {
    expect(headingAt(text, 3, 'Handbook')).toBe('Handbook');
    expect(headingAt(text, text.indexOf('Velvet should'), 'Handbook › Caring for velvet')).toBe('Handbook › Caring for velvet');
  });

  it('does not take sentences, numbered lines or long lines for headings', () => {
    const t = 'Intro.\n\nWe close at 7 pm\n\nThis line is far too long to be a heading for any section at all\n\nBody text.';
    expect(headingAt(t, t.indexOf('Body'), 'Shop')).toBe('Shop');
  });
});

describe('questionIntent', () => {
  it('reads contact and price questions', () => {
    expect(questionIntent('What is your phone number?')).toBe('contact');
    expect(questionIntent('Where are you located?')).toBe('contact');
    expect(questionIntent('Can I e-mail you?')).toBe('contact');
    expect(questionIntent('How much is a silk dupatta?')).toBe('price');
    expect(questionIntent('What does it cost to rent a sherwani')).toBe('price');
    expect(questionIntent('Late return fees')).toBe('price');
  });

  it('returns null for other questions', () => {
    expect(questionIntent('How do I store a velvet costume?')).toBeNull();
    expect(questionIntent('What is zari?')).toBeNull();
  });
});

describe('contactBlock', () => {
  it('returns the run of lines with phone, email and address', () => {
    const text = 'Visit the studio\nPhone: +91 98765 43210\nEmail: studio@costume-atelier.example\nAddress: 12 Loom Lane, Bandra West\n\nWe are closed on Sundays.';
    const block = contactBlock(text);
    expect(block).not.toBeNull();
    expect(text.slice(block![0], block![1])).toBe('Phone: +91 98765 43210\nEmail: studio@costume-atelier.example\nAddress: 12 Loom Lane, Bandra West');
  });

  it('returns null when there are no contact details', () => {
    expect(contactBlock('Silk fades in sunlight.\nStore it in the dark.')).toBeNull();
  });
});

describe('buildTsQuery', () => {
  it('ORs the words, grouping each word with its synonyms', () => {
    expect(buildTsQuery(['silk', 'price'], new Map([['price', ['cost', 'rate']]]))).toBe('silk | (price | cost | rate)');
  });

  it('strips characters that would break a tsquery and drops one-letter words', () => {
    expect(buildTsQuery(["o'brien", '&|!()', 'a', 'Velvet:*'], new Map())).toBe('obrien | velvet');
    expect(buildTsQuery([], new Map())).toBe('');
  });
});

describe('levenshtein', () => {
  it('counts edits, with a swap of neighbouring letters as one edit', () => {
    expect(levenshtein('silk', 'silk')).toBe(0);
    expect(levenshtein('velvet', 'velvat')).toBe(1);
    expect(levenshtein('dupata', 'dupatta')).toBe(1);
    expect(levenshtein('zari', 'zair')).toBe(1);
    expect(levenshtein('kitten', 'sitting')).toBe(3);
    expect(levenshtein('', 'abc')).toBe(3);
  });

  // Reported bug: the transposition step uses the previous row's diagonal (d[i-1][j-1]) instead of
  // d[i-2][j-2], so some distances come out too small. "aba" -> "bab" needs two edits.
  it('never under-counts: "aba" and "bab" are two edits apart', () => {
    expect(levenshtein('aba', 'bab')).toBe(2);
  });
});

describe('stemWord', () => {
  it('brings plural and verb forms together', () => {
    expect(['stain', 'stains', 'stained', 'staining'].map(stemWord)).toEqual(['stain', 'stain', 'stain', 'stain']);
    expect(['dress', 'dresses'].map(stemWord)).toEqual(['dress', 'dress']);
    expect(['remove', 'removed', 'removing'].map(stemWord)).toEqual(['remov', 'remov', 'remov']);
    expect(stemWord('berries')).toBe('berry');
  });
});

describe('preselectWindows', () => {
  const pairs = [
    { id: 1, text: 'Candle Wax. Scrape away as much wax as possible with a dull knife.' },
    { id: 1, text: 'Candle Wax. Then press between blotters with a warm iron.' },
    { id: 2, text: 'Grass stains. Sponge with alcohol.' },
    { id: 2, text: 'Grass. Rinse well afterwards.' },
    { id: 3, text: 'Velvet is stored hanging.' },
    { id: 3, text: 'Silk is rolled in tissue.' },
  ];

  it('keeps every window when they fit the budget', () => {
    expect(preselectWindows(pairs, [1, 2, 3], ['wax'], 10)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(preselectWindows(pairs, [1, 2, 3], ['wax'], 0)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('gives each leading passage its best window, then fills up with the best matches', () => {
    // One window per passage (the one sharing the question's words), then the other wax window.
    expect(preselectWindows(pairs, [1, 2, 3], ['scrape', 'wax', 'knife'], 4)).toEqual([0, 1, 2, 4]);
    // Passage 2's best window is the one about stains.
    expect(preselectWindows(pairs, [2, 1], ['grass', 'stains'], 2)).toEqual([0, 2]);
  });
});
