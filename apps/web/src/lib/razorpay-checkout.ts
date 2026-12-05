'use client';
import type { OrderCheckout, SubscriptionCheckout } from '@sutra/shared';

/** The parts of Razorpay's Checkout we use, declared here so nothing is typed loosely. */
interface RazorpayOptions {
  key: string;
  name: string;
  description: string;
  subscription_id?: string;
  order_id?: string;
  amount?: number;
  currency?: string;
  prefill: { name: string; email: string };
  notes: Record<string, string>;
  theme: { color: string };
  handler: () => void;
  modal: { ondismiss: () => void };
}
interface RazorpayFailure {
  error?: { description?: string; reason?: string };
}
interface RazorpayInstance {
  open(): void;
  on(event: 'payment.failed', cb: (r: RazorpayFailure) => void): void;
}
type RazorpayCtor = new (opts: RazorpayOptions) => RazorpayInstance;

export type CheckoutResult = 'paid' | 'dismissed' | { failed: string };

/** Loads nothing itself: the billing page renders <Script src="https://checkout.razorpay.com/v1/checkout.js">.
 *  The result only starts polling: the plan changes when the API has verified Razorpay's webhook. */
export function openCheckout(opts: SubscriptionCheckout | OrderCheckout, theme: { color: string }): Promise<CheckoutResult> {
  const Razorpay = (window as unknown as { Razorpay?: RazorpayCtor }).Razorpay;
  if (!Razorpay) return Promise.resolve({ failed: 'The payment window did not load. Please reload the page and try again.' });
  return new Promise((resolve) => {
    let settled = false;
    const done = (r: CheckoutResult) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    const rzp = new Razorpay({
      key: opts.keyId,
      name: opts.name,
      description: opts.description,
      ...(opts.kind === 'subscription' ? { subscription_id: opts.subscriptionId } : { order_id: opts.orderId, amount: opts.amount, currency: opts.currency }),
      prefill: opts.prefill,
      notes: opts.notes,
      theme,
      handler: () => done('paid'),
      modal: { ondismiss: () => done('dismissed') },
    });
    rzp.on('payment.failed', (r) => done({ failed: r.error?.description ?? 'The payment did not go through.' }));
    rzp.open();
  });
}
