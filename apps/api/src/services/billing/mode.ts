/** Which billing mode the server runs, and recording it so a switch-on moves the trials (spec §1.3). */
import type { BillingMode } from '@sutra/shared';
import type { Sql, TxSql } from '@sutra/db';
import { config } from '../../config';
import { createLogger } from '../../log';

/** config.billing.mode, read now (tests change it). */
export function billingMode(): BillingMode {
  return config.billing.mode;
}

export function billingOn(): boolean {
  return billingMode() !== 'off';
}

/** Test and live keys keep separate provider plan ids, so test ids can never reach live Checkout. */
export function razorpayAccountMode(): 'test' | 'live' | null {
  const id = config.billing.razorpayKeyId;
  if (id.startsWith('rzp_test_')) return 'test';
  if (id.startsWith('rzp_live_')) return 'live';
  return null;
}

/** True when a subscription row was made with the other key mode (a test row after going live). With no keys set the
 *  mode is unknown, and every row still counts: Razorpay may charge any of them. */
export function otherKeyMode(accountMode: string): boolean {
  const mode = razorpayAccountMode();
  return !!mode && mode !== accountMode;
}

export function razorpayReady(): boolean {
  const b = config.billing;
  return b.mode === 'razorpay' && !!b.razorpayKeyId && !!b.razorpayKeySecret && !!b.razorpayWebhookSecret;
}

/** The address inside MAIL_FROM ("Sutra <hello@…>" → "hello@…"). Customers see it on every email already. */
export function contactEmail(): string {
  const from = config.mailFrom.trim();
  const m = /<([^>]+)>/.exec(from);
  return (m?.[1] ?? from).trim();
}

/** Where plan requests go. BILLING_ADMIN_EMAIL may be a private inbox, so it is never shown to customers. */
export function adminEmail(): string {
  return config.billing.adminEmail || contactEmail();
}

/**
 * Stores the mode in billing_settings. On a switch from off (or from no row) to on, also records switched_on_at and
 * moves every running or ended trial to end at least 14 days from now, so switching billing on pauses nobody at
 * once, however late it happens. Called once at start by routes/billing.ts and by the worker, which start together:
 * hence the advisory lock.
 */
export async function recordMode(sql: Sql, now: Date): Promise<{ switchedOn: boolean; trialsMoved: number }> {
  const mode = billingMode();
  const out = await sql.begin(async (tx: TxSql) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('billing:mode'))`;
    const [row] = await tx<{ mode: BillingMode }[]>`SELECT mode FROM billing_settings WHERE id = 1`;
    let switchedOn = false;
    let trialsMoved = 0;
    if (mode !== 'off' && (!row || row.mode === 'off')) {
      switchedOn = true;
      const moved = await tx`
        UPDATE workspaces SET trial_ends_at = greatest(trial_ends_at, ${now}::timestamptz + interval '14 days')
        WHERE NOT is_sample AND plan IS NULL AND billing_status = 'trialing'`;
      trialsMoved = moved.count;
      await tx`
        INSERT INTO billing_settings (id, mode, switched_on_at, updated_at) VALUES (1, ${mode}, ${now}, ${now})
        ON CONFLICT (id) DO UPDATE SET mode = EXCLUDED.mode, switched_on_at = EXCLUDED.switched_on_at, updated_at = EXCLUDED.updated_at`;
    } else {
      await tx`
        INSERT INTO billing_settings (id, mode, updated_at) VALUES (1, ${mode}, ${now})
        ON CONFLICT (id) DO UPDATE SET mode = EXCLUDED.mode, updated_at = EXCLUDED.updated_at`;
    }
    return { switchedOn, trialsMoved };
  });
  if (out.switchedOn) createLogger('sutra-billing').info({ trialsMoved: out.trialsMoved }, 'billing switched on');
  return out;
}
