/**
 * Accuracy is measured, never claimed. Runs every eval question through the real pipeline over the
 * built-in library and reports, per stage: recall@5, MRR@10 and the split of correct / correctly
 * not found / wrong / missed, with thresholds calibrated on this set.
 *
 * Usage: pnpm eval [--json eval/results/run.json] [--write-thresholds]
 *   --write-thresholds  saves the calibrated thresholds to eval/thresholds.json (the API reads them at start)
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answerQuestion, DEFAULT_FOCUS_TOP, DEFAULT_FOCUS_WINDOWS, DEFAULT_RERANK_TOP, DEFAULT_THRESHOLDS, type EngineResult, type Scored, type Thresholds } from '@sutra/engine';
import { config, REPO_ROOT } from '../config';
import { createContext } from '../context';
import { addLibraryToBot } from '../services/library';
import { loadScope } from '../services/scope';

interface Q {
  id: string;
  kind: 'answerable' | 'unanswerable';
  question: string;
  book: string | null;
  category: string | null;
  passage: string | null;
  answer: string | null;
}

const args = process.argv.slice(2);
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : null;
const writeThresholds = args.includes('--write-thresholds');
const flag = (name: string) => (args.includes(name) ? Number(args[args.indexOf(name) + 1]) : undefined);
const rerankTop = flag('--rerank-top');
const focusTop = flag('--focus-top');

const ctx = await createContext({ role: 'cli', models: ['embed', 'rerank', 'qa'], threads: config.apiThreads, poolSize: 4 });
const { sql } = ctx;

// A private evaluation workspace with one bot that includes the whole library.
async function evalBot(): Promise<string> {
  const [ws] = await sql<{ id: string }[]>`SELECT id FROM workspaces WHERE name = '__eval__' LIMIT 1`;
  let wsId = ws?.id;
  if (!wsId) {
    wsId = (await sql<{ id: string }[]>`INSERT INTO workspaces (name) VALUES ('__eval__') RETURNING id`)[0]!.id;
  }
  const [bot] = await sql<{ id: string }[]>`SELECT id FROM bots WHERE workspace_id = ${wsId} LIMIT 1`;
  if (bot) return bot.id;
  const id = (
    await sql<{ id: string }[]>`
      INSERT INTO bots (workspace_id, name, slug, publishable_key) VALUES (${wsId}, 'Eval', ${'eval-' + wsId.slice(0, 8)}, ${'pk_eval_' + wsId.replace(/-/g, '')}) RETURNING id`
  )[0]!.id;
  await addLibraryToBot(sql, ctx.store, id);
  return id;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/_/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** A chunk answers a question when it contains the gold passage, or a solid half of it (passage split across chunks). */
function matches(chunkText: string, passage: string): boolean {
  const c = ' ' + norm(chunkText) + ' ';
  const p = norm(passage);
  if (c.includes(' ' + p + ' ')) return true;
  const w = p.split(' ');
  if (w.length >= 10) {
    const half = Math.ceil(w.length * 0.55);
    if (c.includes(' ' + w.slice(0, half).join(' ') + ' ') || c.includes(' ' + w.slice(w.length - half).join(' ') + ' ')) return true;
  }
  return false;
}

const botId = await evalBot();
const loaded = await loadScope(sql, botId);
if (!loaded || loaded.scope.fileIds.length < 6) {
  console.error(`library not ready: ${loaded?.scope.fileIds.length ?? 0} files searchable. Let the worker finish reading first.`);
  process.exit(1);
}
const notReady = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM files WHERE workspace_id IS NULL AND status <> 'ready'`;
if ((notReady[0]?.n ?? 0) > 0) {
  console.error('library still being read; wait for the worker.');
  process.exit(1);
}
const scope = loaded.scope;
const questions = JSON.parse(readFileSync(join(REPO_ROOT, 'eval/questions.json'), 'utf8')) as Q[];
const chunkText = new Map<number, string>();
async function texts(ids: number[]): Promise<void> {
  const need = ids.filter((id) => !chunkText.has(id));
  if (!need.length) return;
  const rows = await sql<{ id: number; text: string }[]>`SELECT id, text FROM chunks WHERE id = ANY(${need}::bigint[])`;
  for (const r of rows) chunkText.set(r.id, r.text);
}

interface Run {
  q: Q;
  res: EngineResult;
  ms: number;
}
const runs: Run[] = [];
for (const q of questions) {
  const t = performance.now();
  // Force "partly sure" so the pipeline pinpoints and shows the top 3; decisions are re-made below per stage.
  const res = await answerQuestion(ctx, scope, {
    question: q.question,
    stages: { faq: false, keyword: true, vector: true, rerank: true, pinpoint: true },
    thresholds: { ...DEFAULT_THRESHOLDS, rerankSure: 999, rerankPartial: -999, spanMin: 0 },
    ...(rerankTop !== undefined ? { rerankTop } : {}),
    ...(focusTop !== undefined ? { focusTop } : {}),
  });
  const ms = performance.now() - t;
  await texts([...res.ranked.keyword, ...res.ranked.fused, ...res.ranked.reranked, ...res.ranked.rerankedChunks].slice(0, 260).map((s) => s.id));
  runs.push({ q, res, ms });
  process.stdout.write('.');
}
process.stdout.write('\n');

type Stage = 'keyword' | 'merged' | 'rerank' | 'focus' | 'pinpoint';
const STAGES: Stage[] = ['keyword', 'merged', 'rerank', 'focus', 'pinpoint'];
const LABEL: Record<Stage, string> = {
  keyword: 'Keyword only (Postgres FTS)',
  merged: 'Merged (keyword + vector, RRF k=60)',
  rerank: `+ Re-ranking whole passages, top ${rerankTop ?? DEFAULT_RERANK_TOP} (cross-encoder)`,
  focus: `+ Re-ranking sentence windows of the top ${focusTop ?? DEFAULT_FOCUS_TOP} (cross-encoder)`,
  pinpoint: '+ Pinpointing: judged on the shown excerpt (extractive QA)',
};

function list(r: Run, s: Stage): Scored[] {
  if (s === 'keyword') return r.res.ranked.keyword;
  if (s === 'merged') return r.res.ranked.fused;
  if (s === 'rerank') return r.res.ranked.rerankedChunks.length ? r.res.ranked.rerankedChunks : r.res.ranked.fused;
  return r.res.ranked.reranked.length ? r.res.ranked.reranked : r.res.ranked.fused;
}

function rankOfGold(r: Run, s: Stage): number | null {
  if (!r.q.passage) return null;
  const l = list(r, s);
  for (let i = 0; i < l.length; i++) if (matches(chunkText.get(l[i]!.id) ?? '', r.q.passage)) return i + 1;
  return null;
}

/** For the short excerpt: the gold answer phrase is shown (the excerpt is shorter than the passage). */
function matchesLoose(excerpt: string, passage: string, answer: string | null): boolean {
  if (matches(excerpt, passage)) return true;
  const e = ' ' + norm(excerpt) + ' ';
  if (answer && norm(answer).split(' ').length >= 2 && e.includes(' ' + norm(answer) + ' ')) return true;
  const pw = norm(passage).split(' ').filter((w) => w.length > 3);
  const hits = pw.filter((w) => e.includes(' ' + w + ' ')).length;
  return hits / Math.max(1, pw.length) >= 0.7;
}

/** Facts per run and stage, computed once so calibration is fast. */
interface Facts {
  top: number;
  hasSecond: boolean;
  gold1: boolean;
  gold3: boolean;
  span: number | null;
}
const facts = new Map<Run, Record<Stage, Facts>>();
for (const r of runs) {
  const f = {} as Record<Stage, Facts>;
  for (const s of STAGES) {
    const l = list(r, s);
    const top = l[0]?.score ?? -Infinity;
    let gold1 = false;
    let gold3 = false;
    if (r.q.passage) {
      if (s === 'pinpoint') {
        const ex = r.res.cards.map((c) => c.text);
        gold1 = !!ex[0] && matchesLoose(ex[0], r.q.passage, r.q.answer);
        gold3 = ex.slice(0, 3).some((e) => matchesLoose(e, r.q.passage!, r.q.answer));
      } else {
        gold1 = !!l[0] && matches(chunkText.get(l[0].id) ?? '', r.q.passage);
        gold3 = l.slice(0, 3).some((x) => matches(chunkText.get(x.id) ?? '', r.q.passage!));
      }
    }
    f[s] = { top, hasSecond: l.length > 1, gold1, gold3, span: r.res.cards[0]?.spanScore ?? null };
  }
  facts.set(r, f);
}

type Verdict = 'correct' | 'notFound' | 'wrong' | 'missed';
function decide(r: Run, s: Stage, sure: number, partial: number, spanMin: number): Verdict {
  const f = facts.get(r)![s];
  let conf: 'sure' | 'partial' | 'none' = f.top >= sure ? 'sure' : f.top >= partial ? 'partial' : 'none';
  if (s === 'pinpoint' && conf === 'sure' && f.span !== null && f.span < spanMin && f.hasSecond) conf = 'partial';
  if (conf === 'none') return r.q.kind === 'unanswerable' ? 'notFound' : 'missed';
  if (r.q.kind === 'unanswerable') return 'wrong';
  return (conf === 'sure' ? f.gold1 : f.gold3) ? 'correct' : 'wrong';
}

interface Outcome {
  correct: number;
  notFound: number;
  wrong: number;
  missed: number;
}
function tally(s: Stage, sure: number, partial: number, spanMin: number): Outcome {
  const o: Outcome = { correct: 0, notFound: 0, wrong: 0, missed: 0 };
  for (const r of runs) o[decide(r, s, sure, partial, spanMin)]++;
  return o;
}

/** Wrong answers cost more than an honest "I could not find that". */
const utility = (o: Outcome) => o.correct + o.notFound - 2 * o.wrong - 0.5 * o.missed;

function tallyOn(subset: Run[], s: Stage, sure: number, partial: number, spanMin: number): Outcome {
  const o: Outcome = { correct: 0, notFound: 0, wrong: 0, missed: 0 };
  for (const r of subset) o[decide(r, s, sure, partial, spanMin)]++;
  return o;
}

function calibrate(s: Stage, subset: Run[] = runs): { sure: number; partial: number; spanMin: number; o: Outcome } {
  const scores = [...new Set(subset.map((r) => facts.get(r)![s].top).filter((x) => Number.isFinite(x)))].sort((a, b) => a - b);
  const step = Math.max(1, Math.ceil(scores.length / 150));
  const grid = scores.filter((_, i) => i % step === 0);
  grid.push(Infinity);
  const spans = s === 'pinpoint' ? [0, 0.01, 0.02, 0.05, 0.1, 0.2] : [0];
  let best = { sure: Infinity, partial: Infinity, spanMin: 0, o: tallyOn(subset, s, Infinity, Infinity, 0) };
  for (const spanMin of spans)
    for (const partial of grid)
      for (const sure of grid) {
        if (sure < partial) continue;
        const o = tallyOn(subset, s, sure, partial, spanMin);
        if (utility(o) > utility(best.o)) best = { sure, partial, spanMin, o };
      }
  return best;
}

const rows: string[] = [];
const report: Record<string, unknown> = {};
const answerable = runs.filter((r) => r.q.kind === 'answerable');
for (const s of STAGES) {
  if (s === 'rerank' && (rerankTop ?? DEFAULT_RERANK_TOP) === 0) continue;
  if (s === 'focus' && (focusTop ?? DEFAULT_FOCUS_TOP) === 0) continue;
  const ranks = answerable.map((r) => rankOfGold(r, s));
  const recall5 = ranks.filter((k) => k !== null && k <= 5).length / answerable.length;
  const mrr = ranks.reduce<number>((a, k) => a + (k !== null && k <= 10 ? 1 / k : 0), 0) / answerable.length;
  const cal = calibrate(s);
  const acc = (cal.o.correct + cal.o.notFound) / runs.length;
  report[s] = { recall5, mrr, thresholds: { sure: cal.sure, partial: cal.partial, spanMin: cal.spanMin }, outcome: cal.o, accuracy: acc };
  rows.push(
    `| ${LABEL[s]} | ${(recall5 * 100).toFixed(1)}% | ${mrr.toFixed(3)} | ${cal.o.correct} | ${cal.o.notFound} | ${cal.o.wrong} | ${cal.o.missed} | ${(acc * 100).toFixed(1)}% | ${cal.sure.toFixed(3)} / ${cal.partial.toFixed(3)} |`,
  );
}
const lat = runs.map((r) => r.ms).sort((a, b) => a - b);
const p = (x: number) => lat[Math.min(lat.length - 1, Math.floor(x * lat.length))]!.toFixed(0);
const header = [
  `Eval: ${runs.length} questions (${answerable.length} answerable, ${runs.length - answerable.length} with no answer in the library), vectors=${process.env.SUTRA_VECTOR_COLUMN ?? 'embedding'}, rerankTop=${rerankTop ?? DEFAULT_RERANK_TOP}, focusTop=${focusTop ?? DEFAULT_FOCUS_TOP}, focusWindows=${DEFAULT_FOCUS_WINDOWS || 'all'}`,
  '',
  '| Stage | Recall@5 | MRR@10 | Correct | Correctly not found | Wrong | Missed | Accuracy | Thresholds (sure / partial) |',
  '|---|---|---|---|---|---|---|---|---|',
  ...rows,
  '',
  `Single-question latency (sequential, full pipeline): p50 ${p(0.5)} ms, p95 ${p(0.95)} ms`,
];
console.log(header.join('\n'));
const pin = report.pinpoint as { thresholds: { sure: number; partial: number; spanMin: number } };
console.log(`Calibrated final-stage thresholds: rerankSure=${pin.thresholds.sure.toFixed(3)} rerankPartial=${pin.thresholds.partial.toFixed(3)} spanMin=${pin.thresholds.spanMin}`);
// Honest check: thresholds chosen on one half of the questions, scored on the other half (and swapped).
const foldA = runs.filter((_, i) => i % 2 === 0);
const foldB = runs.filter((_, i) => i % 2 === 1);
const cv: Outcome = { correct: 0, notFound: 0, wrong: 0, missed: 0 };
for (const [train, test] of [[foldA, foldB], [foldB, foldA]] as const) {
  const c = calibrate('pinpoint', train);
  const o = tallyOn(test, 'pinpoint', c.sure, c.partial, c.spanMin);
  for (const k of Object.keys(cv) as (keyof Outcome)[]) cv[k] += o[k];
}
const kwCv: Outcome = { correct: 0, notFound: 0, wrong: 0, missed: 0 };
for (const [train, test] of [[foldA, foldB], [foldB, foldA]] as const) {
  const c = calibrate('keyword', train);
  const o = tallyOn(test, 'keyword', c.sure, c.partial, 0);
  for (const k of Object.keys(kwCv) as (keyof Outcome)[]) kwCv[k] += o[k];
}
const cvLine = (name: string, o: Outcome) =>
  `${name}: correct ${o.correct}, correctly not found ${o.notFound}, wrong ${o.wrong}, missed ${o.missed}, accuracy ${(((o.correct + o.notFound) / runs.length) * 100).toFixed(1)}%`;
console.log(`\n2-fold cross-validated (thresholds picked on one half, scored on the other):`);
console.log(`  ${cvLine('Keyword only', kwCv)}`);
console.log(`  ${cvLine('Full pipeline', cv)}`);
report.crossValidated = { keyword: kwCv, full: cv };
// What the API does with this configuration: the stored thresholds (eval/thresholds.json), not ones fitted to this run.
try {
  const stored = JSON.parse(readFileSync(join(REPO_ROOT, 'eval/thresholds.json'), 'utf8')) as Partial<Thresholds>;
  if (stored.rerankSure !== undefined && stored.rerankPartial !== undefined) {
    const o = tally('pinpoint', stored.rerankSure, stored.rerankPartial, stored.spanMin ?? 0);
    console.log(`\nWith the stored thresholds (eval/thresholds.json, as the API answers):`);
    console.log(`  ${cvLine('Full pipeline', o)}`);
    report.storedThresholds = o;
  }
} catch {
  // No stored thresholds yet.
}
if (writeThresholds) {
  const kw = report.keyword as { thresholds: { sure: number; partial: number } };
  const mg = report.merged as { thresholds: { sure: number; partial: number } };
  // "Never" is written as a large number (JSON has no Infinity).
  const fin = (x: number, d: number) => (Number.isFinite(x) ? Number(x.toFixed(4)) : x === Infinity ? 999 : d);
  const out: Partial<Thresholds> = {
    rerankSure: fin(pin.thresholds.sure, DEFAULT_THRESHOLDS.rerankSure),
    rerankPartial: fin(pin.thresholds.partial, DEFAULT_THRESHOLDS.rerankPartial),
    spanMin: pin.thresholds.spanMin,
    fusedSure: fin(mg.thresholds.sure, DEFAULT_THRESHOLDS.fusedSure),
    fusedPartial: fin(mg.thresholds.partial, DEFAULT_THRESHOLDS.fusedPartial),
    keywordSure: fin(kw.thresholds.sure, DEFAULT_THRESHOLDS.keywordSure),
    keywordPartial: fin(kw.thresholds.partial, DEFAULT_THRESHOLDS.keywordPartial),
  };
  writeFileSync(join(REPO_ROOT, 'eval/thresholds.json'), JSON.stringify(out, null, 2) + '\n');
  console.log('Wrote eval/thresholds.json');
}
const misses = runs.filter((r) => !['correct', 'notFound'].includes(decide(r, 'pinpoint', pin.thresholds.sure, pin.thresholds.partial, pin.thresholds.spanMin)));
console.log(`\nNot correct at the final stage (${misses.length}): ${misses.map((r) => r.q.id).join(', ')}`);
if (jsonOut) {
  mkdirSync(join(REPO_ROOT, 'eval/results'), { recursive: true });
  writeFileSync(join(REPO_ROOT, jsonOut), JSON.stringify({ report, at: new Date().toISOString(), runs: runs.map((r) => ({ id: r.q.id, kind: r.q.kind, top: r.res.ranked.reranked[0]?.score ?? null, ms: Math.round(r.ms), timings: Object.fromEntries(Object.entries(r.res.timings).map(([k, v]) => [k, Math.round(v)])), verdict: decide(r, 'pinpoint', pin.thresholds.sure, pin.thresholds.partial, pin.thresholds.spanMin), ranks: Object.fromEntries(STAGES.slice(0, 4).map((s) => [s, rankOfGold(r, s)])), card: r.res.cards[0]?.text ?? null })) }, null, 2));
}
await sql.end();
await ctx.models.dispose();
// Exit by letting the event loop drain: process.exit() makes onnxruntime abort on macOS.
setTimeout(() => process.exit(0), 5000).unref();
