// Validates eval/questions.json against the books in library/books.
// Plain ESM, no dependencies. Usage: node eval/validate-questions.mjs
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const booksDir = join(root, 'library', 'books');

const MIN_ANSWERABLE = 66;
const MIN_UNANSWERABLE = 14;
const FIELDS = ['id', 'kind', 'question', 'book', 'category', 'passage', 'answer'];

const collapse = (s) => s.replace(/\s+/g, ' ').trim();
const wordCount = (s) => collapse(s).split(' ').filter(Boolean).length;

const failures = [];
const fail = (id, msg) => failures.push(`${id}: ${msg}`);

function loadJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    console.error(`FAIL: cannot read ${path}: ${err.message}`);
    process.exit(1);
  }
}

const questions = loadJson(join(here, 'questions.json'));
if (!Array.isArray(questions)) {
  console.error('FAIL: questions.json must be a JSON array');
  process.exit(1);
}

// book file name -> category, from the library manifest
const library = loadJson(join(root, 'library', 'library.json'));
const bookCategory = new Map(library.books.map((b) => [basename(b.file), b.category]));
const bookText = new Map();
function getBook(name) {
  if (!bookText.has(name)) {
    bookText.set(name, collapse(readFileSync(join(booksDir, name), 'utf8')));
  }
  return bookText.get(name);
}

const seenIds = new Set();
const perBook = new Map();
let answerable = 0;
let unanswerable = 0;

questions.forEach((q, i) => {
  const id = q && typeof q.id === 'string' ? q.id : `#${i}`;
  if (!q || typeof q !== 'object' || Array.isArray(q)) return fail(id, 'entry is not an object');

  const missing = FIELDS.filter((f) => !(f in q));
  if (missing.length) return fail(id, `missing field(s): ${missing.join(', ')}`);

  if (typeof q.id !== 'string' || !q.id) fail(id, 'id must be a non-empty string');
  else if (seenIds.has(q.id)) fail(id, 'duplicate id');
  else seenIds.add(q.id);

  if (typeof q.question !== 'string' || !q.question.trim()) fail(id, 'question must be a non-empty string');

  if (q.kind === 'answerable') {
    answerable++;
    if (!/^q\d{2}$/.test(id)) fail(id, 'answerable ids should look like q01');
    for (const f of ['book', 'category', 'passage', 'answer']) {
      if (typeof q[f] !== 'string' || !q[f].trim()) return fail(id, `${f} must be a non-empty string`);
    }
    const book = basename(q.book);
    if (!bookCategory.has(book)) return fail(id, `unknown book "${q.book}"`);
    perBook.set(book, (perBook.get(book) || 0) + 1);
    if (q.category !== bookCategory.get(book)) {
      fail(id, `category "${q.category}" should be "${bookCategory.get(book)}"`);
    }

    const passage = collapse(q.passage);
    const answer = collapse(q.answer);
    const pw = wordCount(passage);
    const aw = wordCount(answer);
    if (pw < 10 || pw > 45) fail(id, `passage has ${pw} words (want 10-45)`);
    if (aw < 2 || aw > 15) fail(id, `answer has ${aw} words (want 2-15)`);

    let text;
    try {
      text = getBook(book);
    } catch (err) {
      return fail(id, `cannot read book ${book}: ${err.message}`);
    }
    if (!text.includes(passage)) fail(id, `passage not found verbatim in ${book}: "${passage.slice(0, 70)}..."`);
    if (!passage.includes(answer)) fail(id, `answer not found in passage: "${answer}"`);
  } else if (q.kind === 'unanswerable') {
    unanswerable++;
    if (!/^n\d{2}$/.test(id)) fail(id, 'unanswerable ids should look like n01');
    for (const f of ['book', 'category', 'passage', 'answer']) {
      if (q[f] !== null) fail(id, `${f} must be null for an unanswerable question`);
    }
  } else {
    fail(id, `kind must be "answerable" or "unanswerable", got ${JSON.stringify(q.kind)}`);
  }
});

if (answerable < MIN_ANSWERABLE) fail('counts', `${answerable} answerable questions (need at least ${MIN_ANSWERABLE})`);
if (unanswerable < MIN_UNANSWERABLE) fail('counts', `${unanswerable} unanswerable questions (need at least ${MIN_UNANSWERABLE})`);

console.log('Answerable questions per book:');
for (const book of bookCategory.keys()) console.log(`  ${String(perBook.get(book) || 0).padStart(3)}  ${book}`);
console.log(`  ${String(unanswerable).padStart(3)}  (unanswerable)`);

if (failures.length) {
  console.log(`\n${failures.length} failure(s):`);
  for (const f of failures) console.log(`  - ${f}`);
}

const status = failures.length ? 'FAIL' : 'PASS';
console.log(
  `\n${status}: ${questions.length} questions (${answerable} answerable, ${unanswerable} unanswerable), ${failures.length} failure(s)`,
);
process.exit(failures.length ? 1 : 0);
