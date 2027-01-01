// What the server remembers during a sign-in: nothing but a sealed cookie until the person is back, and then, for the phone apps, a code that
// works once (ADR-0059 points 3 and 5).

import { timingSafeEqual } from 'node:crypto';
import { isAuthProvider, isKey, type AuthProvider, type StartRequest } from '../../shared/account';
import type { Flow } from './providers';
import type { Sealer } from './seal';
import { FLOW_LIFE_MS, randomKey, sha256 } from './sessions';

export interface FlowState extends Flow {
  provider: AuthProvider;
  client: StartRequest;
  at: number;
}

export const newFlow = (provider: AuthProvider, client: StartRequest, now: number): FlowState => ({
  provider, client, at: now, state: randomKey(), nonce: randomKey(), verifier: randomKey(),
});

export const sealFlow = (sealer: Sealer, flow: FlowState): Buffer => sealer.seal('flow', JSON.stringify(flow));

export function openFlow(sealer: Sealer, cookie: string | null): FlowState | null {
  const text = cookie && /^[A-Za-z0-9_-]{1,2000}$/.test(cookie) ? sealer.open('flow', Buffer.from(cookie, 'base64url')) : null;
  if (text === null) return null;
  // Only this server can have sealed it; the check is for a cookie from another version of it.
  const f = JSON.parse(text) as Partial<FlowState>;
  const ok = isAuthProvider(f.provider) && isKey(f.state) && isKey(f.nonce) && isKey(f.verifier) && typeof f.at === 'number' && typeof f.client === 'object';
  return ok ? (f as FlowState) : null;
}

export const isExpired = (flow: FlowState, now: number): boolean => now - flow.at > FLOW_LIFE_MS;

export function sameText(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

const CODE_LIFE_MS = 120_000;
const MAX_CODES = 10_000;

interface Handover {
  accountId: string;
  challenge: string;
  at: number;
}

/** Codes that bring a finished sign-in from the browser into the phone app. Kept in memory: after a restart the player taps again. */
export class HandoverCodes {
  private readonly codes = new Map<string, Handover>();

  constructor(private readonly max = MAX_CODES) {}

  /** null: too many are open. */
  issue(accountId: string, challenge: string, now: number): string | null {
    this.sweep(now);
    if (this.codes.size >= this.max) return null;
    const code = randomKey();
    this.codes.set(sha256(code).toString('hex'), { accountId, challenge, at: now });
    return code;
  }

  /** The account, when code and verifier fit. The code is used up in any case. `restore` puts it back when the database failed meanwhile. */
  redeem(code: string, verifier: string, now: number): { accountId: string; restore: () => void } | null {
    const key = sha256(code).toString('hex');
    const h = this.codes.get(key);
    this.codes.delete(key);
    if (!h || now - h.at > CODE_LIFE_MS || !sameText(sha256(verifier).toString('base64url'), h.challenge)) return null;
    return { accountId: h.accountId, restore: () => void this.codes.set(key, h) };
  }

  /** Oldest first, so it stops at the first young one. */
  sweep(now: number): void {
    for (const [key, h] of this.codes) {
      if (now - h.at <= CODE_LIFE_MS) break;
      this.codes.delete(key);
    }
  }
}
