import { describe, expect, it } from 'vitest';
import { BONUS_CLAIM_TIMEOUT_MS, BONUS_CLAIM_TRIES, BonusClaimTracker, specialToResume } from './bonusClaim';

describe('BonusClaimTracker', () => {
  it('one claim in flight per target', () => {
    const c = new BonusClaimTracker();
    c.begin(5);
    expect(c.canClaim(5)).toBe(true);
    expect(c.canClaim(6)).toBe(false); // another id
    c.sent(1000);
    expect(c.canClaim(5)).toBe(false);
    expect(c.step(1000 + BONUS_CLAIM_TIMEOUT_MS)).toBeNull(); // not yet
    expect(c.canClaim(5)).toBe(false);
  });

  it('retries after the timeout, at most BONUS_CLAIM_TRIES, then reports exhausted once', () => {
    const c = new BonusClaimTracker();
    c.begin(5);
    let t = 0;
    const results: Array<string | null> = [];
    for (let i = 0; i < BONUS_CLAIM_TRIES; i++) {
      expect(c.canClaim(5)).toBe(true);
      c.sent(t);
      t += BONUS_CLAIM_TIMEOUT_MS + 1;
      results.push(c.step(t));
    }
    expect(results).toEqual([...Array(BONUS_CLAIM_TRIES - 1).fill('retry'), 'exhausted']);
    expect(c.exhausted).toBe(true);
    expect(c.canClaim(5)).toBe(false);
    expect(c.step(t + 5000)).toBeNull();
  });

  it('a new id resets the counters', () => {
    const c = new BonusClaimTracker();
    c.begin(5);
    for (let i = 0; i < BONUS_CLAIM_TRIES; i++) {
      c.sent(i * 1000);
      c.step(i * 1000 + BONUS_CLAIM_TIMEOUT_MS + 1);
    }
    expect(c.exhausted).toBe(true);
    c.begin(6);
    expect(c.exhausted).toBe(false);
    expect(c.canClaim(6)).toBe(true);
    expect(c.tries).toBe(0);
  });

  it('an ended id is remembered (never shown again) and clears the claim in flight', () => {
    const c = new BonusClaimTracker();
    c.begin(5);
    c.sent(0);
    c.end(5);
    expect(c.isDone(5)).toBe(true);
    expect(c.isDone(6)).toBe(false);
    expect(c.isDone(0)).toBe(false);
    expect(c.pending).toBe(false);
    expect(c.step(10_000)).toBeNull();
  });
});

describe('specialToResume (bonus weapon after a remount / resume)', () => {
  const nova = { weapon: 'nova', until: 20_000, charges: 4 };
  it('seeds a weapon the server holds and the weapon state lacks', () => {
    expect(specialToResume(nova, true, 'playing', false, 0, 10_000)).toBe(nova);
  });
  it('not when already held, seeded, dead, outside playing, out of charges or out of time', () => {
    expect(specialToResume(nova, true, 'playing', true, 0, 10_000)).toBeNull();
    expect(specialToResume(nova, true, 'playing', false, 20_000, 10_000)).toBeNull(); // used up / dropped locally
    expect(specialToResume(nova, false, 'playing', false, 0, 10_000)).toBeNull();
    expect(specialToResume(nova, true, 'countdown', false, 0, 10_000)).toBeNull();
    expect(specialToResume({ ...nova, charges: 0 }, true, 'playing', false, 0, 10_000)).toBeNull();
    expect(specialToResume(nova, true, 'playing', false, 0, 20_000)).toBeNull();
    expect(specialToResume(null, true, 'playing', false, 0, 10_000)).toBeNull();
  });
  it('a refreshed weapon (new until) is seeded again', () => {
    expect(specialToResume({ ...nova, until: 35_000 }, true, 'playing', false, 20_000, 21_000)).not.toBeNull();
  });
});
