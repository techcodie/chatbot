import { describe, expect, it } from 'vitest';
import {
  BILLING_PERIODS,
  PLAN_IDS,
  PLANS,
  SERVER_API_FEATURE,
  TRIAL_LIMITS,
  autoDebitAllowed,
  availableFeatures,
  formatRupees,
  hasFeature,
  planById,
  pricePaise,
  type PlanLimits,
} from '../src/index';

describe('the plan catalogue', () => {
  it('lists the plans in ladder order, with only Growth popular', () => {
    expect(PLANS.plans.map((p) => p.id)).toEqual(['starter', 'growth', 'pro', 'business']);
    expect(PLAN_IDS).toEqual(['starter', 'growth', 'pro', 'business']);
    expect(PLANS.plans.filter((p) => p.popular).map((p) => p.id)).toEqual(['growth']);
  });

  it('prices rise from plan to plan, annual is 10 months and quarterly about 8% off', () => {
    for (const period of BILLING_PERIODS) {
      const prices = PLANS.plans.map((p) => p.price[period]);
      for (let i = 1; i < prices.length; i++) expect(prices[i]!).toBeGreaterThan(prices[i - 1]!);
    }
    for (const p of PLANS.plans) {
      expect(p.price.annual).toBe(10 * p.price.monthly);
      const share = p.price.quarterly / (3 * p.price.monthly);
      expect(share).toBeGreaterThanOrEqual(0.91);
      expect(share).toBeLessThanOrEqual(0.93);
    }
  });

  it('limits rise from plan to plan, and storage is exact', () => {
    const strict: (keyof PlanLimits)[] = ['answersPerMonth', 'assistants', 'storageBytes', 'indexedPages', 'ocrPagesPerMonth', 'seats', 'analyticsDays'];
    for (let i = 1; i < PLANS.plans.length; i++) {
      const a = PLANS.plans[i - 1]!.limits;
      const b = PLANS.plans[i]!.limits;
      for (const k of strict) expect(b[k]).toBeGreaterThan(a[k]);
      expect(b.maxFileBytes).toBeGreaterThanOrEqual(a.maxFileBytes);
    }
    expect(PLANS.plans.map((p) => p.limits.storageBytes)).toEqual([1073741824, 10737418240, 53687091200, 107374182400]);
  });

  it('carries the notes and fixed values word for word', () => {
    expect(PLANS.gstNote).toBe('Prices exclude GST, which will be added if and when applicable.');
    expect(PLANS.answersNote).toBe('No per-answer AI charges: answers are included in your plan.');
    expect(PLANS.dpaNote).toBe('Our standard data-processing addendum applies to every plan.');
    expect(PLANS.trialDays).toBe(14);
    expect(PLANS.pausedRetentionDays).toBe(60);
    expect(PLANS.onboarding.price).toBe(14999);
  });

  it('offers the server API on Pro and Business only, and each plan includes the one below', () => {
    expect(PLAN_IDS.filter((id) => hasFeature(id, SERVER_API_FEATURE))).toEqual(['pro', 'business']);
    for (let i = 1; i < PLAN_IDS.length; i++) {
      const below = availableFeatures(PLAN_IDS[i - 1]!).map((f) => f.label);
      const here = availableFeatures(PLAN_IDS[i]!).map((f) => f.label);
      for (const label of below) expect(here).toContain(label);
    }
    expect(PLANS.plans.map((p) => p.features.length)).toEqual([22, 25, 29, 31]);
    expect(availableFeatures('starter')).toHaveLength(17);
  });

  it('keeps the trial at or below Starter', () => {
    const s = planById('starter').limits;
    expect(TRIAL_LIMITS.answersTotal).toBeLessThanOrEqual(s.answersPerMonth);
    expect(TRIAL_LIMITS.indexedPages).toBeLessThanOrEqual(s.indexedPages);
    expect(TRIAL_LIMITS.storageBytes).toBeLessThanOrEqual(s.storageBytes);
    expect(TRIAL_LIMITS.ocrPages).toBeLessThanOrEqual(s.ocrPagesPerMonth);
    expect(TRIAL_LIMITS.assistants).toBeLessThanOrEqual(s.assistants);
    expect(TRIAL_LIMITS.seats).toBeLessThanOrEqual(s.seats);
    expect(TRIAL_LIMITS.maxFileBytes).toBeLessThanOrEqual(s.maxFileBytes);
  });

  it('sells the packs at their prices', () => {
    expect(PLANS.answerPacks.map((p) => [p.answers, p.price, p.validMonths])).toEqual([
      [1000, 299, 12],
      [5000, 999, 12],
    ]);
    expect(PLANS.storagePacks.map((p) => [p.storageBytes, p.price])).toEqual([
      [10 * 1024 ** 3, 399],
      [50 * 1024 ** 3, 1499],
    ]);
  });

  it('holds nothing internal or forbidden', () => {
    const walk = (v: unknown): void => {
      if (typeof v === 'string') {
        expect(v).not.toContain('₹0 per answer');
        expect(v).not.toContain('+ GST');
      } else if (Array.isArray(v)) {
        v.forEach(walk);
      } else if (v && typeof v === 'object') {
        for (const [k, inner] of Object.entries(v)) {
          expect(k).not.toMatch(/cost|margin|fee/i);
          walk(inner);
        }
      }
    };
    walk(PLANS);
  });

  it('formats rupees and paise', () => {
    expect(formatRupees(119990)).toBe('₹1,19,990');
    expect(formatRupees(999)).toBe('₹999');
    expect(pricePaise('growth', 'quarterly')).toBe(689900);
  });

  it('allows auto-debit only up to ₹15,000, also with 18% added', () => {
    const over = PLAN_IDS.flatMap((id) => BILLING_PERIODS.filter((p) => !autoDebitAllowed(id, p)).map((p) => `${id} ${p}`));
    expect(over.sort()).toEqual(['business annual', 'business quarterly', 'growth annual', 'pro annual', 'pro quarterly']);
    const withGst = PLAN_IDS.flatMap((id) => BILLING_PERIODS.filter((p) => planById(id).price[p] * 1.18 > 15000).map((p) => `${id} ${p}`));
    expect(withGst.sort()).toEqual(over);
  });
});
