'use client';
import type { AskResponse, AskTrace, TraceStepName } from '@sutra/shared';
import { Check, Minus } from 'lucide-react';
import { Badge, Card, CardHeader } from '@/components/ui/card';

/** "Why this answer?": every step the engine took, the passages it weighed and where the score landed. */

const STEP: Record<TraceStepName, { label: string; what: string }> = {
  cache: { label: 'Answer cache', what: 'A recent identical question is answered from memory.' },
  faq: { label: 'FAQs and taught answers', what: 'Your own question-and-answer pairs are checked first.' },
  keyword: { label: 'Keyword search', what: 'Finds passages that share the question’s words.' },
  vector: { label: 'Meaning search', what: 'Finds passages that mean the same thing in other words.' },
  fusion: { label: 'Merging both lists', what: 'Combines the two searches into one ranking.' },
  rerank: { label: 'Re-ranking passages', what: 'A second model reads each passage against the question.' },
  focus: { label: 'Re-ranking sentence windows', what: 'Reads short windows of sentences and keeps the best one.' },
  pinpoint: { label: 'Pinpointing the answer', what: 'Marks the exact words that answer the question.' },
};

function Bar({ value, label }: { value: number; label: string }) {
  return (
    <span className="flex items-center gap-2" title={label}>
      <span className="h-1.5 w-full min-w-10 overflow-hidden rounded-full bg-surface-2">
        <span className="block h-full origin-left rounded-full bg-accent" style={{ transform: `scaleX(${Math.max(0.03, Math.min(1, value))})` }} />
      </span>
    </span>
  );
}

function ConfidenceScale({ trace, verdict }: { trace: AskTrace; verdict: AskResponse['confidence'] }) {
  const { sure, partial } = trace.thresholds;
  const top = trace.topScore;
  if (top === null) {
    return <p className="text-sm text-muted">No passage was scored for this question: it was answered before the document search, or nothing matched at all.</p>;
  }
  const sureReachable = Number.isFinite(sure) && sure < 900;
  const lo = Math.min(partial, top) - Math.max(1, Math.abs(partial) * 0.25);
  const hi = Math.max(sureReachable ? sure : partial, top) + Math.max(1, Math.abs(sureReachable ? sure : partial) * 0.2);
  const pos = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  const fmt = (v: number) => (Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));
  return (
    <div>
      <div className="relative mt-8 h-3">
        <div className="absolute inset-0 overflow-hidden rounded-full">
          <div className="absolute inset-y-0 left-0 bg-surface-2" style={{ width: pos(partial) }} />
          <div className="absolute inset-y-0 bg-accent/30" style={{ left: pos(partial), width: sureReachable ? `calc(${pos(sure)} - ${pos(partial)})` : `calc(100% - ${pos(partial)})` }} />
          {sureReachable && <div className="absolute inset-y-0 right-0 bg-accent/70" style={{ left: pos(sure) }} />}
        </div>
        {[
          { v: partial, label: 'Partly sure from' },
          ...(sureReachable ? [{ v: sure, label: 'Sure from' }] : []),
        ].map((m) => {
          const at = (m.v - lo) / (hi - lo);
          const align = at < 0.2 ? 'translate-x-0 text-left' : at > 0.8 ? '-translate-x-full text-right' : '-translate-x-1/2 text-center';
          return (
          <div key={m.label} className={`absolute -top-7 ${align}`} style={{ left: pos(m.v) }}>
            <p className="whitespace-nowrap text-2xs font-semibold text-faint">
              {m.label} {fmt(m.v)}
            </p>
          </div>
          );
        })}
        <div className="absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-surface bg-text shadow" style={{ left: pos(top) }} aria-hidden="true" />
      </div>
      <p className="mt-4 text-sm text-muted">
        Best passage scored <strong className="tabular-nums text-text">{fmt(top)}</strong>, so the verdict is <strong className="text-text">{verdict === 'sure' ? 'sure' : verdict === 'partial' ? 'partly sure' : 'not found'}</strong>.
        {!sureReachable && ' At this stage the engine never claims to be sure; it needs the re-ranking model for that.'} The cut-offs were measured on the evaluation set, not guessed.
      </p>
    </div>
  );
}

export function TracePanel({ res }: { res: AskResponse }) {
  const t = res.trace;
  if (!t) return null;
  const fusedMax = Math.max(1e-9, ...t.passages.map((p) => p.fused));
  const reranks = t.passages.map((p) => p.rerank).filter((v): v is number => v !== null);
  const rMin = Math.min(...reranks);
  const rMax = Math.max(...reranks);
  const rNorm = (v: number) => (rMax - rMin < 1e-9 ? 1 : (v - rMin) / (rMax - rMin));
  return (
    <div className="flex flex-col gap-4">
      <Card className="p-5">
        <CardHeader title="How the question was read" description="Clean-up happens before any search." />
        <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-[160px_1fr]">
          <dt className="text-faint">Normalised</dt>
          <dd className="font-mono text-[13px] text-text">{t.normalized || '—'}</dd>
          <dt className="text-faint">Spelling</dt>
          <dd className="text-text">{t.corrected ? <>Corrected to <span className="font-mono text-[13px]">{t.corrected}</span></> : <span className="text-muted">No corrections needed</span>}</dd>
          <dt className="text-faint">Same-meaning words</dt>
          <dd className="flex flex-wrap gap-1.5">
            {t.expanded.length ? (
              t.expanded.map((w) => (
                <span key={w} className="rounded-md bg-surface-2 px-2 py-0.5 font-mono text-xs text-text">
                  {w}
                </span>
              ))
            ) : (
              <span className="text-muted">None added</span>
            )}
          </dd>
          <dt className="text-faint">Follow-up</dt>
          <dd className="text-text">{t.followUpOf ? <>Read together with “{t.followUpOf}”</> : <span className="text-muted">Asked on its own</span>}</dd>
        </dl>
      </Card>

      <Card className="p-5">
        <CardHeader title="Steps" description="In order, with the time each took." />
        <ol className="relative mt-4 flex flex-col gap-0">
          {t.steps.map((s, i) => (
            <li key={`${s.name}-${i}`} className="relative flex gap-3 pb-4 last:pb-0">
              {i < t.steps.length - 1 && <span aria-hidden="true" className="absolute left-[11px] top-6 bottom-0 border-l border-dashed border-line-strong" />}
              <span className={`relative z-10 mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${s.fired ? 'bg-accent text-on-accent' : 'border border-line-strong bg-surface text-faint'}`} aria-hidden="true">
                {s.fired ? <Check size={13} strokeWidth={3} /> : <Minus size={13} />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <p className={`text-sm font-semibold ${s.fired ? 'text-text' : 'text-muted'}`}>{STEP[s.name]?.label ?? s.name}</p>
                  <span className="text-2xs tabular-nums text-faint">{s.fired ? `${s.ms < 10 ? s.ms.toFixed(1) : Math.round(s.ms)} ms` : 'skipped'}</span>
                </div>
                <p className="text-xs text-faint">{STEP[s.name]?.what}</p>
                {s.detail && <p className="mt-1 text-xs text-muted">{s.detail}</p>}
              </div>
            </li>
          ))}
        </ol>
      </Card>

      <Card className="p-5">
        <CardHeader title="Confidence" description="Where the best score landed against the measured cut-offs." />
        <ConfidenceScale trace={t} verdict={res.confidence} />
        {t.span && (
          <div className="mt-4 rounded-xl border border-line bg-elev p-4">
            <p className="text-2xs font-bold uppercase tracking-[0.12em] text-faint">Pinpointed words</p>
            <p className="mt-1.5 text-sm text-text">
              “<mark className="rounded-[3px] bg-accent/25 px-0.5 text-text">{t.span.text}</mark>”
            </p>
            <p className="mt-1 text-xs text-faint">Pinpointing score {t.span.score.toFixed(2)}. It only marks the words; it does not decide whether to answer.</p>
          </div>
        )}
      </Card>

      <Card className="p-5">
        <CardHeader title="Passages weighed" description={`${t.passages.length} candidates from both searches, best first.`} />
        {t.passages.length === 0 ? (
          <p className="mt-4 text-sm text-muted">No passages matched this question.</p>
        ) : (
          <div className="@container mt-4">
            <div className="hidden grid-cols-[28px_1fr_70px_70px_110px_110px] gap-3 border-b border-line pb-2 text-2xs font-bold uppercase tracking-[0.08em] text-faint @2xl:grid">
              <span>#</span>
              <span>Passage</span>
              <span className="text-right">Keyword</span>
              <span className="text-right">Meaning</span>
              <span>Merged</span>
              <span>Re-rank</span>
            </div>
            <ol>
              {t.passages.map((p, i) => (
                <li
                  key={p.chunkId}
                  className={`grid grid-cols-[28px_1fr] gap-x-3 gap-y-2 border-b border-line py-3 last:border-b-0 @2xl:grid-cols-[28px_1fr_70px_70px_110px_110px] @2xl:items-center ${i === 0 ? 'relative' : ''}`}
                >
                  {i === 0 && <span aria-hidden="true" className="absolute -left-5 inset-y-3 w-[3px] rounded-full bg-accent" />}
                  <span className="pt-0.5 text-xs font-bold tabular-nums text-faint">{i + 1}</span>
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-x-2 text-xs">
                      <span className="font-semibold text-text">{p.title}</span>
                      {p.heading && <span className="text-faint">› {p.heading}</span>}
                      {p.page && <span className="text-faint">· page {p.page}</span>}
                      {i === 0 && <Badge tone="accent">Top</Badge>}
                    </p>
                    <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted">{p.preview}</p>
                  </div>
                  <div className="col-start-2 grid grid-cols-2 gap-x-4 gap-y-2 text-xs @2xl:col-start-auto @2xl:contents">
                    <span className="tabular-nums text-muted @2xl:text-right">
                      <span className="text-faint @2xl:hidden">Keyword </span>
                      {p.keywordRank ? `#${p.keywordRank}` : '—'}
                    </span>
                    <span className="tabular-nums text-muted @2xl:text-right">
                      <span className="text-faint @2xl:hidden">Meaning </span>
                      {p.vectorRank ? `#${p.vectorRank}` : '—'}
                    </span>
                    <span className="col-span-2 flex items-center gap-2 @2xl:col-span-1">
                      <span className="w-14 shrink-0 text-faint @2xl:hidden">Merged</span>
                      <Bar value={p.fused / fusedMax} label={`Merged score ${p.fused.toFixed(4)}`} />
                      <span className="w-12 shrink-0 text-right tabular-nums text-muted">{p.fused.toFixed(3)}</span>
                    </span>
                    <span className="col-span-2 flex items-center gap-2 @2xl:col-span-1">
                      <span className="w-14 shrink-0 text-faint @2xl:hidden">Re-rank</span>
                      {p.rerank === null ? (
                        <span className="text-faint">not re-ranked</span>
                      ) : (
                        <>
                          <Bar value={rNorm(p.rerank)} label={`Re-rank score ${p.rerank.toFixed(2)}`} />
                          <span className="w-12 shrink-0 text-right tabular-nums text-muted">{p.rerank.toFixed(2)}</span>
                        </>
                      )}
                    </span>
                  </div>
                </li>
              ))}
            </ol>
            <p className="mt-3 text-xs text-faint">Keyword and Meaning show each passage’s rank in that search (— means that search did not find it). Bars compare passages within this question only.</p>
          </div>
        )}
      </Card>
    </div>
  );
}
