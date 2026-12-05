// Server only: imported by server components, never by a client component.
import type { BillingMode, PublicBillingConfig } from '@sutra/shared';

/** The API's billing mode for server components. The API is the one switch (BILLING_MODE in its .env): the web
 *  container gets no .env, and a NEXT_PUBLIC_ value would be fixed when the image is built. */
const API = process.env.SUTRA_API_URL ?? `http://127.0.0.1:${process.env.API_PORT ?? 4801}`;
const FRESH_MS = 60_000;
const RETRY_MS = 5_000;

let mode: BillingMode | null = null;
let nextRefreshAt = 0;
let refreshing: Promise<BillingMode | null> | null = null;

function isMode(x: unknown): x is BillingMode {
  return x === 'off' || x === 'manual' || x === 'razorpay';
}

async function fetchMode(): Promise<BillingMode | null> {
  try {
    const res = await fetch(`${API}/v1/billing/public`, { cache: 'no-store', signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    const body = (await res.json()) as Partial<PublicBillingConfig>;
    return isMode(body.mode) ? body.mode : null;
  } catch {
    return null;
  }
}

/** One refresh at a time. A failure keeps the last mode and tries again after 5 s. */
function refresh(): Promise<BillingMode | null> {
  refreshing ??= fetchMode()
    .then((m) => {
      if (m) mode = m;
      nextRefreshAt = Date.now() + (m ? FRESH_MS : RETRY_MS);
      return m;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

/** Kept in the process: after 60 s it still returns the cached mode at once and refreshes it in the background.
 *  Only a call with no mode yet waits, at most 1.5 s; with no mode, any failure gives 'off', so while the API is
 *  starting the pricing page is missing rather than wrong. */
export async function getBillingMode(): Promise<BillingMode> {
  if (mode) {
    if (Date.now() >= nextRefreshAt) void refresh();
    return mode;
  }
  // No mode yet and the last try failed moments ago: answer 'off' at once rather than make every render wait again.
  if (nextRefreshAt && Date.now() < nextRefreshAt) return 'off';
  return (await refresh()) ?? 'off';
}
