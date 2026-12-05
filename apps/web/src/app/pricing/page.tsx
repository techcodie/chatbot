import { Check } from 'lucide-react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { PLANS, availableFeatures, formatCount, formatRupees } from '@sutra/shared';
import { LinkButton } from '@/components/ui/button';
import { PeriodSwitch } from '@/components/pricing/period-switch';
import { PlanCard } from '@/components/pricing/plan-card';
import { PricingFaq } from '@/components/pricing/pricing-faq';
import { SiteFooter, SiteHeader } from '@/components/site-header';
import { getBillingMode } from '@/lib/billing-public';

/** Renders on each request: the page exists only while the API runs plans (its mode is cached for 60 s). */
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Pricing',
  description: 'Sutra plans, sized by your files: answers from your own documents, with a 14-day free trial.',
};

/** plans.md's customer wording for the fair-use terms. Seats and analytics history stay out while they are hidden. */
const MEANINGS: { term: string; text: string }[] = [
  {
    term: 'Answer',
    text: 'A reply that shows a sourced answer from your documents, FAQs or web pages, on your website, share page or API. A reply that offers up to three passages counts as one answer. All your assistants share the plan\'s answers.',
  },
  {
    term: 'Not counted',
    text: '"I couldn\'t find that" replies, your own tests in the playground, and answers your visitors mark as not helpful (up to one in ten of a month\'s answers). Answers to traffic we identify as bots are credited back.',
  },
  {
    term: 'Text page',
    text: '3,000 characters of text read from your documents, rounded up for each file. The same file in two assistants counts once. Web pages count as text pages, not as storage.',
  },
  { term: 'File storage', text: 'Your original files as uploaded. "Save space" keeps a document\'s text and frees the file\'s space.' },
  { term: 'OCR page', text: 'A scanned page read by OCR. Pages beyond your monthly number are still read, more slowly, and are never refused.' },
  { term: 'Assistant', text: 'One chat with its own key, settings and look.' },
  {
    term: 'Your own business only',
    text: 'Plans cover your own businesses, websites and channels. Serving other businesses, or selling the assistant under another name, needs a reseller agreement.',
  },
  { term: 'Data processing', text: PLANS.dpaNote },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mx-auto max-w-4xl px-5 py-10 sm:px-6">
      <h2 className="text-2xl font-semibold tracking-tight text-text">{title}</h2>
      <div className="mt-5">{children}</div>
    </section>
  );
}

export default async function PricingPage() {
  const mode = await getBillingMode();
  if (mode === 'off') notFound();
  const everyPlan = availableFeatures('starter');
  return (
    <div className="woven min-h-dvh">
      <SiteHeader showPricing current="pricing" />
      <main>
        <section className="mx-auto max-w-3xl px-5 pb-8 pt-10 text-center sm:px-6 lg:pt-14">
          <p className="eyebrow">Pricing</p>
          <h1 className="mt-4 text-[2.25rem] font-semibold leading-[1.08] tracking-tight sm:text-5xl">Simple plans, sized by your files</h1>
          <p className="mx-auto mt-5 max-w-2xl text-base text-muted sm:text-lg sm:leading-8">
            Every plan answers from your own documents and shows where each answer came from. Start with a 14-day free trial, no card needed.
          </p>
        </section>

        <section className="mx-auto max-w-6xl px-5 sm:px-6" aria-label="Plans">
          <PeriodSwitch>
            <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-4">
              {PLANS.plans.map((plan) => (
                <PlanCard key={plan.id} plan={plan} />
              ))}
            </ul>
          </PeriodSwitch>
          <div className="mt-6 space-y-1 text-center text-sm text-muted">
            <p>{PLANS.gstNote}</p>
            <p>{PLANS.answersNote}</p>
          </div>
        </section>

        <Section title="Every plan includes">
          <ul className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
            {everyPlan.map((f) => (
              <li key={f.label} className="flex gap-2.5 text-sm text-text">
                <Check size={18} className="mt-0.5 shrink-0 text-accent-text" aria-hidden="true" />
                <span>{f.label}</span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Add-ons">
          <ul className="space-y-2 text-sm text-text">
            {PLANS.answerPacks.map((p) => (
              <li key={p.id}>
                {formatCount(p.answers)} extra answers: {formatRupees(p.price)}, valid for {p.validMonths} months
              </li>
            ))}
            {PLANS.storagePacks.map((p) => (
              <li key={p.id}>
                {p.name}: {formatRupees(p.price)} a month
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm text-muted">
            Answer packs need a paid plan and are used after your plan&apos;s answers each month. Add them from Plan and billing in your dashboard. Ask for extra storage from Plan and billing too; buying it online is coming soon.
          </p>
        </Section>

        <Section title="Set-up help">
          <p className="text-sm leading-6 text-text">
            {formatRupees(PLANS.onboarding.price)}, once. {PLANS.onboarding.scope}
          </p>
        </Section>

        <Section title="What the numbers mean">
          <dl className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
            {MEANINGS.map((m) => (
              <div key={m.term}>
                <dt className="font-semibold text-text">{m.term}</dt>
                <dd className="mt-1 text-sm leading-6 text-muted">{m.text}</dd>
              </div>
            ))}
          </dl>
        </Section>

        <Section title="Questions">
          <PricingFaq mode={mode} />
        </Section>

        <section className="mx-auto max-w-3xl px-5 pb-20 pt-8 text-center sm:px-6">
          <h2 className="text-2xl font-semibold tracking-tight text-text">Try Sutra free for 14 days</h2>
          <p className="mt-2 text-muted">No card needed.</p>
          <LinkButton href="/signup" size="lg" className="mt-6">
            Start free trial
          </LinkButton>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
