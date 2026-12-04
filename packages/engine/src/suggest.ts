/**
 * Follow-up questions made from section headings ("Caring for Velvet" → "Tell me about caring for velvet").
 * Book headings are often not topics at all (exercises, citations, figure captions) or only make sense with
 * their parent ("In the Sixteenth Century" under "Ruffs"); those are skipped or joined to the parent.
 */

/** Words that name a part of a book rather than a topic. */
const GENERIC = new Set([
  'chapter', 'chapters', 'part', 'book', 'section', 'footnote', 'footnotes', 'contents', 'index', 'preface',
  'introduction', 'introductory', 'conclusion', 'conclusions', 'summary', 'review', 'exercise', 'exercises',
  'problem', 'problems', 'question', 'questions', 'note', 'notes', 'illustration', 'illustrations', 'appendix',
  'glossary', 'bibliography', 'plate', 'plates', 'figure', 'figures', 'general', 'survey', 'remarks', 'observations',
  'continued', 'miscellaneous', 'references', 'sources', 'list', 'table', 'tables', 'lesson', 'lessons', 'study',
  'studies', 'outline', 'outlines', 'topics', 'synopsis', 'epilogue', 'prologue', 'foreword', 'afterword',
]);
const LINK_WORDS = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'its', 'their', 'some', 'other', 'further', 'more', 'few', 'how']);
/** A heading that continues its parent's subject. */
const CONTINUES_PARENT = /^(?:in|on|at|during|from|of|for|with|under|before|after|about|by|to|towards?|since|until)\s/i;
/** Citations, figure captions, numbered parts and shouted names: not a topic to ask about. */
const NOT_A_TOPIC = /[,;_"“”()[\]\d]|^[A-Z]{3,}\b/;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Sentence case for a Title Case heading. A word keeps its capital only when the passage capitalises it in
 * mid-sentence, as a name ("the Elizabethan ruff"); "Iodine" and "Mucilage" become lower case. Acronyms stay.
 */
function caseLike(text: string, sample: string): string {
  return text
    .split(/\s+/)
    .map((w) => {
      const lower = w.toLowerCase();
      if (lower === w || /^[A-Z]{2,}$/.test(w)) return w;
      const named = !!sample && new RegExp(`\\p{Ll}[,;]?\\s+${escapeRe(w)}(?![\\p{L}])`, 'u').test(sample);
      return named ? w : lower;
    })
    .join(' ');
}

/** Whether a heading names a subject one could ask about. */
function namesTopic(heading: string): boolean {
  if (NOT_A_TOPIC.test(heading)) return false;
  const meaningful = (heading.toLowerCase().match(/[\p{L}']+/gu) ?? []).filter((w) => !LINK_WORDS.has(w));
  // Long chapter titles ("Cousin Ann tells how silk is made into cloth") read badly as questions.
  return meaningful.length > 0 && meaningful.length <= 4 && !meaningful.every((w) => GENERIC.has(w) || /^[ivxlc]+$/.test(w));
}

/** A follow-up question for a heading path ("A › B › C"), or null when the heading names no topic. */
export function headingQuestion(heading: string, sample = ''): string | null {
  const parts = heading
    .split(' › ')
    .map((p) => p.replace(/[.:;!?]+$/, '').trim())
    .filter(Boolean);
  let topic = parts.pop() ?? '';
  if (CONTINUES_PARENT.test(topic)) {
    const parent = parts.pop();
    if (!parent || CONTINUES_PARENT.test(parent) || !namesTopic(parent) || NOT_A_TOPIC.test(topic)) return null;
    topic = `${parent} ${topic.charAt(0).toLowerCase()}${topic.slice(1)}`;
  }
  if (topic.length < 3 || topic.length > 40 || !namesTopic(topic)) return null;
  const how = /^how\s+to\s+(.+)$/i.exec(topic);
  if (how) return `How do I ${caseLike(how[1]!, sample)}?`;
  return `Tell me about ${caseLike(topic, sample)}`;
}
