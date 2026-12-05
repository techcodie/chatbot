/**
 * The public plan catalogue, typed. Copied by hand from business/plans.json (which product code never imports):
 * the same field names, nothing public dropped and nothing internal added (no rate card, no costs).
 */

export type PlanId = 'starter' | 'growth' | 'pro' | 'business';
/** In ladder order, smallest first. */
export const PLAN_IDS: readonly PlanId[] = ['starter', 'growth', 'pro', 'business'];
export type BillingPeriod = 'monthly' | 'quarterly' | 'annual';
export const BILLING_PERIODS: readonly BillingPeriod[] = ['monthly', 'quarterly', 'annual'];
export type BillingMode = 'off' | 'manual' | 'razorpay';
export type BillingStatus = 'trialing' | 'active' | 'past_due' | 'paused' | 'cancelled';
export type Availability = 'open' | 'limited' | 'paused';
export type AnswerPackId = 'answers-1000' | 'answers-5000';
export type StoragePackId = 'storage-10gb' | 'storage-50gb';

export interface PlanLimits {
  answersPerMonth: number;
  assistants: number;
  storageBytes: number;
  indexedPages: number;
  ocrPagesPerMonth: number;
  maxFileBytes: number;
  seats: number;
  analyticsDays: number;
}
export interface PlanFeature {
  label: string;
  available: boolean;
}
export interface Plan {
  id: PlanId;
  name: string;
  tagline: string;
  popular: boolean;
  /** Whole rupees, GST excluded. */
  price: Record<BillingPeriod, number>;
  limits: PlanLimits;
  branding: 'badge' | 'removed';
  support: string;
  /** Exactly plans.json's list for the plan, in its order. */
  features: readonly PlanFeature[];
}
export interface AnswerPack {
  id: AnswerPackId;
  name: string;
  price: number;
  period: 'one-time';
  validMonths: number;
  answers: number;
}
export interface StoragePack {
  id: StoragePackId;
  name: string;
  price: number;
  period: 'monthly';
  storageBytes: number;
  onlinePurchase: false;
}
export interface PlanCatalogue {
  currency: 'INR';
  gstNote: string;
  answersNote: string;
  dpaNote: string;
  trialDays: number;
  pausedRetentionDays: number;
  usage: { alertsAt: readonly number[]; graceShare: number; graceMinAnswers: number; carryOverMonths: number };
  display: { seatsVisible: boolean };
  plans: readonly Plan[];
  answerPacks: readonly AnswerPack[];
  storagePacks: readonly StoragePack[];
  onboarding: { price: number; scope: string };
}

const PLAN_LIST: readonly Plan[] = [
  {
    id: 'starter',
    name: 'Starter',
    tagline: 'One assistant for one shop',
    popular: false,
    price: { monthly: 999, quarterly: 2749, annual: 9990 },
    limits: {
      answersPerMonth: 3000,
      assistants: 1,
      storageBytes: 1073741824,
      indexedPages: 10000,
      ocrPagesPerMonth: 1000,
      maxFileBytes: 104857600,
      seats: 2,
      analyticsDays: 90,
    },
    branding: 'badge',
    support: 'Email support: first reply within 3 business days (Mon to Fri)',
    features: [
      { label: 'Answers from your own documents, with the source shown', available: true },
      { label: 'Type-ahead suggestions and "Did you mean"', available: true },
      { label: 'Follow-up questions', available: true },
      { label: 'Ask by voice and hear answers read aloud (English)', available: true },
      { label: 'Talk to a person: visitors leave their details with consent, and you reply in the chat', available: true },
      { label: 'Email alert when a visitor asks for a person', available: true },
      { label: 'Unanswered and not-helpful questions, top gaps and "Write FAQ"', available: true },
      { label: '"Why this answer?" in the playground', available: true },
      { label: 'Overview of questions, answers found and top questions', available: true },
      { label: 'PDF, Word (.docx), Excel (.xlsx), CSV, text and web pages', available: true },
      { label: 'Scanned PDFs read by OCR (English)', available: true },
      { label: 'Add your own words and synonyms', available: true },
      { label: '"Match my website" or follow each page\'s colours, 7 fabric presets and chat-button styles', available: true },
      { label: 'Visitors can save answers, enlarge the text and download the chat as a PDF', available: true },
      { label: 'Install on HTML, WordPress, Shopify, Wix and React', available: true },
      { label: 'Share page and QR code, no website needed', available: true },
      { label: 'Publishable key that works only on your websites', available: true },
      { label: 'Your documents, chats and backups kept in India', available: false },
      { label: '"Continue on WhatsApp" button', available: false },
      { label: 'Weekly email summary', available: false },
      { label: 'Rental starter pack: ready FAQ templates', available: false },
      { label: 'Team invites (up to 2 people)', available: false },
    ],
  },
  {
    id: 'growth',
    name: 'Growth',
    tagline: 'For a busy shop with a few assistants',
    popular: true,
    price: { monthly: 2499, quarterly: 6899, annual: 24990 },
    limits: {
      answersPerMonth: 10000,
      assistants: 3,
      storageBytes: 10737418240,
      indexedPages: 25000,
      ocrPagesPerMonth: 5000,
      maxFileBytes: 209715200,
      seats: 5,
      analyticsDays: 365,
    },
    branding: 'removed',
    support: 'Email support: first reply within 2 business days (Mon to Fri)',
    features: [
      { label: 'Answers from your own documents, with the source shown', available: true },
      { label: 'Type-ahead suggestions and "Did you mean"', available: true },
      { label: 'Follow-up questions', available: true },
      { label: 'Ask by voice and hear answers read aloud (English)', available: true },
      { label: 'Talk to a person: visitors leave their details with consent, and you reply in the chat', available: true },
      { label: 'Email alert when a visitor asks for a person', available: true },
      { label: 'Unanswered and not-helpful questions, top gaps and "Write FAQ"', available: true },
      { label: '"Why this answer?" in the playground', available: true },
      { label: 'Overview of questions, answers found and top questions', available: true },
      { label: 'PDF, Word (.docx), Excel (.xlsx), CSV, text and web pages', available: true },
      { label: 'Scanned PDFs read by OCR (English)', available: true },
      { label: 'Add your own words and synonyms', available: true },
      { label: '"Match my website" or follow each page\'s colours, 7 fabric presets and chat-button styles', available: true },
      { label: 'Visitors can save answers, enlarge the text and download the chat as a PDF', available: true },
      { label: 'Install on HTML, WordPress, Shopify, Wix and React', available: true },
      { label: 'Share page and QR code, no website needed', available: true },
      { label: 'Publishable key that works only on your websites', available: true },
      { label: 'Your documents, chats and backups kept in India', available: false },
      { label: 'No Sutra badge', available: false },
      { label: '"Continue on WhatsApp" button', available: false },
      { label: 'Weekly email summary', available: false },
      { label: 'Rental starter pack: ready FAQ templates', available: false },
      { label: 'Team invites (up to 5 people)', available: false },
      { label: 'AI summaries (optional: text goes to an outside AI service, charged at cost + 10%)', available: false },
      { label: 'WhatsApp routing (Meta\'s message fees at cost + 10%)', available: false },
    ],
  },
  {
    id: 'pro',
    name: 'Pro',
    tagline: 'For large catalogues and your own developer',
    popular: false,
    price: { monthly: 5999, quarterly: 16549, annual: 59990 },
    limits: {
      answersPerMonth: 30000,
      assistants: 10,
      storageBytes: 53687091200,
      indexedPages: 50000,
      ocrPagesPerMonth: 25000,
      maxFileBytes: 209715200,
      seats: 15,
      analyticsDays: 730,
    },
    branding: 'removed',
    support: 'Priority email support: first reply within 2 business days (Mon to Fri)',
    features: [
      { label: 'Answers from your own documents, with the source shown', available: true },
      { label: 'Type-ahead suggestions and "Did you mean"', available: true },
      { label: 'Follow-up questions', available: true },
      { label: 'Ask by voice and hear answers read aloud (English)', available: true },
      { label: 'Talk to a person: visitors leave their details with consent, and you reply in the chat', available: true },
      { label: 'Email alert when a visitor asks for a person', available: true },
      { label: 'Unanswered and not-helpful questions, top gaps and "Write FAQ"', available: true },
      { label: '"Why this answer?" in the playground', available: true },
      { label: 'Overview of questions, answers found and top questions', available: true },
      { label: 'PDF, Word (.docx), Excel (.xlsx), CSV, text and web pages', available: true },
      { label: 'Scanned PDFs read by OCR (English)', available: true },
      { label: 'Add your own words and synonyms', available: true },
      { label: '"Match my website" or follow each page\'s colours, 7 fabric presets and chat-button styles', available: true },
      { label: 'Visitors can save answers, enlarge the text and download the chat as a PDF', available: true },
      { label: 'Install on HTML, WordPress, Shopify, Wix and React', available: true },
      { label: 'Share page and QR code, no website needed', available: true },
      { label: 'Publishable key that works only on your websites', available: true },
      { label: 'Your documents, chats and backups kept in India', available: false },
      { label: 'No Sutra badge', available: false },
      { label: 'Server API with secret keys', available: true },
      { label: '"Continue on WhatsApp" button', available: false },
      { label: 'Weekly email summary', available: false },
      { label: 'Rental starter pack: ready FAQ templates', available: false },
      { label: 'Team invites (up to 15 people)', available: false },
      { label: 'AI summaries (optional: text goes to an outside AI service, charged at cost + 10%)', available: false },
      { label: 'WhatsApp routing (Meta\'s message fees at cost + 10%)', available: false },
      { label: 'Lead webhooks', available: false },
      { label: 'CSV export of leads and questions', available: false },
      { label: 'Custom domain for your share page', available: false },
    ],
  },
  {
    id: 'business',
    name: 'Business',
    tagline: 'For your own brands and branches',
    popular: false,
    price: { monthly: 11999, quarterly: 33099, annual: 119990 },
    limits: {
      answersPerMonth: 100000,
      assistants: 25,
      storageBytes: 107374182400,
      indexedPages: 100000,
      ocrPagesPerMonth: 100000,
      maxFileBytes: 209715200,
      seats: 50,
      analyticsDays: 1095,
    },
    branding: 'removed',
    support: 'Priority email support: first reply within 2 business days (Mon to Fri), and a review call each quarter',
    features: [
      { label: 'Answers from your own documents, with the source shown', available: true },
      { label: 'Type-ahead suggestions and "Did you mean"', available: true },
      { label: 'Follow-up questions', available: true },
      { label: 'Ask by voice and hear answers read aloud (English)', available: true },
      { label: 'Talk to a person: visitors leave their details with consent, and you reply in the chat', available: true },
      { label: 'Email alert when a visitor asks for a person', available: true },
      { label: 'Unanswered and not-helpful questions, top gaps and "Write FAQ"', available: true },
      { label: '"Why this answer?" in the playground', available: true },
      { label: 'Overview of questions, answers found and top questions', available: true },
      { label: 'PDF, Word (.docx), Excel (.xlsx), CSV, text and web pages', available: true },
      { label: 'Scanned PDFs read by OCR (English)', available: true },
      { label: 'Add your own words and synonyms', available: true },
      { label: '"Match my website" or follow each page\'s colours, 7 fabric presets and chat-button styles', available: true },
      { label: 'Visitors can save answers, enlarge the text and download the chat as a PDF', available: true },
      { label: 'Install on HTML, WordPress, Shopify, Wix and React', available: true },
      { label: 'Share page and QR code, no website needed', available: true },
      { label: 'Publishable key that works only on your websites', available: true },
      { label: 'Your documents, chats and backups kept in India', available: false },
      { label: 'No Sutra badge', available: false },
      { label: 'Server API with secret keys', available: true },
      { label: '"Continue on WhatsApp" button', available: false },
      { label: 'Weekly email summary', available: false },
      { label: 'Rental starter pack: ready FAQ templates', available: false },
      { label: 'Team invites (up to 50 people)', available: false },
      { label: 'AI summaries (optional: text goes to an outside AI service, charged at cost + 10%)', available: false },
      { label: 'WhatsApp routing (Meta\'s message fees at cost + 10%)', available: false },
      { label: 'Lead webhooks', available: false },
      { label: 'CSV export of leads and questions', available: false },
      { label: 'Custom domain for your share page', available: false },
      { label: 'White label: your brand only, emails from your own domain', available: false },
      { label: 'Negotiated, signed agreement', available: false },
    ],
  },
];

export const PLANS: PlanCatalogue = {
  currency: 'INR',
  gstNote: 'Prices exclude GST, which will be added if and when applicable.',
  answersNote: 'No per-answer AI charges: answers are included in your plan.',
  dpaNote: 'Our standard data-processing addendum applies to every plan.',
  trialDays: 14,
  pausedRetentionDays: 60,
  usage: { alertsAt: [0.8, 1], graceShare: 0.25, graceMinAnswers: 100, carryOverMonths: 1 },
  display: { seatsVisible: false },
  plans: PLAN_LIST,
  answerPacks: [
    { id: 'answers-1000', name: '1,000 extra answers (valid 12 months)', price: 299, period: 'one-time', validMonths: 12, answers: 1000 },
    { id: 'answers-5000', name: '5,000 extra answers (valid 12 months)', price: 999, period: 'one-time', validMonths: 12, answers: 5000 },
  ],
  storagePacks: [
    { id: 'storage-10gb', name: '10 GB extra file storage', price: 399, period: 'monthly', storageBytes: 10737418240, onlinePurchase: false },
    { id: 'storage-50gb', name: '50 GB extra file storage', price: 1499, period: 'monthly', storageBytes: 53687091200, onlinePurchase: false },
  ],
  onboarding: {
    price: 14999,
    scope:
      'Fixed scope, one assistant: we upload and clean up your documents (up to 50 files or 500 text pages), write or tune up to 40 FAQs, set the chat in your colours and install it on one website. No acceptance test and no custom work. Anything more is quoted in writing first, at ₹1,800 an hour or ₹14,400 a day.',
  },
};

/** The trial's limits (plans.md §2). plans.json carries only trialDays. */
export const TRIAL_LIMITS = {
  answersTotal: 500,
  indexedPages: 500,
  storageBytes: 1073741824,
  ocrPages: 100,
  assistants: 1,
  seats: 1,
  maxFileBytes: 104857600,
} as const;

export const SERVER_API_FEATURE = 'Server API with secret keys';

export function planById(id: PlanId): Plan {
  const plan = PLANS.plans.find((p) => p.id === id);
  if (!plan) throw new Error(`Unknown plan ${id}`);
  return plan;
}

export function isPlanId(x: unknown): x is PlanId {
  return typeof x === 'string' && (PLAN_IDS as readonly string[]).includes(x);
}

export function isBillingPeriod(x: unknown): x is BillingPeriod {
  return typeof x === 'string' && (BILLING_PERIODS as readonly string[]).includes(x);
}

export function isAnswerPackId(x: unknown): x is AnswerPackId {
  return x === 'answers-1000' || x === 'answers-5000';
}

export function isStoragePackId(x: unknown): x is StoragePackId {
  return x === 'storage-10gb' || x === 'storage-50gb';
}

export function periodMonths(period: BillingPeriod): 1 | 3 | 12 {
  return period === 'monthly' ? 1 : period === 'quarterly' ? 3 : 12;
}

/** Money travels as whole paise; the catalogue holds whole rupees. */
export function pricePaise(plan: PlanId, period: BillingPeriod): number {
  return planById(plan).price[period] * 100;
}

/** RBI e-mandate framework: a recurring debit above this needs the customer's approval every time (plans.md §9.3). */
export const AUTO_DEBIT_LIMIT_RUPEES = 15000;

/** The plan's price for the period is at most AUTO_DEBIT_LIMIT_RUPEES, so it can renew by subscription.
 *  False for Pro and Business quarterly and Growth, Pro and Business annual: those are paid by request. */
export function autoDebitAllowed(plan: PlanId, period: BillingPeriod): boolean {
  return planById(plan).price[period] <= AUTO_DEBIT_LIMIT_RUPEES;
}

const RUPEES = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });

/** "₹1,19,990": en-IN grouping, no paise. */
export function formatRupees(rupees: number): string {
  return RUPEES.format(rupees);
}

/** Features available now on this plan (what /pricing may show). */
export function availableFeatures(plan: PlanId): PlanFeature[] {
  return planById(plan).features.filter((f) => f.available);
}

/** Listed for the plan and available now. */
export function hasFeature(plan: PlanId, label: string): boolean {
  return planById(plan).features.some((f) => f.label === label && f.available);
}
