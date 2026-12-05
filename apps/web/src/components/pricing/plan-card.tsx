import { PLANS, availableFeatures, formatCount, priceLine, storageHeadline, type BillingPeriod, type Plan } from '@sutra/shared';
import { Badge } from '@/components/ui/card';
import { LinkButton } from '@/components/ui/button';
import { formatBytes } from '@/lib/api';

/** Literal class names, so Tailwind finds them: only the period chosen in PeriodSwitch is shown. */
const SHOW_FOR: Record<BillingPeriod, string> = {
  monthly: 'hidden group-data-[period=monthly]:block',
  quarterly: 'hidden group-data-[period=quarterly]:block',
  annual: 'hidden group-data-[period=annual]:block',
};

const STARTER_FEATURES = new Set(availableFeatures('starter').map((f) => f.label));

function Price({ plan, period }: { plan: Plan; period: BillingPeriod }) {
  const line = priceLine(plan.id, period);
  return (
    <div className={SHOW_FOR[period]}>
      <p>
        <span className="text-3xl font-semibold tabular-nums text-text">{line.amount}</span> <span className="text-sm text-muted">{line.unit}</span>
      </p>
      <p className="mt-0.5 min-h-5 text-xs text-muted">{line.perMonth ?? ' '}</p>
    </div>
  );
}

/** stacked: a long value (the support line) goes under its term instead of beside it. */
function Fact({ term, value, stacked = false }: { term: string; value: string; stacked?: boolean }) {
  return (
    <div className={`border-t border-line py-2 first:border-t-0 ${stacked ? '' : 'flex items-baseline justify-between gap-3'}`}>
      <dt className="text-muted">{term}</dt>
      <dd className={stacked ? 'mt-0.5 text-text' : 'text-right font-semibold tabular-nums text-text'}>{value}</dd>
    </div>
  );
}

/** One plan on /pricing: storage first, because plans are sized by files. */
export function PlanCard({ plan }: { plan: Plan }) {
  const extras = availableFeatures(plan.id).filter((f) => !STARTER_FEATURES.has(f.label));
  return (
    <li className={`panel flex flex-col p-6 ${plan.popular ? 'border-accent/60' : ''}`}>
      {/* The heading comes first in the markup, so a screen reader jumping by heading hears the storage and the badge
          after it; order-first still shows them at the top. */}
      <h2 className="mt-5 text-lg font-semibold text-text">{plan.name}</h2>
      <p className="mt-1 min-h-10 text-sm text-muted">{plan.tagline}</p>
      <div className="order-first flex items-start justify-between gap-2">
        <div>
          <p className="font-display text-4xl font-semibold leading-none text-text">{storageHeadline(plan.limits.storageBytes)}</p>
          <p className="mt-1 text-xs text-muted">file storage</p>
        </div>
        {plan.popular && <Badge tone="accent">Most popular</Badge>}
      </div>
      <div className="mt-4">
        <Price plan={plan} period="monthly" />
        <Price plan={plan} period="quarterly" />
        <Price plan={plan} period="annual" />
      </div>
      <LinkButton href="/signup" variant={plan.popular ? 'primary' : 'secondary'} className="mt-5 w-full">
        Start free trial
      </LinkButton>
      <dl className="mt-5 text-sm">
        <Fact term="Answers a month" value={formatCount(plan.limits.answersPerMonth)} />
        <Fact term="Assistants" value={formatCount(plan.limits.assistants)} />
        <Fact term="Indexed text pages" value={formatCount(plan.limits.indexedPages)} />
        <Fact term="OCR pages a month" value={formatCount(plan.limits.ocrPagesPerMonth)} />
        <Fact term="Largest file" value={formatBytes(plan.limits.maxFileBytes)} />
        <Fact term="Support" value={plan.support} stacked />
        {PLANS.display.seatsVisible && <Fact term="Seats" value={formatCount(plan.limits.seats)} />}
      </dl>
      {extras.length > 0 && (
        <p className="mt-4 text-sm text-muted">
          Also includes: <span className="text-text">{extras.map((f) => f.label).join(', ')}</span>
        </p>
      )}
    </li>
  );
}
