'use client';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, FileStack, Inbox, Mic, ThumbsDown, ThumbsUp } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { PageHeader } from '@/components/dashboard/shell';
import { LinkButton } from '@/components/ui/button';
import { Badge, Card, CardHeader } from '@/components/ui/card';
import { QuestionsChart, RankBars, RingMeter, StorageMeter } from '@/components/ui/charts';
import { EmptyState, Skeleton } from '@/components/ui/empty';
import { Segmented } from '@/components/ui/overlay';
import { api } from '@/lib/api';
import { keys, useBot } from '@/lib/bot-context';
import type { GapsOut, Overview } from '@/lib/types';

const OUTCOME: Record<string, { label: string; tone: 'success' | 'accent' | 'warning' | 'neutral' }> = {
  sure: { label: 'answered', tone: 'success' },
  faq: { label: 'FAQ', tone: 'accent' },
  partial: { label: 'partly sure', tone: 'warning' },
  none: { label: 'not found', tone: 'neutral' },
};

function Stat({ label, value, detail, icon: Icon, href }: { label: string; value: string; detail: string; icon: typeof Mic; href?: string }) {
  const body = (
    <Card className={`h-full p-4 sm:p-5 ${href ? 'transition-colors hover:border-line-strong' : ''}`}>
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold text-muted">{label}</p>
        <Icon size={16} className="text-faint" aria-hidden="true" />
      </div>
      <p className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-text sm:mt-3 sm:text-3xl">{value}</p>
      <p className="mt-1 text-xs text-faint">{detail}</p>
    </Card>
  );
  return href ? (
    <Link href={href} className="block rounded-2xl">
      {body}
    </Link>
  ) : (
    body
  );
}

/** The week's biggest knowledge gap, linking to "Top gaps this week" on the Unanswered page; nothing when there is none. */
function TopGap({ botId }: { botId: string }) {
  // The Unanswered page's key for the same list, so opening it shows the list at once.
  const q = useQuery({ queryKey: ['gaps', botId, 7], queryFn: () => api<GapsOut>(`/api/bots/${botId}/gaps?days=7`) });
  const top = q.data?.gaps[0];
  if (!q.data || !top) return null;
  const groups = q.data.groups;
  return (
    <Link href="/app/unanswered" className="mt-4 block rounded-2xl">
      <Card className="flex items-center gap-3 p-4 transition-colors hover:border-line-strong sm:gap-4 sm:p-5">
        <span aria-hidden="true" className="flex h-10 min-w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft px-2 font-display text-lg font-semibold tabular-nums text-accent-text">
          {top.count}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-muted">Top gap this week</p>
          <p className="mt-0.5 truncate text-sm font-semibold text-text">{top.label}</p>
          <p className="mt-0.5 text-2xs text-faint">
            Asked {top.count} {top.count === 1 ? 'time' : 'times'} without a helpful answer · {groups} {groups === 1 ? 'gap' : 'gaps'} this week
          </p>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-accent-text">
          <span className="hidden sm:inline">Write FAQs</span>
          <ArrowRight size={14} aria-hidden="true" />
        </span>
      </Card>
    </Link>
  );
}

function greeting(): string {
  const h = Number(new Date().toLocaleString('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export default function OverviewPage() {
  const { bot, me } = useBot();
  const [days, setDays] = useState<'7' | '30' | '90'>('30');
  const q = useQuery({ queryKey: keys.overview(bot.id, Number(days)), queryFn: () => api<Overview>(`/api/bots/${bot.id}/overview?days=${days}`) });
  const d = q.data;
  const t = d?.totals;
  const rate = t && t.total > 0 ? t.answered / t.total : null;
  const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : '—');

  return (
    <div className="animate-rise">
      <PageHeader
        eyebrow={bot.settings.appearance.botName}
        title={`${greeting()}, ${me.user.name.split(' ')[0]}`}
        description={`How visitors used your assistant over the last ${days} days. Every number here comes from real questions; the dashboard’s own test questions are left out.`}
        action={<Segmented label="Time range" value={days} onChange={setDays} options={[{ id: '7', label: '7 days' }, { id: '30', label: '30 days' }, { id: '90', label: '90 days' }]} />}
      />

      {!d ? (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-32" />
          ))}
          <Skeleton className="col-span-2 h-72 lg:col-span-4" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <Stat label="Questions asked" value={t!.total.toLocaleString('en-IN')} detail={t!.total ? `${t!.faq} from FAQs, ${t!.sure + t!.partial} from documents` : 'None yet in this period'} icon={ArrowRight} />
            <Stat label="Asked by voice" value={t!.voice.toLocaleString('en-IN')} detail={t!.total ? `${pct(t!.voice, t!.total)} of all questions` : 'Visitors can tap the microphone'} icon={Mic} />
            <Stat label="Not found" value={t!.none.toLocaleString('en-IN')} detail={t!.none ? 'Teach the answer once, from Unanswered' : 'Every question found an answer'} icon={ThumbsDown} href="/app/unanswered" />
            <Stat label="Waiting for a reply" value={String(d.leads.open)} detail={d.leads.open ? 'Visitors asked to talk to a person' : 'No open conversations'} icon={Inbox} href="/app/inbox" />
          </div>
          <TopGap botId={bot.id} />

          {t!.total === 0 ? (
            <Card className="mt-4 p-2">
              <EmptyState art="needle" title="No visitor questions yet" action={<div className="flex flex-wrap justify-center gap-2"><LinkButton href="/app/install">Put it on your website</LinkButton><LinkButton href="/app/playground" variant="secondary">Try a question yourself</LinkButton></div>}>
                Once the assistant is on your website or its chat page is shared, questions and answers appear here, day by day.
              </EmptyState>
            </Card>
          ) : (
            <div className="mt-4 grid gap-4 lg:grid-cols-3">
              <Card className="flex flex-col items-center justify-center p-6">
                <RingMeter value={rate} label="Answer rate" detail={`${t!.answered} of ${t!.total} questions answered from your documents and FAQs`} />
                <div className="mt-4 flex gap-4 text-xs text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <ThumbsUp size={14} aria-hidden="true" /> {t!.liked} helpful
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <ThumbsDown size={14} aria-hidden="true" /> {t!.disliked} not helpful
                  </span>
                </div>
              </Card>
              <Card className="p-5 lg:col-span-2">
                <CardHeader title="Questions per day" description="Answered, and not found in your documents" />
                <div className="mt-4">
                  <QuestionsChart data={d.series} />
                </div>
              </Card>
            </div>
          )}

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Card className="p-5">
              <CardHeader title="Most asked" description="Grouped when the wording is the same" action={<Link href="/app/unanswered?filter=all" className="text-xs font-semibold text-accent-text hover:underline">All questions</Link>} />
              <div className="mt-4">
                {d.top.length ? (
                  <RankBars items={d.top.map((x) => ({ label: x.text, value: x.n, note: OUTCOME[x.outcome]?.label }))} />
                ) : (
                  <p className="py-6 text-center text-sm text-faint">The most asked questions will be listed here.</p>
                )}
              </div>
            </Card>
            <Card className="p-5">
              <CardHeader
                title="Library and storage"
                description={`${d.documents.n} document${d.documents.n === 1 ? '' : 's'}${d.documents.processing ? `, ${d.documents.processing} being read now` : ''}`}
                action={
                  <Link href="/app/documents" className="inline-flex items-center gap-1 text-xs font-semibold text-accent-text hover:underline">
                    <FileStack size={14} aria-hidden="true" /> Documents
                  </Link>
                }
              />
              <div className="mt-5">
                <StorageMeter
                  quota={d.storage.quota}
                  parts={[
                    { label: 'Original files', value: d.storage.files, slot: 1, hint: 'Stored once, compressed where it helps' },
                    { label: 'Readable text', value: d.storage.text, slot: 2, hint: 'Compressed in the database' },
                    { label: 'Search data', value: d.storage.search, slot: 3, hint: 'Word and meaning indexes' },
                  ]}
                />
              </div>
              {d.documents.processing > 0 && (
                <p className="mt-4">
                  <Badge tone="info">Reading {d.documents.processing} document{d.documents.processing === 1 ? '' : 's'}</Badge>
                </p>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
