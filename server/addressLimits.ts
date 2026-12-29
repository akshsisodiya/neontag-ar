// Limits per client address (ADR-0046, follow-up of ADR-0017). They are generous on purpose: one address can be a whole Wi-Fi or
// thousands of customers of a mobile operator. `null` as the address means unknown and is never limited; the limits for the whole
// server and per connection still hold.

import { createHmac, randomBytes } from 'node:crypto';
import { TokenBucket } from './tokenBucket';

export interface AddressLimitValues {
  /** Game sockets in a room: 50 full rooms. Over it, `create` and `join` are refused, never `resume`. */
  maxInRoom: number;
  /** Game sockets not in a room (home screen, reconnecting). Over it, the oldest one is closed for the new one. */
  maxWaiting: number;
  /** Sockets of the hidden movement test: several full tests. */
  maxTestSockets: number;
  /** New rooms: this many at once, then so many per second. */
  createBurst: number;
  createPerSec: number;
  /** Wrong room codes of `join`: this many at once, then so many per second. */
  joinFailureBurst: number;
  joinFailurePerSec: number;
  /** Addresses remembered at the same time. Beyond that, new addresses are not limited. */
  maxAddresses: number;
}

export const DEFAULT_ADDRESS_LIMITS: AddressLimitValues = {
  maxInRoom: 400,
  maxWaiting: 400,
  maxTestSockets: 30,
  createBurst: 30,
  createPerSec: 0.5,
  joinFailureBurst: 120,
  joinFailurePerSec: 2,
  maxAddresses: 20_000,
};

const SWEEP_INTERVAL_MS = 10_000;

/** What the limits need to know of a game socket. */
export interface LimitedConnection {
  readonly inRoom: boolean;
}

interface Entry {
  /** Game sockets, oldest first. */
  connections: Set<LimitedConnection>;
  testSockets: number;
  creates: TokenBucket;
  joinFailures: TokenBucket;
}

export class AddressLimits {
  private readonly entries = new Map<string, Entry>();
  private readonly limits: AddressLimitValues;
  /** New at every start: tags cannot be turned back into addresses or followed across restarts. */
  private readonly secret = randomBytes(32);
  private lastSweep = Number.NEGATIVE_INFINITY;

  constructor(limits: Partial<AddressLimitValues> = {}) {
    this.limits = { ...DEFAULT_ADDRESS_LIMITS, ...limits };
  }

  get size(): number {
    return this.entries.size;
  }

  /**
   * Counts a new game socket. A new socket is never refused: it may be a player coming back into a running match, which is only
   * known after its `resume`. When too many are waiting outside a room, returns the oldest of those, which the caller has to close.
   */
  connect<T extends LimitedConnection>(key: string | null, connection: T, now: number): T | null {
    const e = this.entry(key, now);
    if (!e) return null;
    let waiting = 0;
    let oldest: LimitedConnection | null = null;
    for (const c of e.connections) {
      if (c.inRoom) continue;
      waiting++;
      oldest ??= c;
    }
    e.connections.add(connection);
    if (!oldest || waiting < this.limits.maxWaiting) return null;
    e.connections.delete(oldest);
    return oldest as T;
  }

  disconnect(key: string | null, connection: LimitedConnection): void {
    if (key !== null) this.entries.get(key)?.connections.delete(connection);
  }

  /** The address already has all the players in rooms it may have. */
  roomsFull(key: string | null): boolean {
    const e = key === null ? undefined : this.entries.get(key);
    if (!e || e.connections.size < this.limits.maxInRoom) return false;
    let inRoom = 0;
    for (const c of e.connections) if (c.inRoom) inRoom++;
    return inRoom >= this.limits.maxInRoom;
  }

  /** Counts a new socket of the movement test and returns what to call once when it is gone; null when the address has too many. */
  connectTest(key: string | null, now: number): (() => void) | null {
    const e = this.entry(key, now);
    if (!e) return () => undefined;
    if (e.testSockets >= this.limits.maxTestSockets) return null;
    e.testSockets++;
    return () => void e.testSockets--;
  }

  takeCreate(key: string | null, now: number): boolean {
    return this.entry(key, now)?.creates.take(now) ?? true;
  }

  joinBlocked(key: string | null, now: number): boolean {
    return key !== null && (this.entries.get(key)?.joinFailures.isEmpty(now) ?? false);
  }

  joinFailed(key: string | null, now: number): void {
    this.entry(key, now)?.joinFailures.take(now);
  }

  /** Forgets addresses without a socket whose limits are full again. Cheap to call often. */
  sweep(now: number): void {
    if (Math.abs(now - this.lastSweep) < SWEEP_INTERVAL_MS) return;
    this.lastSweep = now;
    for (const [key, e] of this.entries) {
      if (e.connections.size === 0 && e.testSockets === 0 && e.creates.isFull(now) && e.joinFailures.isFull(now)) this.entries.delete(key);
    }
  }

  /** Short name of an address for logs and /healthz?client. */
  tag(key: string): string {
    return createHmac('sha256', this.secret).update(key).digest('hex').slice(0, 8);
  }

  private entry(key: string | null, now: number): Entry | null {
    if (key === null) return null;
    let e = this.entries.get(key);
    if (!e) {
      if (this.entries.size >= this.limits.maxAddresses) this.sweep(now);
      if (this.entries.size >= this.limits.maxAddresses) return null;
      const l = this.limits;
      e = {
        connections: new Set(),
        testSockets: 0,
        creates: new TokenBucket(l.createPerSec, l.createBurst, now),
        joinFailures: new TokenBucket(l.joinFailurePerSec, l.joinFailureBurst, now),
      };
      this.entries.set(key, e);
    }
    return e;
  }
}
