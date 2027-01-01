// How often sign-in may be used (design §5). Generous per address, because a mobile operator can be one address; `null` = unknown, not limited.

import { TokenBucket } from '../tokenBucket';

/** [at once, then per second] */
type Rate = readonly [number, number];

export const ACCOUNT_LIMITS = {
  start: { address: [60, 1], server: [300, 20] },
  callback: { address: [60, 1], server: [300, 20] }, // and exchange
  account: { address: [240, 4], server: null }, // and sign out
  change: { address: [30, 0.5], server: null }, // per account, not per address
  notice: { address: null, server: [60, 5] },
} as const satisfies Record<string, { address: Rate | null; server: Rate | null }>;
export type AccountLimit = keyof typeof ACCOUNT_LIMITS;

const MAX_REMEMBERED = 20_000;
const SWEEP_INTERVAL_MS = 10_000;

export class RateLimits {
  private readonly buckets = new Map<string, TokenBucket>();
  private lastSweep = Number.NEGATIVE_INFINITY;

  constructor(private readonly maxRemembered = MAX_REMEMBERED) {}

  get size(): number {
    return this.buckets.size;
  }

  /** false: too often. `who`: the address, or the account for 'change'. */
  take(what: AccountLimit, who: string | null, now: number): boolean {
    const { address, server } = ACCOUNT_LIMITS[what];
    // First the caller's own limit, so one caller who is refused anyway does not use up what the others share.
    if (address && who !== null && !(this.bucket(`${what} ${who}`, address, now)?.take(now) ?? true)) return false;
    return !server || (this.bucket(what, server, now)?.take(now) ?? true);
  }

  private bucket(key: string, [burst, rate]: Rate, now: number): TokenBucket | null {
    let b = this.buckets.get(key);
    if (b) return b;
    if (Math.abs(now - this.lastSweep) >= SWEEP_INTERVAL_MS) {
      this.lastSweep = now;
      for (const [k, old] of this.buckets) if (old.isFull(now)) this.buckets.delete(k);
    }
    // The few for the whole server have no address in their key and always fit.
    if (this.buckets.size >= this.maxRemembered && key.includes(' ')) return null;
    b = new TokenBucket(rate, burst, now);
    this.buckets.set(key, b);
    return b;
  }
}
