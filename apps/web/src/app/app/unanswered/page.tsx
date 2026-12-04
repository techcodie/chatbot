'use client';
import type { TracePassage } from '@sutra/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, GraduationCap, Mic, RotateCcw, ThumbsDown } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/dashboard/shell';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/card';
import { EmptyState, Skeleton, SkeletonRows } from '@/components/ui/empty';
import { Field, Textarea } from '@/components/ui/field';
import { Modal, Tabs } from '@/components/ui/overlay';
import { useToast } from '@/components/ui/toast';
import { api, post, timeAgo } from '@/lib/api';
import { keys, useBot } from '@/lib/bot-context';
import type { QuestionRow } from '@/lib/types';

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

export default function UnansweredPage() {
  const { bot } = useBot();
  const qc = useQueryClient();
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const [filter, setFilter] = useState<F>((params.get('filter') as F) || 'unanswered');
  const [teaching, setTeaching] = useState<QuestionRow | null>(null);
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
      if (filter !== 'all')
        toast.undo('Marked as handled', async () => {
          await post(`/api/questions/${row.id}/resolve`).catch(() => null);
          void qc.invalidateQueries({ queryKey: ['questions', bot.id] });
        });
    } catch (e) {
      void qc.invalidateQueries({ queryKey: ['questions', bot.id] });
      toast.error('Could not update', (e as Error).message);
    }
  };

  return (
    <div className="animate-rise">
      <PageHeader title="Unanswered" description="Questions your documents could not answer, and answers visitors marked as not helpful. Teach the right answer once; similar questions use it from then on." />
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
    </div>
  );
}
