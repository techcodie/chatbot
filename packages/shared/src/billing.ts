/** Plans and billing: the API contracts shared by the API and the dashboard (types only). */
import type { AnswerPackId, Availability, BillingMode, BillingPeriod, BillingStatus, PlanId, StoragePackId } from './plans';

export type PauseReason = 'trial_ended' | 'payment' | 'cancelled' | 'admin';
export interface PublicBillingConfig {
  mode: BillingMode;
}

export type BillingAlertKind =
  | 'paused'
  | 'past_due'
  | 'limited'
  | 'storage_full'
  | 'pages_full'
  | 'answers_grace'
  | 'trial_ending'
  | 'answers_80';
/** date: paused → deleteAfter; past_due → pauseAfter; limited → when answers come back; trial_ending → trialEndsAt;
 *  answers_80 → likely date of reaching 100% (or null). count: answers_grace → free answers left; trial_ending → days
 *  left; answers_80 → percent used (floored). */
export interface BillingAlert {
  kind: BillingAlertKind;
  date: string | null;
  count: number | null;
}

export interface UsageMeter {
  used: number;
  limit: number;
}
export interface AnswerUsage {
  used: number;
  allowance: number;
  carried: number;
  packsUsed: number;
  packsLeft: number;
  grace: number;
  /** allowance + carried + packsUsed + packsLeft */
  paid: number;
  /** paid + grace: lead-capture starts here */
  limitAt: number;
  monthStartsAt: string;
  monthEndsAt: string;
  likelyFullOn: string | null;
}
export interface WorkspaceBilling {
  mode: 'manual' | 'razorpay';
  /** The sample workspace: usage null, alerts empty. */
  exempt: boolean;
  /** Effective status (computed from the dates). */
  status: BillingStatus;
  availability: Availability;
  plan: PlanId | null;
  period: BillingPeriod | null;
  trialEndsAt: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  pastDueSince: string | null;
  pauseAfter: string | null;
  pausedAt: string | null;
  pauseReason: PauseReason | null;
  deleteAfter: string | null;
  /** answers and ocr are null while paused: no usage month runs then. */
  usage: {
    answers: AnswerUsage | null;
    storage: UsageMeter & { packs: number };
    pages: UsageMeter;
    ocr: UsageMeter | null;
    assistants: UsageMeter;
    seats: UsageMeter;
  } | null;
  /** A live provider subscription pays for this plan (razorpay mode). */
  hasSubscription: boolean;
  /** Unexpired only. */
  answerPacks: { id: string; pack: AnswerPackId; answers: number; used: number; expiresAt: string }[];
  /** Active only. */
  storagePacks: { id: string; pack: StoragePackId; bytes: number; endsAt: string }[];
  /** An authorised change at renewal. */
  next: { plan: PlanId; period: BillingPeriod; startsAt: string } | null;
  /** Every alert that applies, highest priority first. */
  alerts: BillingAlert[];
  /** BILLING_MANUAL_NOTE, or null when empty. Shown in manual mode, and in razorpay mode next to the plans paid by
   *  request (autoDebitAllowed false). */
  manualNote: string | null;
  /** The address inside MAIL_FROM, for every "write to us". */
  contactEmail: string;
  openRequest: {
    kind: 'plan' | 'pack' | 'storage';
    plan: PlanId | null;
    period: BillingPeriod | null;
    pack: AnswerPackId | StoragePackId | null;
    createdAt: string;
  } | null;
  /** Razorpay mode, keys set, provider plans present for every autoDebitAllowed plan and period. */
  canPayOnline: boolean;
}
export type BillingState = { mode: 'off' } | WorkspaceBilling;

export interface CheckoutBody {
  plan: PlanId;
  period: BillingPeriod;
}
export interface PackCheckoutBody {
  pack: AnswerPackId;
}
export interface SubscriptionCheckout {
  kind: 'subscription';
  keyId: string;
  subscriptionId: string;
  name: string;
  description: string;
  prefill: { name: string; email: string };
  notes: Record<string, string>;
  startsAt: string | null;
}
export interface OrderCheckout {
  kind: 'order';
  keyId: string;
  orderId: string;
  amount: number;
  currency: 'INR';
  name: string;
  description: string;
  prefill: { name: string; email: string };
  notes: Record<string, string>;
}
export type PlanRequestBody =
  | { kind: 'plan'; plan: PlanId; period: BillingPeriod; note?: string }
  | { kind: 'pack'; pack: AnswerPackId; note?: string }
  | { kind: 'storage'; pack: StoragePackId; note?: string };
export interface PlanRequestReply {
  ok: true;
  request: NonNullable<WorkspaceBilling['openRequest']>;
}
