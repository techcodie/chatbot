'use client';
import { useQuery } from '@tanstack/react-query';
import type { AskResponse } from '@sutra/shared';
import { CornerDownLeft, FlaskConical, RotateCcw } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AnswerPreview } from '@/components/dashboard/playground-answer';
import { TracePanel } from '@/components/dashboard/playground-trace';
import { PageHeader } from '@/components/dashboard/shell';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState, Skeleton } from '@/components/ui/empty';
import { Select, Switch } from '@/components/ui/field';
import { Stitching } from '@/components/ui/stitch';
import { api, post } from '@/lib/api';
import { keys, useBot } from '@/lib/bot-context';
import type { Category } from '@/lib/types';

export default function PlaygroundPage() {
  const { bot } = useBot();
  const params = useSearchParams();
  const router = useRouter();
  const [question, setQuestion] = useState(params.get('q') ?? '');
  const [categoryId, setCategoryId] = useState('');
  const [followUp, setFollowUp] = useState(false);
  const [res, setRes] = useState<AskResponse | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const [previous, setPrevious] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoAsked = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const cats = useQuery({ queryKey: keys.cats(bot.id), queryFn: () => api<Category[]>(`/api/bots/${bot.id}/categories`) });

  const ask = useCallback(
    async (q: string, opts: { asFollowUp?: boolean } = {}) => {
      const text = q.trim();
      if (!text) return;
      setQuestion(text);
      setBusy(true);
      setError(null);
      try {
        const prev = opts.asFollowUp && asked ? { question: asked, categoryId: categoryId || null } : null;
        const r = await post<AskResponse>(`/api/bots/${bot.id}/ask`, { question: text, categoryId: categoryId || null, via: 'text', previous: prev });
        setPrevious(asked);
        setAsked(text);
        setRes(r);
        setFollowUp(false);
        router.replace(`/app/playground?q=${encodeURIComponent(text)}`, { scroll: false });
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [asked, bot.id, categoryId, router],
  );

  useEffect(() => {
    const q = params.get('q');
    if (q && !autoAsked.current) {
      autoAsked.current = true;
      void ask(q);
    }
    // Only on first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const examples = (bot.settings.suggestions.length ? bot.settings.suggestions : ['What are your opening hours?', 'How much does it cost?', 'How do I get in touch?']).slice(0, 3);

  return (
    <div className="animate-rise">
      <PageHeader
        eyebrow="Playground"
        title="Why this answer?"
        description="Ask the way a visitor would. You get the same answer they would, then every step behind it. Questions asked here are kept out of your numbers."
      />

      <Card className="p-4 sm:p-5">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void ask(question, { asFollowUp: followUp });
          }}
        >
          <div className="flex flex-col gap-3 sm:flex-row">
            <label htmlFor="pg-question" className="sr-only">
              Question
            </label>
            <input
              id="pg-question"
              ref={inputRef}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              maxLength={500}
              placeholder="Ask anything your visitors might ask…"
              className="h-12 min-w-0 flex-1 rounded-xl border border-line-strong bg-elev px-4 text-base text-text placeholder:text-faint focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
            />
            <Button type="submit" size="lg" loading={busy} disabled={!question.trim()} icon={<CornerDownLeft size={16} aria-hidden="true" />}>
              Ask
            </Button>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <label htmlFor="pg-cat" className="text-xs font-semibold text-muted">
                Search in
              </label>
              <div className="w-52">
                <Select id="pg-cat" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                  <option value="">All documents</option>
                  {(cats.data ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
            {asked && (
              <div className="sm:max-w-sm">
                <Switch checked={followUp} onChange={setFollowUp} label="Ask as a follow-up" description={`Read together with “${asked.length > 48 ? `${asked.slice(0, 48)}…` : asked}”`} />
              </div>
            )}
          </div>
        </form>
      </Card>

      {error && (
        <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm" role="alert">
          <span>{error}</span>
          <Button size="sm" variant="secondary" icon={<RotateCcw size={14} aria-hidden="true" />} onClick={() => void ask(question)}>
            Try again
          </Button>
        </div>
      )}

      {busy && !res && (
        <div className="mt-6 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
          <Card className="flex items-center justify-center p-10">
            <Stitching size="lg" label="Searching your documents" />
          </Card>
          <div className="flex flex-col gap-4">
            <Skeleton className="h-40" />
            <Skeleton className="h-64" />
          </div>
        </div>
      )}

      {!busy && !res && !error && (
        <Card className="mt-6 p-2">
          <EmptyState
            art="needle"
            title="Ask your first question"
            action={
              <div className="flex flex-wrap justify-center gap-2">
                {examples.map((q) => (
                  <button type="button" key={q} onClick={() => void ask(q)} className="rounded-full border border-line-strong px-3 py-1.5 text-xs font-semibold text-text hover:border-accent/60 hover:bg-accent-soft">
                    {q}
                  </button>
                ))}
              </div>
            }
          >
            You will see the answer a visitor gets, with the passage it came from, and each step the engine took to choose it.
          </EmptyState>
        </Card>
      )}

      {res && (
        <div className={`mt-6 grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] ${busy ? 'opacity-60 transition-opacity' : ''}`} aria-busy={busy}>
          <div className="min-w-0 lg:sticky lg:top-24">
            <Card className="p-5">
              <div className="mb-4 flex items-center gap-2">
                <FlaskConical size={16} className="text-accent-text" aria-hidden="true" />
                <h2 className="text-lg font-semibold">What the visitor sees</h2>
              </div>
              <p className="mb-4 ml-auto w-fit max-w-[85%] rounded-2xl rounded-tr-md bg-accent px-4 py-2.5 text-sm font-medium text-on-accent">{asked}</p>
              <AnswerPreview res={res} onAsk={(q) => void ask(q)} />
              {previous && res.trace?.followUpOf && <p className="mt-4 text-xs text-faint">Asked as a follow-up to “{res.trace.followUpOf}”.</p>}
            </Card>
          </div>
          <div className="min-w-0">
            <TracePanel res={res} />
          </div>
        </div>
      )}
    </div>
  );
}
