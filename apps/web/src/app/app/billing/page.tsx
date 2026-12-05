'use client';
import {
  BILLING_PERIODS,
  PLANS,
  alertCopy,
  autoDebitAllowed,
  billedLabel,
  formatCount,
  formatDay,
  formatRupees,
  periodLabel,
  planById,
  priceLine,
  storageHeadline,
  type AnswerPackId,
  type BillingPeriod,
  type BillingState,
  type OrderCheckout,
  type PlanId,
  type PlanRequestBody,
  type PlanRequestReply,
  type StoragePackId,
  type SubscriptionCheckout,
  type WorkspaceBilling,
} from '@sutra/shared';
import { useQueryClient } from '@tanstack/react-query';
import Script from 'next/script';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PageHeader } from '@/components/dashboard/shell';
import { UsageBar } from '@/components/dashboard/usage-bar';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardHeader } from '@/components/ui/card';
import { EmptyState, SkeletonRows } from '@/components/ui/empty';
import { Textarea } from '@/components/ui/field';
import { Modal, Segmented } from '@/components/ui/overlay';
import { useToast } from '@/components/ui/toast';
import { api, ApiError, formatBytes, post } from '@/lib/api';
import { BILLING_KEY, billingChanged, isBillingOn, statusLine, useBilling } from '@/lib/billing';
import { openCheckout } from '@/lib/razorpay-checkout';

const POLL_MS = 3_000;
const POLL_FOR_MS = 120_000;
const SIX_HOURS = 6 * 3600_000;
const REQUEST_SENT = 'Request sent. We will email you how to pay.';

function errorText(e: unknown): string {
  return e instanceof ApiError || e instanceof Error ? e.message : 'Something went wrong. Please try again.';
}

/** Razorpay's Checkout wears the dashboard's accent colour. */
function accentColour(): string {
  if (typeof window === 'undefined') return '#c9a24a';
  return getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#c9a24a';
}

/** After Checkout reports success, poll until the webhook has changed the plan. The browser's callback is never
 *  trusted to change anything itself. */
function usePaymentWatch() {
  const qc = useQueryClient();
  const toast = useToast();
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearInterval(timer.current);
  }, []);
  return (before: WorkspaceBilling, text: string) => {
    toast.success(text);
    if (timer.current) clearInterval(timer.current);
    const started = Date.now();
    timer.current = setInterval(() => {
      if (Date.now() - started > POLL_FOR_MS) {
        if (timer.current) clearInterval(timer.current);
        toast.show({
          tone: 'info',
          title: 'This is taking longer than usual. Your plan will update as soon as the payment is confirmed; you can leave this page.',
          duration: 12_000,
        });
        return;
      }
      api<BillingState>('/api/billing')
        .then((next) => {
          if (!billingChanged(before, next)) return;
          if (timer.current) clearInterval(timer.current);
          qc.setQueryData(BILLING_KEY, next);
        })
        .catch(() => undefined);
    }, POLL_MS);
  };
}

// ------------------------------------------------------------------ Your plan

const BADGE: Record<WorkspaceBilling['status'], { label: string; tone: 'info' | 'success' | 'warning' | 'neutral' | 'danger' }> = {
  trialing: { label: 'Free trial', tone: 'info' },
  active: { label: 'Active', tone: 'success' },
  past_due: { label: 'Payment due', tone: 'warning' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  paused: { label: 'Paused', tone: 'danger' },
};

function PlanSummary({ state }: { state: WorkspaceBilling }) {
  if (state.exempt) {
    return (
      <Card className="p-5">
        <CardHeader title="Your plan" />
        <p className="mt-3 text-sm text-muted">The sample workspace is not on a plan and is never limited.</p>
      </Card>
    );
  }
  const badge = BADGE[state.status];
  const lines: string[] = [statusLine(state)];
  if (state.status === 'trialing') {
    lines.push('Trial limits: 500 answers in total, 500 text pages, 1 GB of file storage, 100 OCR pages and one assistant.');
  }
  // With a change booked, the renewal charges the new plan, so the old plan's renewal price is not shown.
  if (state.status === 'active' && state.periodEnd && !state.next) {
    const amount = state.plan && state.period ? formatRupees(planById(state.plan).price[state.period]) : null;
    lines.push(state.hasSubscription && amount ? `Renews on ${formatDay(state.periodEnd)}: ${amount}.` : `Paid until ${formatDay(state.periodEnd)}.`);
  }
  if (state.next) {
    const price = formatRupees(planById(state.next.plan).price[state.next.period]);
    lines.push(`Switches to ${planById(state.next.plan).name}, ${billedLabel(state.next.period)}, on ${formatDay(state.next.startsAt)}: ${price}.`);
  }
  return (
    <Card className="p-5">
      <CardHeader title="Your plan" action={<Badge tone={badge.tone}>{badge.label}</Badge>} />
      <div className="mt-3 space-y-1.5 text-sm text-text">
        {lines.map((l) => (
          <p key={l}>{l}</p>
        ))}
      </div>
    </Card>
  );
}

/** Shown by the status line under "Your plan" already, so not repeated here. */
const SAID_ABOVE = new Set(['paused', 'past_due', 'trial_ending']);

function Alerts({ state }: { state: WorkspaceBilling }) {
  const alerts = state.alerts.filter((a) => !SAID_ABOVE.has(a.kind));
  if (!alerts.length) return null;
  return (
    <div className="space-y-2">
      {alerts.map((a) => (
        <p key={a.kind} role="status" className="rounded-xl border border-line bg-surface-2 px-4 py-3 text-sm text-text">
          {alertCopy(a, state).text}
        </p>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ This month

function ThisMonth({ state }: { state: WorkspaceBilling }) {
  const u = state.usage;
  if (!u) return null;
  const trial = state.status === 'trialing';
  const a = u.answers;
  const subtitle = state.status === 'paused' ? 'Paused' : trial ? 'Your trial' : a ? `${formatDay(a.monthStartsAt)} to ${formatDay(a.monthEndsAt)}` : undefined;
  const parts = a
    ? [
        `${formatCount(a.allowance)} in your plan`,
        a.carried ? `${formatCount(a.carried)} carried over from last month` : '',
        a.packsUsed ? `${formatCount(a.packsUsed)} from packs, ${formatCount(a.packsLeft)} left` : a.packsLeft ? `${formatCount(a.packsLeft)} left in packs` : '',
      ].filter(Boolean)
    : [];
  return (
    <Card className="p-5">
      <CardHeader title="This month" description={subtitle} />
      <div className="mt-5 space-y-6">
        {!a || !u.ocr ? (
          <p className="text-sm text-muted">While your workspace is paused, no answers or OCR pages are counted.</p>
        ) : trial ? (
          <UsageBar label="Answers" used={a.used} limit={500} text={`${formatCount(a.used)} of 500 answers in your trial`}>
            <p>At 500 your assistant takes messages until you choose a plan.</p>
          </UsageBar>
        ) : (
          <UsageBar label="Answers" used={a.used} limit={a.paid} text={`${formatCount(a.used)} of ${formatCount(a.paid)} answers`}>
            <p>{parts.join(' · ')}</p>
            <p>
              After {formatCount(a.paid)}, {formatCount(a.grace)} more answers are free this month. Then your assistant takes messages until {formatDay(a.monthEndsAt)}.
            </p>
          </UsageBar>
        )}
        <UsageBar label="Text pages" used={u.pages.used} limit={u.pages.limit} text={`${formatCount(u.pages.used)} of ${formatCount(u.pages.limit)} text pages`} />
        <UsageBar
          label="File storage"
          used={u.storage.used}
          limit={u.storage.limit}
          text={`${formatBytes(u.storage.used)} of ${storageHeadline(u.storage.limit)}${u.storage.packs ? ` (includes ${storageHeadline(u.storage.packs)} of extra storage)` : ''}`}
        />
        {u.ocr && a && (
          <UsageBar label="OCR pages" used={u.ocr.used} limit={u.ocr.limit} text={`${formatCount(u.ocr.used)} of ${formatCount(u.ocr.limit)} scanned pages read ${trial ? 'in your trial' : 'this month'}`}>
            <p>Pages beyond this are still read, more slowly.</p>
          </UsageBar>
        )}
        <UsageBar label="Assistants" used={u.assistants.used} limit={u.assistants.limit} text={`${formatCount(u.assistants.used)} of ${formatCount(u.assistants.limit)} assistants`} />
        {PLANS.display.seatsVisible && (
          <UsageBar label="Seats" used={u.seats.used} limit={u.seats.limit} text={`${formatCount(u.seats.used)} of ${formatCount(u.seats.limit)} seats`} />
        )}
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ Choose a plan

function PublicLines() {
  return (
    <div className="mt-5 space-y-1 border-t border-line pt-4 text-xs text-muted">
      <p>{PLANS.gstNote}</p>
      <p>{PLANS.answersNote}</p>
    </div>
  );
}

function HowToPay({ note }: { note: string | null }) {
  return (
    <div className="mt-4 rounded-xl border border-line bg-surface-2 p-4">
      <p className="text-sm font-semibold text-text">How to pay</p>
      <p className="mt-1 whitespace-pre-wrap text-sm text-muted">{note || 'We will email you how to pay.'}</p>
    </div>
  );
}

function PlanOption({ id, period, selected, current, onPick }: { id: PlanId; period: BillingPeriod; selected: boolean; current: boolean; onPick: () => void }) {
  const plan = planById(id);
  const price = priceLine(id, period);
  return (
    <label className={`panel flex cursor-pointer gap-3 p-4 ${selected ? 'border-accent/60' : ''}`}>
      <input type="radio" name="plan" value={id} checked={selected} onChange={onPick} className="mt-1 h-4 w-4 shrink-0 accent-accent" />
      <span className="min-w-0 flex-1">
        <span className="flex items-start justify-between gap-2">
          <span className="font-display text-2xl font-semibold leading-none text-text">{storageHeadline(plan.limits.storageBytes)}</span>
          {current && <Badge tone="accent">Your plan</Badge>}
        </span>
        <span className="mt-2 block font-semibold text-text">{plan.name}</span>
        <span className="mt-1 block text-sm text-text">
          <span className="font-semibold tabular-nums">{price.amount}</span> <span className="text-muted">{price.unit}</span>
        </span>
        {price.perMonth && <span className="block text-xs text-muted">{price.perMonth}</span>}
        <span className="mt-2 block text-xs text-muted">
          {formatCount(plan.limits.answersPerMonth)} answers a month · {formatCount(plan.limits.assistants)} {plan.limits.assistants === 1 ? 'assistant' : 'assistants'} ·{' '}
          {formatCount(plan.limits.indexedPages)} text pages
        </span>
      </span>
    </label>
  );
}

function RequestForm({ state, body, label = 'Send request' }: { state: WorkspaceBilling; body: PlanRequestBody; label?: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      await post<PlanRequestReply>('/api/billing/requests', { ...body, note: note.trim() || undefined });
      toast.success(REQUEST_SENT);
      setNote('');
      await qc.invalidateQueries({ queryKey: BILLING_KEY });
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-4">
      <label htmlFor="billing-note" className="text-sm font-semibold text-text">
        Anything we should know? (optional)
      </label>
      <Textarea id="billing-note" className="mt-1.5" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      <Button className="mt-3" loading={busy} onClick={() => void send()}>
        {label}
      </Button>
      <HowToPay note={state.manualNote} />
    </div>
  );
}

function ChoosePlan({ state }: { state: WorkspaceBilling }) {
  const toast = useToast();
  const watch = usePaymentWatch();
  const [period, setPeriod] = useState<BillingPeriod>(state.period ?? 'monthly');
  const [plan, setPlan] = useState<PlanId>(state.plan ?? 'growth');
  const [busy, setBusy] = useState(false);
  const onPlan = !!state.plan && (state.status === 'active' || state.status === 'past_due' || state.status === 'cancelled');
  const online = state.mode === 'razorpay' && autoDebitAllowed(plan, period);
  // A cancelled plan still runs to its period end, and a new subscription starts there too (as the server decides).
  const running =
    (state.status === 'active' || state.status === 'cancelled') && !!state.plan && !!state.periodEnd && new Date(state.periodEnd).getTime() > Date.now() + SIX_HOURS;
  const samePlan = state.status === 'active' && state.plan === plan && state.period === period;
  const sent = state.openRequest?.kind === 'plan' ? state.openRequest : null;

  const pay = async () => {
    setBusy(true);
    try {
      const checkout = await post<SubscriptionCheckout>('/api/billing/checkout', { plan, period });
      const result = await openCheckout(checkout, { color: accentColour() });
      if (result === 'paid') watch(state, 'Payment received. Updating your plan…');
      else if (result !== 'dismissed') toast.error('The payment did not go through. Please try again or use another method.');
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-5">
      <CardHeader title={onPlan ? 'Change plan' : 'Choose a plan'} />
      <div className="mt-4">
        <Segmented label="Billing period" options={BILLING_PERIODS.map((p) => ({ id: p, label: periodLabel(p) }))} value={period} onChange={setPeriod} />
      </div>
      <fieldset className="mt-4">
        <legend className="sr-only">Plan</legend>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {PLANS.plans.map((p) => (
            <PlanOption key={p.id} id={p.id} period={period} selected={plan === p.id} current={state.plan === p.id && state.period === period} onPick={() => setPlan(p.id)} />
          ))}
        </div>
      </fieldset>
      {sent && sent.plan && sent.period && (
        <p className="mt-4 text-sm text-text" role="status">
          Request sent on {formatDay(sent.createdAt)} for {planById(sent.plan).name}, {billedLabel(sent.period)}.
        </p>
      )}
      {online ? (
        <div className="mt-5">
          <Button loading={busy} disabled={!state.canPayOnline || samePlan} onClick={() => void pay()}>
            {running && state.periodEnd ? `Switch on ${formatDay(state.periodEnd)}` : 'Continue to payment'}
          </Button>
          {samePlan && <p className="mt-2 text-sm text-text">This is your plan.</p>}
          {!samePlan && state.status === 'trialing' && <p className="mt-2 text-sm text-text">Your plan starts as soon as you pay.</p>}
          <p className="mt-2 text-xs text-muted">
            {state.canPayOnline
              ? 'You pay through Razorpay. Your bank or UPI app may ask you to approve each payment.'
              : `Online payment is not set up yet. Please write to ${state.contactEmail} to choose a plan.`}
          </p>
        </div>
      ) : (
        <>
          {state.mode === 'razorpay' && (
            <p className="mt-5 text-sm text-muted">
              Banks ask you to approve every automatic payment over ₹15,000, so this plan is paid each period by payment link or bank transfer. Send a request and we will email you how to pay.
            </p>
          )}
          <RequestForm state={state} body={{ kind: 'plan', plan, period }} />
        </>
      )}
      <PublicLines />
    </Card>
  );
}

// ------------------------------------------------------------------ Packs

const needsPlan = (state: WorkspaceBilling) => state.status === 'trialing' || state.status === 'paused';

function ExtraAnswers({ state }: { state: WorkspaceBilling }) {
  const qc = useQueryClient();
  const toast = useToast();
  const watch = usePaymentWatch();
  const [busy, setBusy] = useState<AnswerPackId | null>(null);
  const blocked = needsPlan(state);
  const buy = async (pack: AnswerPackId) => {
    setBusy(pack);
    try {
      if (state.mode === 'manual') {
        await post<PlanRequestReply>('/api/billing/requests', { kind: 'pack', pack });
        toast.success(REQUEST_SENT);
        await qc.invalidateQueries({ queryKey: BILLING_KEY });
        return;
      }
      const checkout = await post<OrderCheckout>('/api/billing/packs/checkout', { pack });
      const result = await openCheckout(checkout, { color: accentColour() });
      if (result === 'paid') watch(state, 'Payment received. Adding your answers…');
      else if (result !== 'dismissed') toast.error('The payment did not go through. Please try again or use another method.');
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card className="p-5">
      <CardHeader title="Extra answers" description="Used after your plan's answers each month, oldest pack first. Each pack lasts 12 months." />
      {state.answerPacks.length > 0 && (
        <ul className="mt-4 space-y-1 text-sm text-text">
          {state.answerPacks.map((p) => (
            <li key={p.id}>
              {PLANS.answerPacks.find((x) => x.id === p.pack)?.name ?? p.pack}: {formatCount(Math.max(0, p.answers - p.used))} left, until {formatDay(p.expiresAt)}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {PLANS.answerPacks.map((p) => (
          <Button key={p.id} variant="secondary" disabled={blocked} loading={busy === p.id} onClick={() => void buy(p.id)}>
            {state.mode === 'manual' ? `Ask for ${formatCount(p.answers)} answers (${formatRupees(p.price)})` : `${formatCount(p.answers)} answers for ${formatRupees(p.price)}`}
          </Button>
        ))}
      </div>
      {blocked && <p className="mt-2 text-xs text-muted">Packs need a paid plan.</p>}
    </Card>
  );
}

function ExtraStorage({ state }: { state: WorkspaceBilling }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<StoragePackId | null>(null);
  const blocked = needsPlan(state);
  const ask = async (pack: StoragePackId) => {
    setBusy(pack);
    try {
      await post<PlanRequestReply>('/api/billing/requests', { kind: 'storage', pack });
      toast.success(REQUEST_SENT);
      await qc.invalidateQueries({ queryKey: BILLING_KEY });
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card className="p-5">
      <CardHeader title="Extra file storage" />
      {state.storagePacks.length > 0 && (
        <ul className="mt-4 space-y-1 text-sm text-text">
          {state.storagePacks.map((p) => (
            <li key={p.id}>
              {storageHeadline(p.bytes)} extra until {formatDay(p.endsAt)}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 text-sm text-muted">
        {PLANS.storagePacks.map((p) => `${storageHeadline(p.storageBytes)} for ${formatRupees(p.price)} a month`).join(', or ')}. Ask for it here and we will email you how to pay.
      </p>
      <p className="mt-1 flex items-center gap-2 text-sm text-muted">
        Buying it online is coming soon. <Badge>Coming</Badge>
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="secondary" disabled={blocked} loading={busy === 'storage-10gb'} onClick={() => void ask('storage-10gb')}>
          Ask for 10 GB
        </Button>
        <Button variant="secondary" disabled={blocked} loading={busy === 'storage-50gb'} onClick={() => void ask('storage-50gb')}>
          Ask for 50 GB
        </Button>
      </div>
      {blocked && <p className="mt-2 text-xs text-muted">Extra storage needs a paid plan.</p>}
    </Card>
  );
}

// ------------------------------------------------------------------ Cancel

function CancelPlan({ state }: { state: WorkspaceBilling }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!state.plan || (state.status !== 'active' && state.status !== 'past_due')) return null;
  const plan = planById(state.plan).name;
  const pastDue = state.status === 'past_due';
  const end = state.periodEnd ? formatDay(state.periodEnd) : '';
  // Cancelling while past due pauses at once, so it has its own words and button.
  const text = pastDue
    ? state.hasSubscription
      ? 'Your last payment did not go through. Cancelling pauses your assistant now.'
      : 'Your plan has ended and the next period is not paid yet. Cancelling pauses your assistant now.'
    : 'Your plan keeps working until the end of the period you have paid for. Then your assistant pauses, and we keep your data for 60 days.';
  const cancel = async () => {
    setBusy(true);
    try {
      const next = await post<BillingState>('/api/billing/cancel');
      qc.setQueryData(BILLING_KEY, next);
      setOpen(false);
      toast.success(pastDue ? 'Your plan is cancelled and your assistant is paused.' : `Your plan will end on ${end}.`);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-5">
      <CardHeader title="Cancel your plan" />
      <p className="mt-3 text-sm text-muted">{text}</p>
      <Button variant="danger" className="mt-4" onClick={() => setOpen(true)}>
        Cancel plan
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Cancel your plan?"
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Keep my plan
            </Button>
            <Button variant="danger" loading={busy} onClick={() => void cancel()}>
              {pastDue ? 'Cancel and pause now' : 'Cancel at the end of the period'}
            </Button>
          </>
        }
      >
        <p className="text-sm text-text">
          {pastDue
            ? `${text} We keep your data for 60 days.`
            : `Your ${plan} plan keeps working until ${end}. After that your assistant pauses, and we keep your data for 60 days.`}
        </p>
      </Modal>
    </Card>
  );
}

// ------------------------------------------------------------------ page

function Sections({ state }: { state: WorkspaceBilling }): ReactNode {
  if (state.exempt) return <PlanSummary state={state} />;
  return (
    <>
      <PlanSummary state={state} />
      <Alerts state={state} />
      <ThisMonth state={state} />
      <ChoosePlan state={state} />
      <ExtraAnswers state={state} />
      <ExtraStorage state={state} />
      <CancelPlan state={state} />
    </>
  );
}

export default function BillingPage() {
  const billing = useBilling();
  const state = billing.data;
  return (
    <>
      <PageHeader title="Plan and billing" description="Your plan, this month's usage and payments." />
      {!state ? (
        billing.isError ? (
          <EmptyState title="Plan and billing could not be loaded.">Reload the page to try again.</EmptyState>
        ) : (
          <SkeletonRows rows={5} />
        )
      ) : !isBillingOn(state) ? (
        <EmptyState title="Plans and billing are not switched on for this server." />
      ) : (
        <div className="space-y-6">
          {/* The only page that loads Razorpay's script, and only when payments are online. */}
          {state.mode === 'razorpay' && <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="afterInteractive" />}
          <Sections state={state} />
        </div>
      )}
    </>
  );
}
