import { contentWords } from './text';

const FOLLOW_START = /^(what about|how about|and|also|what of|same for|and for|then|or|but)\b/i;
const PRONOUN = /\b(it|its|they|them|their|this|that|these|those|one|ones)\b/i;
/** Openings of a complete question: "What is zari?" stands on its own even though it is short. */
const STANDALONE = /^(what|who|whom|whose|where|when|why|which|how|is|are|was|were|do|does|did|can|could|should|would|will|may|tell|show|explain|define)\b/i;

export interface FollowUp {
  /** The question actually searched for. */
  merged: string;
  /** Shown to the visitor: "Following up on: …". */
  basedOn: string;
  categoryId: string | null;
}

/**
 * Rule-based follow-ups: "What about silk?" after "How do I wash cotton?" borrows the earlier
 * question's terms (minus the one being swapped out) and its category.
 */
export function resolveFollowUp(
  question: string,
  previous: { question: string; categoryId?: string | null } | null | undefined,
): FollowUp | null {
  if (!previous?.question) return null;
  const q = question.trim();
  const words = contentWords(q);
  const short = words.length > 0 && words.length <= 3;
  // A fragment ("silk?", "for a lehenga?") leans on the previous question; a short complete question does not.
  const fragment = words.length <= 2 && q.split(/\s+/).length <= 4 && !STANDALONE.test(q);
  const looksFollow = FOLLOW_START.test(q) || (short && PRONOUN.test(q)) || fragment;
  if (!looksFollow) return null;
  const prevWords = contentWords(previous.question);
  if (!prevWords.length) return null;
  // Swap: the new topic word replaces the earlier noun it most likely stands for (last content word).
  const newWords = words.filter((w) => !/^(about|also)$/.test(w));
  const keep = prevWords.filter((w) => !newWords.includes(w));
  const replaced = newWords.length && keep.length > 1 ? keep.slice(0, -1) : keep;
  const merged = [...replaced, ...newWords].join(' ');
  return { merged: `${merged}`.trim(), basedOn: previous.question, categoryId: previous.categoryId ?? null };
}
