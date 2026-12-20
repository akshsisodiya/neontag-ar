// Pure bonus-target rules (ADR-0034), shared by the authoritative server (Room) and practice mode
// (PracticeAuthority). No Node or DOM APIs; randomness is injected (`rng` returns [0, 1)).
// See SPEC.md §4.3 / §4.4.

import {
  BONUS_CATCHUP,
  BONUS_CLAIM_GRACE_MS,
  BONUS_CROWD_MAX,
  BONUS_CROWD_SCALE,
  BONUS_FIRST_MAX_MS,
  BONUS_FIRST_MIN_MS,
  BONUS_INTERVAL_MAX_MS,
  BONUS_INTERVAL_MIN_MS,
  BONUS_MIN_CLAIM_MS,
  BONUS_PROTOCOL_VERSION,
  HEAL_FRACTION,
  KILL_POINTS,
  PRACTICE_BONUS_FIRST_MS,
  PRACTICE_BONUS_INTERVAL_MAX_MS,
  PRACTICE_BONUS_INTERVAL_MIN_MS,
  REWARD_KINDS,
  REWARD_WEIGHTS,
  SHIELD_FRACTION,
  type GameMode,
  type RewardKind,
} from './constants';
import type { PlayerState } from './protocol';
import { playerScore } from './rules';

/** Random source in [0, 1). */
export type Rng = () => number;

/** 'first': first bonus of a match. 'next': after a previous one ended, or for a mid-match joiner. */
export type BonusDelayKind = 'first' | 'next';

/** A live bonus target as the server (or practice) keeps it. */
export interface ActiveBonusRecord {
  id: number;
  spawnedAt: number;
  expiresAt: number;
}

export type ClaimCheck = 'ok' | 'unknown' | 'too_early' | 'expired';

const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0.5);
const uniform = (rng: Rng, min: number, max: number): number => min + clamp01(rng()) * (max - min);

/** Crowd factor: +BONUS_CROWD_SCALE per connected player above 2, capped at BONUS_CROWD_MAX. */
export function crowdFactor(connected: number): number {
  const extra = Number.isFinite(connected) ? Math.max(0, connected - 2) : 0;
  return Math.min(BONUS_CROWD_MAX, 1 + BONUS_CROWD_SCALE * extra);
}

/** Catch-up factor on the delay: the leader (standing 0) waits longer, the last player (1) shorter. */
export function catchupFactor(standing: number): number {
  return 1 + BONUS_CATCHUP * (1 - 2 * clamp01(standing));
}

/**
 * Delay until a player's next bonus target (ms, rounded). Online: U(min, max) x crowd x catch-up.
 * Practice: PRACTICE_BONUS_FIRST_MS for the first, U(PRACTICE min, max) after that; no crowd / catch-up.
 */
export function bonusDelay(rng: Rng, kind: BonusDelayKind, connected: number, standing: number, practice = false): number {
  if (practice) {
    return kind === 'first'
      ? PRACTICE_BONUS_FIRST_MS
      : Math.round(uniform(rng, PRACTICE_BONUS_INTERVAL_MIN_MS, PRACTICE_BONUS_INTERVAL_MAX_MS));
  }
  const base =
    kind === 'first'
      ? uniform(rng, BONUS_FIRST_MIN_MS, BONUS_FIRST_MAX_MS)
      : uniform(rng, BONUS_INTERVAL_MIN_MS, BONUS_INTERVAL_MAX_MS);
  return Math.round(base * crowdFactor(connected) * catchupFactor(standing));
}

type StandingPlayer = Pick<PlayerState, 'id' | 'connected' | 'protocol' | 'kills' | 'bonusPoints' | 'team'>;

/**
 * Where `meId` stands, 0 = leading ... 1 = last (0.5 = middle / unknown).
 * FFA: fractional rank by score among connected bonus-capable (protocol >= 2) players, ties averaged; a lone
 * player (or one not among them) is 0.5.
 * Teams: by team points (`teamPoints`, else computed from the players): leading 0, trailing 1, tied 0.5.
 */
export function standingFraction(
  players: readonly StandingPlayer[],
  meId: string,
  mode: GameMode,
  teamPoints: readonly [number, number] | null = null,
): number {
  const me = players.find((p) => p.id === meId);
  if (!me) return 0.5;
  if (mode === 'teams') {
    if (me.team !== 0 && me.team !== 1) return 0.5;
    let points: readonly [number, number];
    if (teamPoints) points = teamPoints;
    else {
      const sum: [number, number] = [0, 0];
      for (const p of players) if (p.team === 0 || p.team === 1) sum[p.team] += KILL_POINTS * p.kills + p.bonusPoints;
      points = sum;
    }
    const mine = points[me.team];
    const theirs = points[me.team === 0 ? 1 : 0];
    return mine > theirs ? 0 : mine < theirs ? 1 : 0.5;
  }
  const capable = (p: StandingPlayer): boolean => p.connected && p.protocol >= BONUS_PROTOCOL_VERSION;
  if (!capable(me)) return 0.5;
  const myScore = playerScore(me);
  let n = 0;
  let better = 0;
  let equal = 0; // others with the same score
  for (const p of players) {
    if (!capable(p)) continue;
    n++;
    if (p.id === meId) continue;
    const s = playerScore(p);
    if (s > myScore) better++;
    else if (s === myScore) equal++;
  }
  if (n <= 1) return 0.5;
  // Average 0-based position of the tie group, scaled to [0, 1].
  return (better + equal / 2) / (n - 1);
}

export interface RewardContext {
  health: number;
  maxHealth: number;
  /** standingFraction: 0 leading ... 1 last. */
  standing: number;
  hasShield: boolean;
  hasSpecial: boolean;
  /** false in practice mode (health is always full there). */
  allowHeal: boolean;
}

/**
 * Context weights of the reward roll:
 * weapon = 40 x (0.75 + 0.5 x standing), halved while a bonus weapon is held;
 * shield = 30, halved while a shield is up;
 * heal = 0 without allowHeal or at >= 90 % health, 60 at <= 40 % health, else 30.
 */
export function rewardWeights(ctx: RewardContext): Record<RewardKind, number> {
  const standing = clamp01(ctx.standing);
  let weapon = REWARD_WEIGHTS.weapon * (0.75 + 0.5 * standing);
  if (ctx.hasSpecial) weapon /= 2;
  let shield = REWARD_WEIGHTS.shield;
  if (ctx.hasShield) shield /= 2;
  let heal = 0;
  if (ctx.allowHeal && ctx.maxHealth > 0) {
    const frac = ctx.health / ctx.maxHealth;
    if (frac >= 0.9) heal = 0;
    else if (frac <= 0.4) heal = REWARD_WEIGHTS.heal * 2;
    else heal = REWARD_WEIGHTS.heal;
  }
  return { weapon, shield, heal };
}

/** Weighted pick; 'shield' when every weight is 0 (or invalid). */
export function rollReward(rng: Rng, weights: Readonly<Record<RewardKind, number>>): RewardKind {
  let total = 0;
  for (const k of REWARD_KINDS) {
    const w = weights[k];
    if (Number.isFinite(w) && w > 0) total += w;
  }
  if (total <= 0) return 'shield';
  let r = clamp01(rng()) * total;
  let last: RewardKind = 'shield';
  for (const k of REWARD_KINDS) {
    const w = weights[k];
    if (!(Number.isFinite(w) && w > 0)) continue;
    last = k;
    if (r < w) return k;
    r -= w;
  }
  return last;
}

/** Shield HP granted for a max health (SHIELD_FRACTION: 50 / 75 / 100). */
export function shieldHpFor(maxHealth: number): number {
  return Math.round(maxHealth * SHIELD_FRACTION);
}

/** Splits damage between a shield and health. */
export function absorbDamage(shieldHp: number, damage: number): { shielded: number; toHealth: number; shieldLeft: number } {
  const hp = Math.max(0, shieldHp);
  const dmg = Math.max(0, damage);
  const shielded = Math.min(hp, dmg);
  return { shielded, toHealth: dmg - shielded, shieldLeft: hp - shielded };
}

/** HEAL_FRACTION of max health, capped at max (amount may be 0 at full health). */
export function applyHeal(health: number, maxHealth: number): { amount: number; health: number } {
  const amount = Math.max(0, Math.min(Math.round(maxHealth * HEAL_FRACTION), maxHealth - health));
  return { amount, health: health + amount };
}

/**
 * Validates a claim against the claimer's active bonus at time `now` (server epoch ms).
 * 'unknown': no active bonus or a different id. 'too_early': before spawnedAt + BONUS_MIN_CLAIM_MS (the
 * bonus stays claimable). 'expired': after expiresAt + BONUS_CLAIM_GRACE_MS. Alive / phase are the caller's job.
 */
export function claimCheck(bonus: ActiveBonusRecord | null, id: number, now: number): ClaimCheck {
  if (bonus === null || bonus.id !== id) return 'unknown';
  if (now < bonus.spawnedAt + BONUS_MIN_CLAIM_MS) return 'too_early';
  if (now > bonus.expiresAt + BONUS_CLAIM_GRACE_MS) return 'expired';
  return 'ok';
}
