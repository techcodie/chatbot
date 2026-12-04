import { BUILTIN_SYNONYMS } from '@sutra/shared';

export type SynonymMap = Map<string, string[]>;

/** Builds a word -> equivalents map from the built-in list plus the owner's own groups. */
export function buildSynonymMap(ownerGroups: string[][] = []): SynonymMap {
  const map: SynonymMap = new Map();
  for (const group of [...BUILTIN_SYNONYMS, ...ownerGroups]) {
    const g = group.map((w) => w.trim().toLowerCase()).filter(Boolean);
    for (const w of g) {
      const set = new Set(map.get(w) ?? []);
      for (const o of g) if (o !== w) set.add(o);
      map.set(w, [...set]);
    }
  }
  return map;
}

/** Parses the owner's synonym text: one group per line, words separated by "~", "," or "=". */
export function parseOwnerSynonyms(text: string): string[][] {
  return text
    .split('\n')
    .map((line) =>
      line
        .split(/[~,=]/)
        .map((w) => w.trim().toLowerCase())
        .filter((w) => /^[\p{L}\p{N}' -]{2,40}$/u.test(w)),
    )
    .filter((g) => g.length >= 2);
}

/** Returns the extra words a query should also match (equivalents not already in the query). */
export function expandTerms(terms: string[], map: SynonymMap): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const present = new Set(terms);
  for (const t of terms) {
    const eq = (map.get(t) ?? []).filter((w) => !present.has(w));
    if (eq.length) out.set(t, eq);
  }
  return out;
}
