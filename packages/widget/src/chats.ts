import type { Turn } from './state';

/** A conversation kept in the visitor's own browser, so the full-page chat can list it and open it again. */
export interface Chat {
  id: string;
  /** The first question asked in it. */
  title: string;
  /** When it last changed. */
  at: number;
  turns: Turn[];
}

export const MAX_CHATS = 12;
export const MAX_TURNS = 20;

const isTurn = (t: unknown): t is Turn => {
  const x = t as Partial<Turn> | null;
  return !!x && typeof x === 'object' && typeof x.id === 'string' && typeof x.q === 'string' && x.status === 'done' && !!x.res && typeof x.res === 'object' && Array.isArray(x.res.cards);
};

const isChat = (c: unknown): c is Chat => {
  const x = c as Partial<Chat> | null;
  return !!x && typeof x === 'object' && typeof x.id === 'string' && typeof x.title === 'string' && typeof x.at === 'number' && Array.isArray(x.turns);
};

/** What storage held, kept only where it has the right shape: an old or tampered value never breaks the page. */
export function readChats(raw: unknown): Chat[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(isChat)
    .map((c) => ({ ...c, turns: c.turns.filter(isTurn).slice(-MAX_TURNS) }))
    .filter((c) => c.turns.length > 0)
    .slice(0, MAX_CHATS);
}

/**
 * The list with this chat's answered turns saved and moved to the top, newest first: at most 12 chats of 20 turns,
 * titled by the first question. The "Why this answer?" trace is dashboard-only and is not kept.
 */
export function keepChat(list: Chat[], id: string, turns: Turn[], now = Date.now()): Chat[] {
  const done = turns.filter((t) => t.status === 'done' && t.res).slice(-MAX_TURNS);
  const had = list.find((c) => c.id === id);
  // Opening a chat changes nothing in it: it keeps its place and its time, as in any chat list.
  if (had && had.turns.length === done.length && had.turns.every((t, i) => t.id === done[i]?.id && t.fb === done[i]?.fb)) return list;
  const rest = list.filter((c) => c.id !== id);
  if (!done.length) return rest;
  const first = had?.title ?? done[0]?.q ?? '';
  const kept = done.map((t) => {
    const res = t.res && t.res.trace ? { ...t.res, trace: undefined } : t.res;
    return { ...t, res };
  });
  return [{ id, title: first.slice(0, 120), at: now, turns: kept }, ...rest].slice(0, MAX_CHATS);
}

/** The list without one chat. */
export function dropChat(list: Chat[], id: string): Chat[] {
  return list.filter((c) => c.id !== id);
}
