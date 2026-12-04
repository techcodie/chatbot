'use client';
import type { TracePassage } from '@sutra/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, ChevronUp, GraduationCap, Mic, PenLine, RotateCcw, ThumbsDown } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { FaqEditor, type FaqValues } from '@/components/dashboard/faq-editor';
import { PageHeader } from '@/components/dashboard/shell';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/card';
import { EmptyState, Skeleton, SkeletonRows } from '@/components/ui/empty';
import { Field, Textarea } from '@/components/ui/field';
import { Modal, Tabs } from '@/components/ui/overlay';
import { useToast } from '@/components/ui/toast';
import { api, post, timeAgo } from '@/lib/api';
import { keys, useBot } from '@/lib/bot-context';
import type { Category, Gap, GapsOut, QuestionRow } from '@/lib/types';

/** "This week" on the Unanswered page; the API takes 1 to 90 days. */
const GAP_DAYS = 7;
const gapsKey = (botId: string) => ['gaps', botId, GAP_DAYS] as const;
/** Gaps listed before "Show all". */
const GAPS_SHOWN = 5;

type F = 'unanswered' | 'disliked' | 'all';

const OUTCOME: Record<string, { label: string; tone: 'success' | 'accent' | 'warning' | 'neutral' }> = {
  sure: { label: 'Answered', tone: 'success' },
  faq: { label: 'FAQ', tone: 'accent' },
  partial: { label: 'Partly sure', tone: 'warning' },
  none: { label: 'Not found', tone: 'neutral' },
};

function TeachModal({ question, onClose }: { question: QuestionRow | null; onClose: () => void }) {
  const { bot } = useBot();
  const qc = useQueryClient();
  const toast = useToast();
  const [picked, setPicked] = useState<string | null>(null);
  const [written, setWritten] = useState('');
  const [busy, setBusy] = useState(false);
  const passages = useQuery({
    queryKey: ['passages', question?.id],
    queryFn: () => api<{ question: string; passages: TracePassage[] }>(`/api/questions/${question!.id}/passages`),
    enabled: !!question,
  });
  useEffect(() => {
    setPicked(null);
    setWritten('');
  }, [question?.id]);
  const teach = async () => {
    if (!question) return;
    setBusy(true);
    try {
      await post(`/api/questions/${question.id}/teach`, written.trim() ? { answer: written.trim() } : { chunkId: picked });
      toast.success('Taught', 'This question and ones like it now get this answer first. Find it under FAQs.');
      void qc.invalidateQueries({ queryKey: ['questions', bot.id] });
      void qc.invalidateQueries({ queryKey: ['gaps', bot.id] });
      void qc.invalidateQueries({ queryKey: keys.faqs(bot.id) });
      onClose();
    } catch (e) {
      toast.error('Could not save', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const list = passages.data?.passages.slice(0, 6) ?? [];
  return (
    <Modal
      open={!!question}
      onClose={onClose}
      wide
      title="Teach the answer"
      description={question ? <>Visitors asked: <strong className="text-text">“{question.text}”</strong>. Pick the passage that answers it, or write the answer once.</> : null}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} disabled={!picked && !written.trim()} onClick={teach} icon={<GraduationCap size={16} />}>
            Use this answer
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div>
          <p className="mb-2 text-xs font-semibold text-muted">Closest passages in your documents</p>
          {passages.isLoading ? (
            <SkeletonRows rows={3} />
          ) : !list.length ? (
            <p className="rounded-lg border border-dashed border-line-strong p-4 text-sm text-muted">Nothing in your documents comes close. Write the answer below, or upload a document that covers it.</p>
          ) : (
            <div role="radiogroup" aria-label="Passages" className="flex flex-col gap-2">
              {list.map((p) => (
                <button type="button"
                  key={p.chunkId}
                  role="radio"
                  aria-checked={picked === p.chunkId}
                  onClick={() => {
                    setPicked(p.chunkId);
                    setWritten('');
                  }}
                  className={`rounded-xl border p-3 text-left transition-colors ${picked === p.chunkId ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong'}`}
                >
                  <p className="text-2xs font-semibold text-faint">
                    {p.title}
                    {p.heading ? ` › ${p.heading}` : ''}
                    {p.page ? ` · page ${p.page}` : ''}
                  </p>
                  <p className="mt-1 line-clamp-3 text-sm leading-6 text-text">{p.preview}</p>
                </button>
              ))}
            </div>
          )}
        </div>
        <Field label="Or write the answer" hint="Saved as an FAQ, so you can edit it later.">
          {(p) => (
            <Textarea
              {...p}
              rows={3}
              value={written}
              onChange={(e) => {
                setWritten(e.target.value);
                if (e.target.value) setPicked(null);
              }}
              placeholder="Yes, we rent jewellery on its own. Deposits are…"
            />
          )}
        </Field>
      </div>
    </Modal>
  );
}

function GapRow({ gap, top, onWrite }: { gap: Gap; top: boolean; onWrite: () => void }) {
  const others = gap.wordings.slice(1);
  return (
    <li className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:px-5">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span
          title={`Asked ${gap.count} ${gap.count === 1 ? 'time' : 'times'}`}
          className={`flex h-10 min-w-10 shrink-0 items-center justify-center rounded-xl px-2 font-display text-lg font-semibold tabular-nums ${top ? 'bg-accent text-on-accent' : 'bg-accent-soft text-accent-text'}`}
        >
          <span aria-hidden="true">{gap.count}</span>
          <span className="sr-only">
            Asked {gap.count} {gap.count === 1 ? 'time' : 'times'}:
          </span>
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-semibold text-text">{gap.label}</p>
          {others.length > 0 && (
            <p className="mt-0.5 line-clamp-2 break-words text-xs text-muted">
              Also asked as {others.slice(0, 2).map((w) => `“${w.text}”`).join(', ')}
              {others.length > 2 ? ` and ${others.length - 2} more` : ''}
            </p>
          )}
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-faint">
            {gap.notFound > 0 && <span>{gap.notFound} not found</span>}
            {gap.notHelpful > 0 && (
              <span className="inline-flex items-center gap-1">
                <ThumbsDown size={11} aria-hidden="true" /> {gap.notHelpful} not helpful
              </span>
            )}
            <span>Last asked {timeAgo(gap.lastAsked)}</span>
          </div>
        </div>
      </div>
      <Button size="sm" variant={top ? 'primary' : 'secondary'} icon={<PenLine size={14} />} onClick={onWrite} className="self-start sm:self-center" aria-label={`Write FAQ: ${gap.label}`}>
        Write FAQ
      </Button>
    </li>
  );
}

/** "Top gaps this week": this week's unanswered questions, grouped when they ask for the same thing. */
function TopGaps({ onWrite }: { onWrite: (gap: Gap) => void }) {
  const { bot } = useBot();
  const [all, setAll] = useState(false);
  const q = useQuery({ queryKey: gapsKey(bot.id), queryFn: () => api<GapsOut>(`/api/bots/${bot.id}/gaps?days=${GAP_DAYS}`) });
  const d = q.data;
  const gaps = d?.gaps ?? [];
  return (
    <section aria-labelledby="gaps-title" className="panel mb-6">
      <div className="flex flex-col gap-2 px-4 pt-5 sm:flex-row sm:items-end sm:justify-between sm:px-5">
        <div className="min-w-0">
          <p className="eyebrow">Knowledge gaps</p>
          <h2 id="gaps-title" className="mt-1 text-xl font-semibold">
            Top gaps this week
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">Questions from the last 7 days that found no answer, or whose answer was not helpful, grouped when they ask the same thing. One FAQ answers the whole group.</p>
        </div>
        {d && d.groups > 0 && (
          <p className="shrink-0 text-2xs text-faint">
            {d.questions} question{d.questions === 1 ? '' : 's'} in {d.groups} gap{d.groups === 1 ? '' : 's'}
          </p>
        )}
      </div>
      {q.isLoading ? (
        <div className="mt-4 flex flex-col gap-2 border-t border-line p-4 sm:px-5" role="status" aria-label="Loading gaps">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-14" />
          ))}
        </div>
      ) : q.error ? (
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line px-4 py-4 text-sm text-muted sm:px-5">
          {(q.error as Error).message}
          <Button size="sm" variant="secondary" onClick={() => q.refetch()}>
            Try again
          </Button>
        </div>
      ) : !gaps.length ? (
        <div className="mt-4 border-t border-line px-4">
          <EmptyState art="spool" title="No gaps this week" compact>
            Every question visitors asked in the last 7 days found an answer, or you have handled it already.
          </EmptyState>
        </div>
      ) : (
        <>
          {d?.method === 'wording' && <p className="px-4 pt-2 text-2xs text-faint sm:px-5">Grouped by wording for now; grouping by meaning starts once the language model has loaded.</p>}
          <ol className="mt-4 divide-y divide-line border-t border-line">
            {(all ? gaps : gaps.slice(0, GAPS_SHOWN)).map((g, i) => (
              <GapRow key={g.id} gap={g} top={i === 0} onWrite={() => onWrite(g)} />
            ))}
          </ol>
          {gaps.length > GAPS_SHOWN && (
            <div className="border-t border-line px-2 py-1.5 sm:px-3">
              <Button variant="quiet" size="sm" aria-expanded={all} icon={all ? <ChevronUp size={14} /> : <ChevronDown size={14} />} onClick={() => setAll((v) => !v)}>
                {all ? 'Show fewer' : `Show all ${gaps.length}`}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function flip(set: Set<number>, i: number, on: boolean): Set<number> {
  const next = new Set(set);
  if (on) next.add(i);
  else next.delete(i);
  return next;
}

function WordingCheck({ text, count, checked, onChange }: { text: string; count: number; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <li>
      <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5 text-sm hover:bg-surface-2">
        <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-accent" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="min-w-0 flex-1 break-words text-text">{text}</span>
        {count > 1 && <span className="shrink-0 text-2xs font-semibold leading-5 tabular-nums text-faint">×{count}</span>}
      </label>
    </li>
  );
}

/**
 * The FAQ editor for a gap: the group's wording as the question, every wording in the group ticked to be marked
 * handled, and close wordings outside it offered unticked (the grouping is strict, so some paraphrases stay apart).
 */
function GapFaqEditor({ gap, onClose }: { gap: Gap | null; onClose: () => void }) {
  const { bot } = useBot();
  const qc = useQueryClient();
  const toast = useToast();
  const cats = useQuery({ queryKey: keys.cats(bot.id), queryFn: () => api<Category[]>(`/api/bots/${bot.id}/categories`), enabled: !!gap });
  const [left, setLeft] = useState<Set<number>>(new Set());
  const [added, setAdded] = useState<Set<number>>(new Set());
  useEffect(() => {
    setLeft(new Set());
    setAdded(new Set());
  }, [gap?.id]);
  const related = gap?.related ?? [];
  const ids = gap ? [...gap.wordings.flatMap((w, i) => (left.has(i) ? [] : w.ids)), ...related.flatMap((w, i) => (added.has(i) ? w.ids : []))] : [];
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['gaps', bot.id] });
    void qc.invalidateQueries({ queryKey: ['questions', bot.id] });
    void qc.invalidateQueries({ queryKey: keys.faqs(bot.id) });
    void qc.invalidateQueries({ queryKey: ['overview', bot.id] });
  };
  const undo = async (faqId: string) => {
    try {
      await post(`/api/bots/${bot.id}/gaps/undo`, { faqId });
    } catch (e) {
      toast.error('Could not undo', (e as Error).message);
    }
    refresh();
  };
  const save = async (values: FaqValues) => {
    if (!gap) return;
    const key = gapsKey(bot.id);
    const snapshot = qc.getQueryData<GapsOut>(key);
    // The group leaves the list at once; wordings the owner left out come back with the refresh.
    qc.setQueryData<GapsOut>(key, (d) => (d ? { ...d, gaps: d.gaps.filter((g) => g.id !== gap.id) } : d));
    try {
      const res = await post<{ faqId: string; resolved: number }>(`/api/bots/${bot.id}/gaps/faq`, { ...values, questionIds: ids });
      refresh();
      toast.show({
        tone: 'success',
        title: 'FAQ added',
        description: `${res.resolved} question${res.resolved === 1 ? '' : 's'} marked as handled. Visitors who ask this now get your answer.`,
        action: { label: 'Undo', onClick: () => void undo(res.faqId) },
        duration: 12_000,
      });
    } catch (e) {
      if (snapshot) qc.setQueryData(key, snapshot);
      throw e;
    }
  };
  return (
    <FaqEditor
      open={!!gap}
      onClose={onClose}
      faq={null}
      categories={cats.data ?? []}
      initialQuestion={gap?.label}
      title="Write an FAQ for this gap"
      description={gap ? `Visitors asked this ${gap.count === 1 ? 'once' : `${gap.count} times`} this week. Write the answer once; the questions ticked below are marked as handled.` : undefined}
      submitLabel="Add FAQ"
      onSubmit={save}
      canSave={ids.length > 0}
    >
      {gap && (
        <fieldset>
          <legend className="text-xs font-semibold text-muted">Mark as handled</legend>
          <ul className="mt-1.5 max-h-44 divide-y divide-line overflow-y-auto rounded-lg border border-line">
            {gap.wordings.map((w, i) => (
              <WordingCheck key={`${i}:${w.text}`} text={w.text} count={w.count} checked={!left.has(i)} onChange={(on) => setLeft((s) => flip(s, i, !on))} />
            ))}
          </ul>
          {related.length > 0 && (
            <>
              <p className="mt-3 text-xs font-semibold text-muted">Possibly the same question</p>
              <ul className="mt-1.5 divide-y divide-line rounded-lg border border-dashed border-line-strong">
                {related.map((w, i) => (
                  <WordingCheck key={`${i}:${w.text}`} text={w.text} count={w.count} checked={added.has(i)} onChange={(on) => setAdded((s) => flip(s, i, on))} />
                ))}
              </ul>
            </>
          )}
          <p className="mt-1.5 text-xs text-faint">{related.length ? 'Untick a wording this answer does not cover, or tick a similar one it also answers.' : 'Untick a wording this answer does not cover; it stays on the list.'}</p>
        </fieldset>
      )}
    </FaqEditor>
  );
}

export default function UnansweredPage() {
  const { bot } = useBot();
  const qc = useQueryClient();
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const [filter, setFilter] = useState<F>((params.get('filter') as F) || 'unanswered');
  const [teaching, setTeaching] = useState<QuestionRow | null>(null);
  const [writing, setWriting] = useState<Gap | null>(null);
  const q = useQuery({ queryKey: keys.questions(bot.id, filter), queryFn: () => api<QuestionRow[]>(`/api/bots/${bot.id}/questions?filter=${filter}`) });
  const deepLink = params.get('q');
  useEffect(() => {
    if (!deepLink || !q.data) return;
    const row = q.data.find((r) => String(r.id) === deepLink);
    if (row) setTeaching(row);
  }, [deepLink, q.data]);

  const resolve = async (row: QuestionRow) => {
    qc.setQueryData<QuestionRow[]>(keys.questions(bot.id, filter), (d) => (filter === 'all' ? d?.map((x) => (x.id === row.id ? { ...x, resolved_at: x.resolved_at ? null : new Date().toISOString() } : x)) : d?.filter((x) => x.id !== row.id)));
    try {
      await post(`/api/questions/${row.id}/resolve`);
      void qc.invalidateQueries({ queryKey: ['questions', bot.id] });
      void qc.invalidateQueries({ queryKey: ['gaps', bot.id] });
      if (filter !== 'all')
        toast.undo('Marked as handled', async () => {
          await post(`/api/questions/${row.id}/resolve`).catch(() => null);
          void qc.invalidateQueries({ queryKey: ['questions', bot.id] });
          void qc.invalidateQueries({ queryKey: ['gaps', bot.id] });
        });
    } catch (e) {
      void qc.invalidateQueries({ queryKey: ['questions', bot.id] });
      toast.error('Could not update', (e as Error).message);
    }
  };

  return (
    <div className="animate-rise">
      <PageHeader title="Unanswered" description="Questions your documents could not answer, and answers visitors marked as not helpful. Teach the right answer once; similar questions use it from then on." />
      <TopGaps onWrite={setWriting} />
      <div className="mb-4 overflow-x-auto">
        <Tabs
          label="Which questions"
          value={filter}
          onChange={(v) => {
            setFilter(v);
            router.replace(`/app/unanswered?filter=${v}`);
          }}
          tabs={[
            { id: 'unanswered', label: 'Not found' },
            { id: 'disliked', label: 'Not helpful' },
            { id: 'all', label: 'All questions' },
          ]}
        />
      </div>
      {q.isLoading ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      ) : q.error ? (
        <div className="panel p-6 text-center text-sm text-muted">
          {(q.error as Error).message}{' '}
          <Button size="sm" variant="secondary" onClick={() => q.refetch()}>
            Try again
          </Button>
        </div>
      ) : !q.data?.length ? (
        <div className="panel p-2">
          <EmptyState art="dress" title={filter === 'all' ? 'No questions yet' : 'Nothing waiting'} compact>
            {filter === 'unanswered' ? 'Every question so far found an answer in your documents or FAQs.' : filter === 'disliked' ? 'No visitor has marked an answer as not helpful.' : 'Questions visitors ask will be listed here.'}
          </EmptyState>
        </div>
      ) : (
        <ul className="panel divide-y divide-line">
          {q.data.map((row) => {
            const o = OUTCOME[row.outcome] ?? OUTCOME.none!;
            return (
              <li key={row.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-text">{row.text}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-2xs text-faint">
                    <Badge tone={o.tone}>{o.label}</Badge>
                    {row.feedback === -1 && (
                      <Badge tone="warning">
                        <ThumbsDown size={11} aria-hidden="true" /> Not helpful
                      </Badge>
                    )}
                    {row.via === 'voice' && (
                      <span className="inline-flex items-center gap-1">
                        <Mic size={12} aria-hidden="true" /> Spoken
                      </span>
                    )}
                    <span>
                      Asked {row.times > 1 ? `${row.times} times, last ` : ''}
                      {timeAgo(row.created_at)}
                    </span>
                    {row.resolved_at && <span className="text-success">Handled</span>}
                  </div>
                </div>
                <div className="flex shrink-0 gap-2">
                  <Button size="sm" icon={<GraduationCap size={14} />} onClick={() => setTeaching(row)}>
                    Teach
                  </Button>
                  <Button size="sm" variant="secondary" icon={row.resolved_at ? <RotateCcw size={14} /> : <Check size={14} />} onClick={() => resolve(row)}>
                    {row.resolved_at ? 'Reopen' : 'Handled'}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <TeachModal question={teaching} onClose={() => setTeaching(null)} />
      <GapFaqEditor gap={writing} onClose={() => setWriting(null)} />
    </div>
  );
}
