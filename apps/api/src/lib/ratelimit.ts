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
};
