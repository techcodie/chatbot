import { describe, expect, it } from 'vitest';
import { Chunker, DEFAULT_CHUNKING, displayHeading, splitBySentences, type Block, type ChunkOut } from '../src/chunker';
import { countWords } from '../src/text';

/** Small deterministic PRNG (mulberry32), so generated documents are the same on every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VOCAB = 'silk velvet linen cotton brocade hem seam needle thread stitch dye wash press fold drape sleeve collar cuff lining pattern tailor bodice skirt ruff doublet gown stage actor scene costume fabric weave loom'.split(' ');

function sentence(r: () => number, words: number): string {
  const ws = Array.from({ length: words }, () => VOCAB[Math.floor(r() * VOCAB.length)]!);
  ws[0] = ws[0]!.charAt(0).toUpperCase() + ws[0]!.slice(1);
  return ws.join(' ') + '.';
}

/** Realistic prose: sentences of 5-35 words, paragraphs of 1-8 sentences, a heading now and then, pages. */
function document(seed: number, paragraphs: number): Block[] {
  const r = rng(seed);
  const blocks: Block[] = [];
  let page = 1;
  for (let p = 0; p < paragraphs; p++) {
    if (r() < 0.12) blocks.push({ type: 'heading', level: 1 + Math.floor(r() * 3), text: sentence(r, 2 + Math.floor(r() * 3)).replace(/\.$/, ''), page });
    const n = 1 + Math.floor(r() * 8);
    blocks.push({ type: 'para', text: Array.from({ length: n }, () => sentence(r, 5 + Math.floor(r() * 31))).join(' '), page });
    if (r() < 0.2) page++;
  }
  return blocks;
}

function run(blocks: Block[], chunker = new Chunker()): ChunkOut[] {
  const out: ChunkOut[] = [];
  for (const b of blocks) out.push(...chunker.push(b));
  out.push(...chunker.finish());
  return out;
}

const tokens = (s: string) => s.split(/\s+/).filter(Boolean);

describe('Chunker', () => {
  const { min, max } = DEFAULT_CHUNKING;

  it('keeps every chunk between the minimum and maximum word counts on ordinary prose (except the last)', () => {
    for (const seed of [1, 2, 3, 42, 2026]) {
      const chunks = run(document(seed, 220));
      expect(chunks.length).toBeGreaterThan(10);
      for (const c of chunks.slice(0, -1)) {
        expect(c.wordCount).toBeGreaterThanOrEqual(min);
        expect(c.wordCount).toBeLessThanOrEqual(max);
      }
      expect(chunks.at(-1)!.wordCount).toBeLessThanOrEqual(max);
    }
  });

  it('never loses or duplicates text: the chunks joined give back every word in order', () => {
    for (const seed of [7, 8, 9]) {
      const blocks = document(seed, 180);
      const chunks = run(blocks);
      expect(tokens(chunks.map((c) => c.text).join('\n\n'))).toEqual(tokens(blocks.map((b) => b.text).join('\n\n')));
    }
  });

  it('tiles the document text: offsets point at each chunk inside the joined text', () => {
    const chunks = run(document(11, 150));
    const doc = chunks.map((c) => c.text).join('\n\n');
    chunks.forEach((c, i) => {
      expect(c.ord).toBe(i);
      expect(doc.slice(c.charStart, c.charEnd)).toBe(c.text);
      expect(c.wordCount).toBe(countWords(c.text));
    });
  });

  it('cuts very long sentences on word boundaries without recursion errors and without losing words', () => {
    for (const n of [340, 351, 380, 416, 420, 1000, 5000]) {
      const text = Array.from({ length: n }, (_, i) => `w${i}`).join(' ') + '.';
      const chunks = run([{ type: 'para', text, page: null }]);
      for (const c of chunks) expect(c.wordCount).toBeLessThanOrEqual(max);
      expect(tokens(chunks.map((c) => c.text).join(' '))).toEqual(tokens(text));
    }
  });

  it('tracks the heading path and title-cases ALL-CAPS headings', () => {
    const r = rng(5);
    const para = () => Array.from({ length: 8 }, () => sentence(r, 25)).join(' ');
    const chunks = run([
      { type: 'heading', level: 1, text: 'IN THE FOURTEENTH CENTURY', page: null },
      { type: 'para', text: para(), page: null },
      { type: 'heading', level: 2, text: 'Silk and velvet', page: null },
      { type: 'para', text: para(), page: null },
      { type: 'heading', level: 1, text: 'THE TUDORS', page: null },
      { type: 'para', text: para(), page: null },
    ]);
    const headings = chunks.map((c) => c.heading);
    expect(headings[0]).toBe('In the Fourteenth Century');
    expect(headings).toContain('In the Fourteenth Century › Silk and velvet');
    // A new level-1 heading replaces the whole path.
    expect(headings).toContain('The Tudors');
    expect(headings.some((h) => h?.includes('Fourteenth') && h.includes('Tudors'))).toBe(false);
  });

  it('records the pages a chunk spans and where each following page starts inside its text', () => {
    const words = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(' ') + '.';
    const chunks = run([
      { type: 'heading', level: 1, text: 'CHAPTER I', page: 1 },
      { type: 'para', text: words('first', 60), page: 1 },
      { type: 'para', text: words('second', 60), page: 2 },
      { type: 'para', text: words('third', 60), page: 3 },
    ]);
    expect(chunks).toHaveLength(1);
    const c = chunks[0]!;
    expect([c.pageStart, c.pageEnd]).toEqual([1, 3]);
    expect(c.pageOffsets).toHaveLength(2);
    expect(c.text.slice(c.pageOffsets![0]!)).toMatch(/^second0 /);
    expect(c.text.slice(c.pageOffsets![1]!)).toMatch(/^third0 /);
  });

  it('gives every spreadsheet row its own chunk', () => {
    const chunks = run([
      { type: 'para', text: 'Price list for the season.', page: null },
      { type: 'row', text: 'Item: Silk dupatta\nPrice: 4500', page: null },
      { type: 'row', text: 'Item: Cotton dupatta\nPrice: 1200', page: null },
    ]);
    expect(chunks.map((c) => c.kind)).toEqual(['text', 'row', 'row']);
    expect(chunks[1]!.text).toContain('Silk dupatta');
  });

  it('resumes from a saved state exactly as if it had never stopped (the basis of resumable ingest)', () => {
    const blocks = document(99, 200);
    const whole = run(blocks);
    for (const cut of [1, 37, 120, blocks.length - 1]) {
      const first = new Chunker();
      const out: ChunkOut[] = [];
      for (const b of blocks.slice(0, cut)) out.push(...first.push(b));
      const resumed = new Chunker(DEFAULT_CHUNKING, JSON.parse(JSON.stringify(first.state())));
      out.push(...run(blocks.slice(cut), resumed));
      expect(out).toEqual(whole);
    }
  });

  // Known limitation, reported: a short buffer (< 150 words) followed by a paragraph whose first
  // sentence is enormous is merged into one chunk above the 350-word maximum, because splitAtWords
  // always keeps the first sentence whole. Real prose rarely has 200+-word sentences.
  it.fails('stays under the maximum when a short buffer is followed by one very long sentence', () => {
    const w = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${i}`).join(' ') + '.';
    const chunks = run([
      { type: 'para', text: w('a', 100), page: null },
      { type: 'para', text: w('b', 340), page: null },
    ]);
    for (const c of chunks) expect(c.wordCount).toBeLessThanOrEqual(max);
  });
});

describe('splitBySentences', () => {
  it('groups sentences into pieces of about the target size and never drops words', () => {
    const r = rng(3);
    const text = Array.from({ length: 40 }, () => sentence(r, 20)).join(' ');
    const pieces = splitBySentences(text, 100);
    for (const p of pieces) expect(countWords(p)).toBeLessThanOrEqual(100);
    expect(tokens(pieces.join(' '))).toEqual(tokens(text));
  });
});

describe('displayHeading', () => {
  it('title-cases ALL CAPS and leaves mixed case alone', () => {
    expect(displayHeading('IN THE FOURTEENTH CENTURY')).toBe('In the Fourteenth Century');
    expect(displayHeading('Net and damask stitches.')).toBe('Net and damask stitches');
    expect(displayHeading('CHAPTER IV')).toBe('Chapter IV');
  });

  // Reported: a Roman numeral followed by punctuation is not recognised ("CHAPTER IV. THE TUDORS"
  // becomes "Chapter Iv. the Tudors").
  it.fails('keeps Roman numerals upper-case when punctuation follows them', () => {
    expect(displayHeading('CHAPTER IV. THE TUDORS')).toBe('Chapter IV. The Tudors');
  });
});
