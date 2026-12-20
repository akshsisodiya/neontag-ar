// Claim bookkeeping for the local player's bonus target (ADR-0034, SPEC §7.3): one claim shot in flight per target,
// a retry when no answer came within BONUS_CLAIM_TIMEOUT_MS, at most BONUS_CLAIM_TRIES per target, and the id of the
// last target that ended here so it is never shown again while the authority still lists it (its 300 ms grace).
//
// Pure and allocation-free: time comes in as arguments (performance.now() ms).

/** A claim shot without an answer this long may be retried. */
export const BONUS_CLAIM_TIMEOUT_MS = 700;
/** Claim shots per bonus target; after the last one times out the target ends locally (`step` → 'exhausted'). */
export const BONUS_CLAIM_TRIES = 3;

export class BonusClaimTracker {
  /** The target the counters belong to (0 = none). */
  id = 0;
  tries = 0;
  pending = false;
  sentAt = Number.NEGATIVE_INFINITY;
  /** The last target id that ended here. */
  doneId = 0;

  /** A new target: fresh counters. */
  begin(id: number): void {
    this.id = id;
    this.tries = 0;
    this.pending = false;
    this.sentAt = Number.NEGATIVE_INFINITY;
  }

  /** The target `id` ended here (claimed, expired, withdrawn): never shown again. */
  end(id: number): void {
    if (id > 0) this.doneId = id;
    this.pending = false;
  }

  /** `id` ended here before (the authority may still list it for its grace). */
  isDone(id: number): boolean {
    return id > 0 && id === this.doneId;
  }

  /** A claim for `id` may be sent now: nothing in flight and tries left. */
  canClaim(id: number): boolean {
    return id > 0 && id === this.id && !this.pending && this.tries < BONUS_CLAIM_TRIES;
  }

  /** A claim shot for the current id went out. */
  sent(now: number): void {
    this.tries++;
    this.pending = true;
    this.sentAt = now;
  }

  /** No more claims can be sent for the current id (every try used and none in flight). */
  get exhausted(): boolean {
    return this.tries >= BONUS_CLAIM_TRIES && !this.pending;
  }

  /**
   * Call every frame. 'retry' = the claim in flight timed out and another may be sent; 'exhausted' = it timed out
   * and it was the last try (the caller ends the target locally); null = nothing changed.
   */
  step(now: number): 'retry' | 'exhausted' | null {
    if (!this.pending || now - this.sentAt <= BONUS_CLAIM_TIMEOUT_MS) return null;
    this.pending = false;
    return this.tries >= BONUS_CLAIM_TRIES ? 'exhausted' : 'retry';
  }
}

/** The server's bonus weapon as the snapshot lists it (shared/protocol SpecialWeaponState). */
export interface HeldSpecial {
  weapon: string;
  until: number;
  charges: number;
}

/**
 * The bonus weapon the server still holds for the local player that the weapon state lacks, or null. A game screen
 * mounted after the claim (a reload or resume within the grace, back from Calibrate) has a fresh weapon state and
 * never saw the `bonus_claimed`: it seeds the weapon from the snapshot once. `seededUntil` is the `until` already
 * given to the weapon state (from `bonus_claimed` or an earlier seed), so a weapon the client used up or that
 * timed out locally is not handed back by a snapshot that has not caught up yet.
 */
export function specialToResume<T extends HeldSpecial>(
  special: T | null,
  alive: boolean,
  phase: string | null,
  held: boolean,
  seededUntil: number,
  serverNow: number,
): T | null {
  if (!special || held || !alive || phase !== 'playing') return null;
  if (!(special.charges > 0) || !(special.until > serverNow) || special.until === seededUntil) return null;
  return special;
}
