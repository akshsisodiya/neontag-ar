import { describe, expect, it } from 'vitest';
import {
  absorbDamage,
  applyHeal,
  bonusDelay,
  catchupFactor,
  claimCheck,
  crowdFactor,
  rewardWeights,
  rollReward,
  shieldHpFor,
  standingFraction,
  type Rng,
} from './bonus';
import {
  BONUS_CLAIM_GRACE_MS,
  BONUS_FIRST_MAX_MS,
  BONUS_FIRST_MIN_MS,
  BONUS_INTERVAL_MAX_MS,
  BONUS_INTERVAL_MIN_MS,
  BONUS_MIN_CLAIM_MS,
  PRACTICE_BONUS_FIRST_MS,
  PRACTICE_BONUS_INTERVAL_MAX_MS,
  PRACTICE_BONUS_INTERVAL_MIN_MS,
  type RewardKind,
} from './constants';
import type { PlayerState } from './protocol';

/** Deterministic PRNG (mulberry32). */
function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fixed =
  (x: number): Rng =>
  () =>
    x;

type SP = Pick<PlayerState, 'id' | 'connected' | 'protocol' | 'kills' | 'bonusPoints' | 'team'>;
const sp = (id: string, kills: number, over: Partial<SP> = {}): SP => ({
  id,
  connected: true,
  protocol: 2,
  kills,
  bonusPoints: 0,
  team: null,
  ...over,
});

describe('bonusDelay', () => {
  it('first / next stay within their bounds for 2 players at the middle standing', () => {
    const rng = seeded(1);
    for (let i = 0; i < 2000; i++) {
      const f = bonusDelay(rng, 'first', 2, 0.5);
      expect(f).toBeGreaterThanOrEqual(BONUS_FIRST_MIN_MS);
      expect(f).toBeLessThanOrEqual(BONUS_FIRST_MAX_MS);
      const n = bonusDelay(rng, 'next', 2, 0.5);
      expect(n).toBeGreaterThanOrEqual(BONUS_INTERVAL_MIN_MS);
      expect(n).toBeLessThanOrEqual(BONUS_INTERVAL_MAX_MS);
    }
    expect(bonusDelay(fixed(0), 'next', 2, 0.5)).toBe(BONUS_INTERVAL_MIN_MS);
    expect(bonusDelay(fixed(0.999999999), 'next', 2, 0.5)).toBe(BONUS_INTERVAL_MAX_MS);
  });

  it('crowd factor: +5 % per connected player above 2, capped at x1.3', () => {
    expect(crowdFactor(1)).toBe(1);
    expect(crowdFactor(2)).toBe(1);
    expect(crowdFactor(4)).toBeCloseTo(1.1);
    expect(crowdFactor(8)).toBeCloseTo(1.3);
    expect(crowdFactor(50)).toBe(1.3);
    expect(crowdFactor(Number.NaN)).toBe(1);
    expect(bonusDelay(fixed(0), 'next', 8, 0.5)).toBe(Math.round(BONUS_INTERVAL_MIN_MS * 1.3));
  });

  it('catch-up: leader x1.15, last x0.85, middle x1', () => {
    expect(catchupFactor(0)).toBeCloseTo(1.15);
    expect(catchupFactor(1)).toBeCloseTo(0.85);
    expect(catchupFactor(0.5)).toBe(1);
    expect(catchupFactor(-3)).toBeCloseTo(1.15); // clamped
    expect(bonusDelay(fixed(0), 'next', 2, 0)).toBe(Math.round(BONUS_INTERVAL_MIN_MS * 1.15));
    expect(bonusDelay(fixed(0), 'next', 2, 1)).toBe(Math.round(BONUS_INTERVAL_MIN_MS * 0.85));
  });

  it('practice: fixed first delay, faster intervals, no crowd / catch-up', () => {
    expect(bonusDelay(fixed(0.7), 'first', 8, 0, true)).toBe(PRACTICE_BONUS_FIRST_MS);
    const rng = seeded(5);
    for (let i = 0; i < 500; i++) {
      const n = bonusDelay(rng, 'next', 8, 1, true);
      expect(n).toBeGreaterThanOrEqual(PRACTICE_BONUS_INTERVAL_MIN_MS);
      expect(n).toBeLessThanOrEqual(PRACTICE_BONUS_INTERVAL_MAX_MS);
    }
  });

  it('a broken rng cannot produce NaN delays', () => {
    expect(Number.isFinite(bonusDelay(fixed(Number.NaN), 'next', 2, Number.NaN))).toBe(true);
  });
});

describe('standingFraction', () => {
  it('FFA: 0 for the leader, 1 for the last, by score', () => {
    const ps = [sp('a', 3), sp('b', 1), sp('c', 0, { bonusPoints: 75 })];
    expect(standingFraction(ps, 'a', 'ffa')).toBe(0);
    expect(standingFraction(ps, 'b', 'ffa')).toBe(0.5); // 100 > 75
    expect(standingFraction(ps, 'c', 'ffa')).toBe(1);
  });

  it('ties are averaged; a lone or unknown player is 0.5', () => {
    const ps = [sp('a', 2), sp('b', 2), sp('c', 0)];
    expect(standingFraction(ps, 'a', 'ffa')).toBe(0.25);
    expect(standingFraction(ps, 'b', 'ffa')).toBe(0.25);
    expect(standingFraction(ps, 'c', 'ffa')).toBe(1);
    expect(standingFraction([sp('a', 0), sp('b', 0)], 'a', 'ffa')).toBe(0.5);
    expect(standingFraction([sp('a', 5)], 'a', 'ffa')).toBe(0.5);
    expect(standingFraction(ps, 'zzz', 'ffa')).toBe(0.5);
  });

  it('v1 and disconnected players are left out', () => {
    const ps = [sp('a', 1), sp('old', 9, { protocol: 1 }), sp('gone', 9, { connected: false }), sp('b', 0)];
    expect(standingFraction(ps, 'a', 'ffa')).toBe(0);
    expect(standingFraction(ps, 'b', 'ffa')).toBe(1);
    expect(standingFraction(ps, 'old', 'ffa')).toBe(0.5);
  });

  it('teams: by team points (given or computed); leading 0, trailing 1, tied 0.5', () => {
    const ps = [sp('a', 1, { team: 0 }), sp('b', 0, { team: 1, bonusPoints: 25 }), sp('c', 0, { team: 1 })];
    expect(standingFraction(ps, 'a', 'teams')).toBe(0);
    expect(standingFraction(ps, 'b', 'teams')).toBe(1);
    expect(standingFraction(ps, 'b', 'teams', [100, 300])).toBe(0);
    expect(standingFraction(ps, 'a', 'teams', [50, 50])).toBe(0.5);
    expect(standingFraction([sp('x', 0)], 'x', 'teams')).toBe(0.5); // no team
  });
});

describe('rewardWeights', () => {
  const base = { health: 50, maxHealth: 100, standing: 0.5, hasShield: false, hasSpecial: false, allowHeal: true };

  it('base weights at the middle standing and mid health', () => {
    expect(rewardWeights(base)).toEqual({ weapon: 40, shield: 30, heal: 30 });
  });

  it('heal: 0 without allowHeal or at >= 90 % health, doubled at <= 40 %', () => {
    expect(rewardWeights({ ...base, allowHeal: false }).heal).toBe(0);
    expect(rewardWeights({ ...base, health: 90 }).heal).toBe(0);
    expect(rewardWeights({ ...base, health: 100 }).heal).toBe(0);
    expect(rewardWeights({ ...base, health: 89 }).heal).toBe(30);
    expect(rewardWeights({ ...base, health: 40 }).heal).toBe(60);
    expect(rewardWeights({ ...base, health: 60, maxHealth: 150 }).heal).toBe(60);
  });

  it('weights of rewards already held are halved', () => {
    const w = rewardWeights({ ...base, hasShield: true, hasSpecial: true });
    expect(w.weapon).toBe(20);
    expect(w.shield).toBe(15);
  });

  it('catch-up on the weapon weight: 30 leading ... 50 last', () => {
    expect(rewardWeights({ ...base, standing: 0 }).weapon).toBe(30);
    expect(rewardWeights({ ...base, standing: 1 }).weapon).toBe(50);
  });
});

describe('rollReward', () => {
  it('follows the weights within 3 % over 10k rolls', () => {
    const rng = seeded(42);
    const weights: Record<RewardKind, number> = { weapon: 40, shield: 30, heal: 30 };
    const counts: Record<RewardKind, number> = { weapon: 0, shield: 0, heal: 0 };
    const n = 10_000;
    for (let i = 0; i < n; i++) counts[rollReward(rng, weights)]++;
    expect(Math.abs(counts.weapon / n - 0.4)).toBeLessThan(0.03);
    expect(Math.abs(counts.shield / n - 0.3)).toBeLessThan(0.03);
    expect(Math.abs(counts.heal / n - 0.3)).toBeLessThan(0.03);
  });

  it('never picks a zero weight; all zero / invalid -> shield', () => {
    const rng = seeded(7);
    for (let i = 0; i < 1000; i++) expect(rollReward(rng, { weapon: 1, shield: 1, heal: 0 })).not.toBe('heal');
    expect(rollReward(fixed(0.999999), { weapon: 1, shield: 0, heal: 0 })).toBe('weapon');
    expect(rollReward(fixed(0.5), { weapon: 0, shield: 0, heal: 0 })).toBe('shield');
    expect(rollReward(fixed(0.5), { weapon: Number.NaN, shield: -1, heal: 0 })).toBe('shield');
    expect(rollReward(fixed(0), { weapon: 0, shield: 0, heal: 5 })).toBe('heal');
  });
});

describe('absorbDamage / applyHeal / shieldHpFor', () => {
  it('absorbs up to the shield HP, overflow reaches health', () => {
    expect(absorbDamage(50, 20)).toEqual({ shielded: 20, toHealth: 0, shieldLeft: 30 });
    expect(absorbDamage(50, 70)).toEqual({ shielded: 50, toHealth: 20, shieldLeft: 0 });
    expect(absorbDamage(50, 50)).toEqual({ shielded: 50, toHealth: 0, shieldLeft: 0 });
    expect(absorbDamage(0, 30)).toEqual({ shielded: 0, toHealth: 30, shieldLeft: 0 });
    expect(absorbDamage(10, -5)).toEqual({ shielded: 0, toHealth: 0, shieldLeft: 10 });
  });

  it('heals 40 % of max health, never above max', () => {
    expect(applyHeal(30, 100)).toEqual({ amount: 40, health: 70 });
    expect(applyHeal(80, 100)).toEqual({ amount: 20, health: 100 });
    expect(applyHeal(100, 100)).toEqual({ amount: 0, health: 100 });
    expect(applyHeal(10, 200)).toEqual({ amount: 80, health: 90 });
    expect(applyHeal(10, 150)).toEqual({ amount: 60, health: 70 });
  });

  it('shield HP is 50 % of max health', () => {
    expect([100, 150, 200].map(shieldHpFor)).toEqual([50, 75, 100]);
  });
});

describe('claimCheck', () => {
  const b = { id: 4, spawnedAt: 1000, expiresAt: 11_000 };
  it('unknown without a bonus or with another id', () => {
    expect(claimCheck(null, 4, 5000)).toBe('unknown');
    expect(claimCheck(b, 5, 5000)).toBe('unknown');
  });
  it('window [spawnedAt + BONUS_MIN_CLAIM_MS, expiresAt + BONUS_CLAIM_GRACE_MS]', () => {
    expect(claimCheck(b, 4, 1000 + BONUS_MIN_CLAIM_MS - 1)).toBe('too_early');
    expect(claimCheck(b, 4, 1000 + BONUS_MIN_CLAIM_MS)).toBe('ok');
    expect(claimCheck(b, 4, 11_000)).toBe('ok');
    expect(claimCheck(b, 4, 11_000 + BONUS_CLAIM_GRACE_MS)).toBe('ok');
    expect(claimCheck(b, 4, 11_000 + BONUS_CLAIM_GRACE_MS + 1)).toBe('expired');
  });
});
