'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { api } from './api';
import type { Bot, Me, ProgressEvent } from './types';

interface BotCtx {
  me: Me;
  bot: Bot;
  setBotId: (id: string) => void;
  /** Subscribe to live events for this bot (upload progress, new leads, messages). Returns an unsubscribe function. */
  onEvent: (fn: (type: string, data: unknown) => void) => () => void;
}

const Ctx = createContext<BotCtx | null>(null);

export function useBot(): BotCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useBot outside the dashboard');
  return v;
}

export const keys = {
  me: ['me'] as const,
  bot: (id: string) => ['bot', id] as const,
  docs: (id: string) => ['docs', id] as const,
  cats: (id: string) => ['cats', id] as const,
  faqs: (id: string) => ['faqs', id] as const,
  questions: (id: string, f: string) => ['questions', id, f] as const,
  overview: (id: string, days: number) => ['overview', id, days] as const,
  leads: (id: string) => ['leads', id] as const,
  lead: (id: string) => ['lead', id] as const,
  keys: ['keys'] as const,
  storage: ['storage'] as const,
};

export function BotProvider({ me, botId, setBotId, children, fallback }: { me: Me; botId: string; setBotId: (id: string) => void; children: ReactNode; fallback: ReactNode }) {
  const qc = useQueryClient();
  const bot = useQuery({ queryKey: keys.bot(botId), queryFn: () => api<Bot>(`/api/bots/${botId}`) });
  const listeners = useRef(new Set<(type: string, data: unknown) => void>());

  // One live connection per bot: documents, leads and questions refresh themselves when something changes.
  useEffect(() => {
    const es = new EventSource(`/api/bots/${botId}/events`);
    let docTimer: ReturnType<typeof setTimeout> | null = null;
    const refreshDocs = () => {
      if (docTimer) return;
      docTimer = setTimeout(() => {
        docTimer = null;
        void qc.invalidateQueries({ queryKey: keys.docs(botId) });
        void qc.invalidateQueries({ queryKey: keys.cats(botId) });
        void qc.invalidateQueries({ queryKey: ['overview', botId] });
        void qc.invalidateQueries({ queryKey: keys.storage });
      }, 400);
    };
    const handle = (type: string) => (e: MessageEvent<string>) => {
      let data: unknown = null;
      try {
        data = JSON.parse(e.data);
      } catch {
        return;
      }
      for (const l of listeners.current) l(type, data);
      if (type === 'progress') {
        const p = data as ProgressEvent;
        if (p.status === 'ready' || p.status === 'failed' || p.stage === 'queued') refreshDocs();
      } else if (type === 'lead' || type === 'message') {
        void qc.invalidateQueries({ queryKey: keys.leads(botId) });
        const leadId = (data as { leadId?: string }).leadId;
        if (leadId) void qc.invalidateQueries({ queryKey: keys.lead(leadId) });
      }
    };
    for (const t of ['progress', 'lead', 'message', 'cache']) es.addEventListener(t, handle(t) as EventListener);
    return () => {
      es.close();
      if (docTimer) clearTimeout(docTimer);
    };
  }, [botId, qc]);

  if (!bot.data) return <>{fallback}</>;
  return (
    <Ctx.Provider
      value={{
        me,
        bot: bot.data,
        setBotId,
        onEvent: (fn) => {
          listeners.current.add(fn);
          return () => listeners.current.delete(fn);
        },
      }}
    >
      {children}
    </Ctx.Provider>
  );
}
