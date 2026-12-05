/**
 * Load tests only: `SUTRA_RATE_LIMITS=off` lets one machine play many visitors. It is refused when
 * NODE_ENV is production, so a deployed server always enforces its limits.
 */
const limitsOff = process.env.SUTRA_RATE_LIMITS === 'off' && process.env.NODE_ENV !== 'production';
if (process.env.SUTRA_RATE_LIMITS === 'off' && process.env.NODE_ENV === 'production') console.warn('SUTRA_RATE_LIMITS=off is ignored in production.');

/** In-memory token buckets (one API instance). Each key refills `perMinute` tokens per minute. */
export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly perMinute: number,
    private readonly burst: number,
  ) {
    setInterval(() => this.sweep(), 60_000).unref();
  }

  /** Returns 0 if allowed, otherwise seconds until a token is available. */
  take(key: string, cost = 1): number {
    if (limitsOff) return 0;
    const now = Date.now();
    const b = this.buckets.get(key) ?? { tokens: this.burst, at: now };
    const refill = ((now - b.at) / 60_000) * this.perMinute;
    b.tokens = Math.min(this.burst, b.tokens + refill);
    b.at = now;
    if (b.tokens >= cost) {
      b.tokens -= cost;
      this.buckets.set(key, b);
      return 0;
    }
    this.buckets.set(key, b);
    return Math.ceil(((cost - b.tokens) / this.perMinute) * 60);
  }

  private sweep(): void {
    const cutoff = Date.now() - 10 * 60_000;
    for (const [k, b] of this.buckets) if (b.at < cutoff) this.buckets.delete(k);
  }
}

export const limits = {
  askPerKey: new RateLimiter(120, 40),
  askPerIp: new RateLimiter(30, 15),
  secretKey: new RateLimiter(300, 60),
  login: new RateLimiter(10, 10),
  signup: new RateLimiter(5, 5),
  handoff: new RateLimiter(6, 3),
  transcribe: new RateLimiter(20, 10),
  suggest: new RateLimiter(240, 60),
  /** "Match my website", per workspace: each scan fetches a page, its stylesheets and an icon from the web. */
  brandScan: new RateLimiter(6, 6),
  /** Per workspace: each export reads every row of the workspace. */
  exportData: new RateLimiter(2, 2),
  /** Per workspace (plans and billing, stage 2). */
  billingCheckout: new RateLimiter(1, 5),
  /** Its own bucket: a few failed checkouts must never stop the owner cancelling. */
  billingCancel: new RateLimiter(1, 5),
  billingRequest: new RateLimiter(1, 3),
  /** Per workspace, billing modes only: playground answers are never counted, so they are limited instead. */
  playground: new RateLimiter(20, 20),
  /** Billing modes only: "not helpful" can take an answer off the month, so votes are rate-limited. */
  feedbackPerIp: new RateLimiter(30, 10),
  feedbackPerBot: new RateLimiter(120, 40),
};
