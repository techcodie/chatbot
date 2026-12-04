/** Puts the FAQs that match what the host page is about first on the welcome screen. */
const STOP = new Set(
  'the a an and or of to in on for with from at by is are was were be been this that these those it its our your you we us how what when where which who why do does can could should would will shall may might have has had about into over more most other some such than then them they their there here home page shop store welcome menu contact cart login sign search'.split(
    ' ',
  ),
);

function stem(w: string): string {
  return w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
}

export function wordsOf(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}][\p{L}'-]+/gu) ?? []).map((w) => stem(w.replace(/'s$/, ''))).filter((w) => w.length > 2 && !STOP.has(w));
}

/** Words from the host page's title, description and headings. */
export function pageWords(): Set<string> {
  const parts: string[] = [document.title];
  const desc = document.querySelector<HTMLMetaElement>('meta[name="description"]')?.content;
  if (desc) parts.push(desc);
  document.querySelectorAll('h1, h2, h3').forEach((h, i) => {
    if (i < 24) parts.push(h.textContent ?? '');
  });
  return new Set(wordsOf(parts.join(' ')));
}

/**
 * The owner's suggestions, with any suggestion or FAQ that shares words with the page moved first.
 * Without page signals the owner's order is kept.
 */
export function rankSuggestions(base: string[], hints: { q: string; k: string[] }[], page: Set<string>, n = 4): string[] {
  const scored = new Map<string, number>();
  const score = (words: string[]) => words.reduce((a, w) => a + (page.has(stem(w)) ? 1 : 0), 0);
  for (const q of base) scored.set(q, score(wordsOf(q)) + 0.25);
  for (const h of hints) {
    const s = score(h.k.length ? h.k : wordsOf(h.q));
    if (s > 0 && !scored.has(h.q)) scored.set(h.q, s);
  }
  const relevant = [...scored.entries()]
    .filter(([, s]) => s >= 1)
    .sort((a, b) => b[1] - a[1])
    .map(([q]) => q);
  return [...new Set([...relevant, ...base])].slice(0, n);
}
