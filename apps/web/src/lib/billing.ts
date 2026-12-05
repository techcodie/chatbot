'use client';
import { billedLabel, formatDay, istDaysLeft, planById, type BillingState, type WorkspaceBilling } from '@sutra/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export const BILLING_KEY = ['billing'] as const;

/** The workspace's plan, usage and alerts. `{ mode: 'off' }` when the server runs no plans. */
export function useBilling() {
  return useQuery({ queryKey: BILLING_KEY, queryFn: () => api<BillingState>('/api/billing'), staleTime: 30_000 });
}

export function isBillingOn(state: BillingState | undefined): state is WorkspaceBilling {
  return !!state && state.mode !== 'off';
}

/** The first line under "Your plan". */
export function statusLine(state: WorkspaceBilling): string {
  const plan = state.plan ? planById(state.plan).name : 'Your plan';
  const billed = state.period ? `, ${billedLabel(state.period)}` : '';
  const end = state.periodEnd ? formatDay(state.periodEnd) : '';
  switch (state.status) {
    case 'trialing': {
      if (!state.trialEndsAt) return 'Your trial is running.';
      const n = istDaysLeft(state.trialEndsAt);
      if (n === 0) return 'Your trial ends today.';
      return `${n} ${n === 1 ? 'day' : 'days'} left: your trial ends on ${formatDay(state.trialEndsAt)}.`;
    }
    case 'active':
      return `${plan}${billed}.`;
    case 'past_due':
      return state.hasSubscription
        ? `We could not take the last payment. Your assistant keeps answering until ${state.pauseAfter ? formatDay(state.pauseAfter) : end}.`
        : `Your plan ran until ${end}. Your assistant keeps answering until ${state.pauseAfter ? formatDay(state.pauseAfter) : end}.`;
    case 'cancelled':
      return `Your plan ends on ${end}. After that your assistant pauses.`;
    case 'paused':
      return `Paused on ${state.pausedAt ? formatDay(state.pausedAt) : 'an earlier date'}. Visitors can leave their questions, but your assistant does not answer them.${
        state.deleteAfter ? ` We keep your data until ${formatDay(state.deleteAfter)}.` : ''
      }`;
  }
}

/** Poll /api/billing until the plan, status or next change shows that a payment was applied by the webhook. */
export function billingChanged(before: WorkspaceBilling, after: BillingState): boolean {
  if (!isBillingOn(after)) return false;
  const sig = (s: WorkspaceBilling) =>
    JSON.stringify([s.plan, s.period, s.status, s.next, s.answerPacks.map((p) => [p.id, p.answers - p.used])]);
  return sig(before) !== sig(after);
}
