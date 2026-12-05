'use client';
import { alertCopy, type BillingAlertKind } from '@sutra/shared';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { isBillingOn, useBilling } from '@/lib/billing';

/** Existing tokens only. The text stays in `text`/`muted`, so it passes contrast on every tint. */
const TONE: Record<BillingAlertKind, string> = {
  paused: 'bg-danger/12',
  past_due: 'bg-warning/14',
  limited: 'bg-warning/14',
  storage_full: 'bg-warning/14',
  pages_full: 'bg-warning/14',
  answers_grace: 'bg-warning/14',
  trial_ending: 'bg-accent-soft',
  answers_80: 'bg-accent-soft',
};

/** The workspace's most important billing alert, under the sample banner. Hidden on Plan and billing, which lists
 *  every alert itself. */
export function BillingBanner() {
  const billing = useBilling();
  const path = usePathname();
  const state = billing.data;
  if (!isBillingOn(state) || path === '/app/billing') return null;
  const alert = state.alerts[0];
  if (!alert) return null;
  const copy = alertCopy(alert, state);
  return (
    <div role="status" className={`border-b border-line px-4 py-2 text-xs text-muted sm:px-6 ${TONE[alert.kind]}`}>
      <span className="text-text">{copy.text}</span>{' '}
      <Link href={copy.link.href} className="font-semibold text-accent-text underline-offset-2 hover:underline">
        {copy.link.label} →
      </Link>
    </div>
  );
}
