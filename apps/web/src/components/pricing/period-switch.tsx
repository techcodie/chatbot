'use client';
import { BILLING_PERIODS, periodLabel, type BillingPeriod } from '@sutra/shared';
import { useState, type ReactNode } from 'react';
import { Segmented } from '@/components/ui/overlay';

const SHOWING: Record<BillingPeriod, string> = {
  monthly: 'Showing prices billed monthly',
  quarterly: 'Showing prices billed every 3 months',
  annual: 'Showing prices billed yearly',
};

/** The only client code on /pricing. Every card renders all three prices; CSS shows the chosen one, so monthly
 *  works without JavaScript and switching never re-renders the cards. */
export function PeriodSwitch({ children }: { children: ReactNode }) {
  const [period, setPeriod] = useState<BillingPeriod>('monthly');
  return (
    <>
      <div className="flex flex-col items-center gap-2">
        <Segmented
          label="Billing period"
          options={BILLING_PERIODS.map((p) => ({ id: p, label: periodLabel(p) }))}
          value={period}
          onChange={setPeriod}
        />
        <p className="text-xs text-muted" aria-live="polite">
          {SHOWING[period]}
        </p>
      </div>
      <div className="group mt-8" data-period={period}>
        {children}
      </div>
    </>
  );
}
