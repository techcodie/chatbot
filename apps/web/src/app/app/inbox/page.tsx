'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, CircleDot, Mail, MessageCircleQuestion, Phone, RotateCcw, SendHorizontal } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from '@/components/dashboard/shell';
import { Button } from '@/components/ui/button';
import { Badge, Card } from '@/components/ui/card';
import { EmptyState, SkeletonRows } from '@/components/ui/empty';
import { Segmented } from '@/components/ui/overlay';
import { useToast } from '@/components/ui/toast';
import { api, post, timeAgo } from '@/lib/api';
import { keys, useBot } from '@/lib/bot-context';
import type { LeadMessage, LeadRow } from '@/lib/types';

interface LeadDetail {
  lead: { id: string; bot_id: string; name: string; email: string | null; phone: string | null; status: 'open' | 'closed'; created_at: string; question: string | null };
  messages: LeadMessage[];
}

type Filter = 'open' | 'closed' | 'all';

function unread(l: LeadRow): boolean {
  return l.last_sender === 'visitor' && (!l.seen_at || new Date(l.seen_at).getTime() < new Date(l.updated_at).getTime());
}

function clock(d: string): string {
  return new Date(d).toLocaleString('en-IN', { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' });
}

function Thread({ id, onBack }: { id: string; onBack: () => void }) {
  const { bot, onEvent } = useBot();
  const qc = useQueryClient();
  const toast = useToast();
  const detail = useQuery({ queryKey: keys.lead(id), queryFn: () => api<LeadDetail>(`/api/leads/${id}`) });
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  // Opening the thread marks it read on the server; refresh the list so the dot goes away.
  useEffect(() => {
    if (detail.dataUpdatedAt) void qc.invalidateQueries({ queryKey: keys.leads(bot.id) });
  }, [detail.dataUpdatedAt, bot.id, qc]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [detail.data?.messages.length]);

  useEffect(
    () =>
      onEvent((type, data) => {
        if (type === 'message' && (data as { leadId?: string }).leadId === id) {
          setTimeout(() => endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }), 150);
        }
      }),
    [id, onEvent],
  );

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    const key = keys.lead(id);
    const before = qc.getQueryData<LeadDetail>(key);
    const temp: LeadMessage = { id: -Date.now(), sender: 'owner', body, created_at: new Date().toISOString() };
    if (before) qc.setQueryData<LeadDetail>(key, { ...before, messages: [...before.messages, temp] });
    setText('');
    try {
      const res = await post<{ id: number; created_at: string }>(`/api/leads/${id}/reply`, { body });
      qc.setQueryData<LeadDetail>(key, (d) => (d ? { ...d, messages: d.messages.map((m) => (m.id === temp.id ? { ...m, id: res.id, created_at: res.created_at } : m)) } : d));
      void qc.invalidateQueries({ queryKey: keys.leads(bot.id) });
    } catch (e) {
      if (before) qc.setQueryData<LeadDetail>(key, before);
      setText(body);
      toast.error('Reply not sent', (e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const setStatus = async (status: 'open' | 'closed') => {
    setStatusBusy(true);
    try {
      await post(`/api/leads/${id}/status`, { status });
      qc.setQueryData<LeadDetail>(keys.lead(id), (d) => (d ? { ...d, lead: { ...d.lead, status } } : d));
      void qc.invalidateQueries({ queryKey: keys.leads(bot.id) });
      toast.success(status === 'closed' ? 'Conversation closed' : 'Conversation reopened');
    } catch (e) {
      toast.error('Could not change the status', (e as Error).message);
    } finally {
      setStatusBusy(false);
    }
  };

  if (!detail.data) {
    return (
      <div className="p-5">
        {detail.error ? (
          <div className="flex items-center justify-between gap-3 text-sm text-muted">
            <span>{(detail.error as Error).message}</span>
            <Button size="sm" variant="secondary" onClick={() => detail.refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <SkeletonRows rows={4} />
        )}
      </div>
    );
  }
  const { lead, messages } = detail.data;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-start gap-3 border-b border-line px-4 py-3 sm:px-5">
        <Button variant="quiet" size="icon" className="-ml-2 md:hidden" onClick={onBack} aria-label="Back to all conversations">
          <ArrowLeft size={18} />
        </Button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-lg font-semibold">{lead.name}</h2>
            {lead.status === 'closed' ? <Badge>Closed</Badge> : <Badge tone="success">Open</Badge>}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {lead.phone && (
              <a href={`tel:${lead.phone.replace(/[^\d+]/g, '')}`} className="inline-flex items-center gap-1 font-semibold text-accent-text hover:underline">
                <Phone size={12} aria-hidden="true" /> {lead.phone}
              </a>
            )}
            {lead.email && (
              <a href={`mailto:${lead.email}`} className="inline-flex items-center gap-1 font-semibold text-accent-text hover:underline">
                <Mail size={12} aria-hidden="true" /> {lead.email}
              </a>
            )}
            <span className="text-faint">Started {clock(lead.created_at)}</span>
          </div>
        </div>
        {lead.status === 'open' ? (
          <Button size="sm" variant="secondary" loading={statusBusy} icon={<CheckCircle2 size={14} aria-hidden="true" />} onClick={() => setStatus('closed')}>
            Close
          </Button>
        ) : (
          <Button size="sm" variant="secondary" loading={statusBusy} icon={<RotateCcw size={14} aria-hidden="true" />} onClick={() => setStatus('open')}>
            Reopen
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5" aria-live="polite" aria-relevant="additions">
        {lead.question && (
          <div className="mb-4 flex gap-2 rounded-xl border border-dashed border-line-strong bg-elev px-3 py-2.5 text-sm">
            <MessageCircleQuestion size={16} className="mt-0.5 shrink-0 text-faint" aria-hidden="true" />
            <p className="text-muted">
              Asked the assistant: <span className="text-text">“{lead.question}”</span>
            </p>
          </div>
        )}
        <ol className="flex flex-col gap-3">
          {messages.map((m) => {
            const mine = m.sender === 'owner';
            return (
              <li key={m.id} className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                <p className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm leading-6 ${mine ? 'rounded-br-md bg-accent text-on-accent' : 'rounded-bl-md border border-line bg-surface-2 text-text'} ${m.id < 0 ? 'opacity-70' : ''}`}>{m.body}</p>
                <span className="mt-1 px-1 text-2xs text-faint">
                  {mine ? 'You' : lead.name} · {m.id < 0 ? 'sending…' : clock(m.created_at)}
                </span>
              </li>
            );
          })}
        </ol>
        <div ref={endRef} />
      </div>
      <form
        className="flex items-end gap-2 border-t border-line p-3 sm:p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <label htmlFor="reply" className="sr-only">
          Reply to {lead.name}
        </label>
        <textarea
          id="reply"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          rows={1}
          maxLength={2000}
          placeholder={lead.status === 'closed' ? 'Reopen to reply' : `Reply to ${lead.name.split(' ')[0]}…`}
          title="Enter sends, Shift+Enter starts a new line"
          disabled={lead.status === 'closed'}
          className="max-h-40 min-h-11 flex-1 resize-y rounded-xl border border-line-strong bg-elev px-3 py-2.5 text-sm text-text placeholder:text-faint focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25 disabled:opacity-60"
        />
        <Button type="submit" size="icon" className="h-11 w-11 shrink-0" aria-label="Send reply" disabled={!text.trim() || lead.status === 'closed'} loading={sending}>
          {!sending && <SendHorizontal size={17} />}
        </Button>
      </form>
    </div>
  );
}

export default function InboxPage() {
  const { bot } = useBot();
  const params = useSearchParams();
  const router = useRouter();
  const selected = params.get('lead');
  const [filter, setFilter] = useState<Filter>('open');
  const leads = useQuery({ queryKey: keys.leads(bot.id), queryFn: () => api<LeadRow[]>(`/api/bots/${bot.id}/leads`) });
  const shown = useMemo(() => (leads.data ?? []).filter((l) => filter === 'all' || l.status === filter), [leads.data, filter]);
  const open = (id: string | null) => router.replace(id ? `/app/inbox?lead=${id}` : '/app/inbox', { scroll: false });
  const total = leads.data?.length ?? 0;

  return (
    <div className="animate-rise">
      <PageHeader eyebrow="Conversations" title="Inbox" description="Visitors who asked to talk to a person. Your replies reach their chat window straight away, while it is open." />
      {leads.isLoading ? (
        <Card className="p-5">
          <SkeletonRows rows={5} />
        </Card>
      ) : leads.error ? (
        <Card className="flex items-center justify-between gap-3 p-5 text-sm text-muted">
          <span>{(leads.error as Error).message}</span>
          <Button size="sm" variant="secondary" onClick={() => leads.refetch()}>
            Try again
          </Button>
        </Card>
      ) : total === 0 ? (
        <Card className="p-2">
          <EmptyState art="spool" title="No conversations yet">
            When the documents have no answer, visitors can leave their name and number and write to you. Their messages arrive here, live.
          </EmptyState>
        </Card>
      ) : (
        <Card className="grid h-[calc(100dvh-18rem)] min-h-[460px] grid-cols-[minmax(0,1fr)] overflow-hidden md:grid-cols-[320px_minmax(0,1fr)]">
          <div className={`min-h-0 flex-col border-line md:flex md:border-r ${selected ? 'hidden' : 'flex'}`}>
            <div className="border-b border-line p-3">
              <Segmented
                label="Show conversations"
                value={filter}
                onChange={setFilter}
                options={[
                  { id: 'open', label: `Open (${(leads.data ?? []).filter((l) => l.status === 'open').length})` },
                  { id: 'closed', label: 'Closed' },
                  { id: 'all', label: 'All' },
                ]}
              />
            </div>
            <ul className="min-h-0 flex-1 overflow-y-auto" aria-label="Conversations">
              {shown.length === 0 && <li className="p-5 text-center text-sm text-faint">Nothing here.</li>}
              {shown.map((l) => {
                const active = l.id === selected;
                const isUnread = unread(l);
                return (
                  <li key={l.id}>
                    <button type="button"
                      onClick={() => open(l.id)}
                      aria-current={active ? 'true' : undefined}
                      className={`relative flex w-full flex-col gap-0.5 border-b border-line px-4 py-3 text-left transition-colors ${active ? 'bg-accent-soft' : 'hover:bg-surface-2'}`}
                    >
                      {active && <span aria-hidden="true" className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-accent" />}
                      <span className="flex items-center gap-2">
                        {isUnread && <CircleDot size={12} className="shrink-0 text-accent-text" aria-label="Unread" />}
                        <span className={`min-w-0 flex-1 truncate text-sm ${isUnread ? 'font-bold text-text' : 'font-semibold text-text'}`}>{l.name}</span>
                        <span className="shrink-0 text-2xs text-faint">{timeAgo(l.updated_at)}</span>
                      </span>
                      <span className="truncate text-xs text-faint">{l.phone ?? l.email}</span>
                      <span className={`truncate text-xs ${isUnread ? 'text-text' : 'text-muted'}`}>
                        {l.last_sender === 'owner' ? 'You: ' : ''}
                        {l.last ?? l.question ?? ''}
                      </span>
                      {l.status === 'closed' && <span className="mt-1 text-2xs font-semibold uppercase tracking-[0.1em] text-faint">Closed</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          <div className={`min-h-0 ${selected ? 'block' : 'hidden md:block'}`}>
            {selected ? (
              <Thread key={selected} id={selected} onBack={() => open(null)} />
            ) : (
              <div className="flex h-full items-center justify-center p-6">
                <EmptyState compact art="needle" title="Choose a conversation">
                  The newest is at the top. Unread ones have a dot.
                </EmptyState>
              </div>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
