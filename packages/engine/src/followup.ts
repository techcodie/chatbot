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
 * Words that say what is wanted about a thing (its price, its care, its fitting), as opposed to the thing itself.
 * In "How much is the bridal lehenga rent?" the frame is "much … rent" and the subject "bridal lehenga".
 */
const FRAME = new Set(
  (
    'price prices priced cost costs much charge charges rent rents rented renting rental rentals hire buy sell sold ' +
    'store stored storing storage keep wash washed washing washable clean cleaned cleaning dry drying dried iron ' +
    'ironing press pressing fold folding remove removing removal stain stains care caring repair repairing mend ' +
    'alter altered alteration alterations fit fits fitting fittings size sizes sizing measure measurement ' +
    'measurements book booking deliver delivery return returns deposit available availability make making made ' +
    'sew sewing stitch stitching wear wearing worn history use used costume costumes garment garments clothes ' +
    'clothing outfit outfits day days per week weeks long many colour colours color colors'
  ).split(/\s+/),
);
/** Fabrics: a new fabric swaps only the earlier fabric ("silk dupatta" → "cotton dupatta"). */
const MATERIALS = new Set(
  (
    'silk silks cotton cottons velvet velvets wool woollen woolen linen linens georgette chiffon brocade satin taffeta ' +
    'khadi chanderi organza net lace leather denim polyester rayon nylon muslin mulmul crepe tulle jute felt fur ' +
    'suede banarasi kanjeevaram tussar zari zardozi'
  ).split(/\s+/),
);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Puts `replacement` where `subject` stands in `text` ("How much is the bridal lehenga rent?" with "sherwani" →
 * "How much is the sherwani rent?"), when the subject's words sit together. Null when they do not.
 */
function swapIn(text: string, subject: string[], replacement: string): string | null {
  let lo = Infinity;
  let hi = -1;
  for (const w of subject) {
    const m = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(w)}(?![\\p{L}\\p{N}])`, 'iu').exec(text);
    if (!m) return null;
    lo = Math.min(lo, m.index);
    hi = Math.max(hi, m.index + m[0].length);
  }
  // Only small words may sit between them ("bridal lehenga", "silk and zari dupatta" is not one subject).
  if (hi < 0 || contentWords(text.slice(lo, hi)).some((w) => !subject.includes(w))) return null;
  return `${text.slice(0, lo)}${replacement}${text.slice(hi)}`;
}

/**
 * Rule-based follow-ups. A new subject takes the earlier one's place in the earlier question ("And the sherwani?"
 * after "How much is the bridal lehenga rent?" asks "How much is the sherwani rent?"); a new fabric swaps only the
 * fabric; a new aspect alone ("What about washing it?") keeps the earlier subject. The category carries over.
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
  const newWords = words.filter((w) => !/^(about|also|one|ones)$/.test(w));
  const newSubject = newWords.filter((w) => !FRAME.has(w));
  const newFrame = newWords.filter((w) => FRAME.has(w));
  const prevSubject = prevWords.filter((w) => !FRAME.has(w));
  const prevFrame = prevWords.filter((w) => FRAME.has(w));
  let merged: string;
  if (newSubject.length && prevSubject.length) {
    const fabricOnly = newSubject.every((w) => MATERIALS.has(w)) && prevSubject.some((w) => MATERIALS.has(w));
    const out = fabricOnly ? prevSubject.filter((w) => MATERIALS.has(w)) : prevSubject;
    const swapped = swapIn(previous.question, out, newSubject.join(' '));
    merged = swapped
      ? [swapped.replace(/[?.!]+\s*$/, ''), ...newFrame.filter((w) => !prevFrame.includes(w))].join(' ')
      : [...(newFrame.length ? newFrame : prevFrame), ...prevSubject.filter((w) => !out.includes(w)), ...newSubject].join(' ');
  } else if (newSubject.length) {
    merged = [...prevWords, ...newSubject].join(' ');
  } else {
    merged = [...(newFrame.length ? newFrame : prevFrame), ...prevSubject].join(' ');
  }
  return { merged: merged.trim(), basedOn: previous.question, categoryId: previous.categoryId ?? null };
}
