// Practice mode authority (SPEC §7.3): a local stand-in for the game server. Every visible person (track) is a
// training dummy (`dummy-<trackId>`, "DUMMY n", 100 HP, respawn after 3 s, no spawn protection). Virtual dummies
// (practice drones, ADR-0031) are registered with addVirtual(): they have no track, are never forgotten and share
// every rule below (damage, kills, respawn, statistics). Shots are
// resolved with the server's rules (shared shot rate token bucket, blocked when dead / unknown, WEAPONS damage table) and come
// back as the same ShotEvent / RespawnEvent shapes the online game receives, so the GameController handles
// both modes with one code path.
//
// Bonus targets (ADR-0034): the same rules as the server (shared/bonus.ts) with practice timing — the first after
// PRACTICE_BONUS_FIRST_MS, then every PRACTICE_BONUS_INTERVAL_MIN..MAX_MS, each claimable for BONUS_LIFETIME_MS.
// Rewards are the bonus weapon or the shield only (practice health is always full, so a heal would show "+0"); the
// first claim gives the weapon, the second the shield once as a demo (nothing in practice damages the player, so the
// game labels it as a match reward); later ones give the weapon (the shield only when it is the only allowed kind). A claim is validated with claimCheck,
// a bonus-weapon shot needs the weapon held with charges left and goes through the same shot bucket. The messages
// (bonus_spawn / bonus_end / bonus_claimed / reward_end) have the online shapes.
//
// Time: the injected clock is "server time" (epoch ms by default, like the server). Results are queued and
// delivered by update() (called every frame), never synchronously from sendShot(), so callers can register
// the shot as pending before its result arrives — exactly like a network round trip.

import {
  BONUS_CLAIM_GRACE_MS,
  BONUS_LIFETIME_MS,
  BONUS_POINTS,
  BONUS_WEAPONS,
  HIT_ZONES,
  SHIELD_MS,
} from '../../../shared/constants';
import type { AnyWeaponId, HitZone, RewardKind } from '../../../shared/constants';
import { bonusDelay, claimCheck, shieldHpFor, type ActiveBonusRecord } from '../../../shared/bonus';
import type { RespawnEvent, Reward, ShieldState, ShotClaim, ShotEvent, SpecialWeaponState } from '../../../shared/protocol';
import { createShotBucket, isAnyWeaponId, isBonusWeaponId, resetShotBucket, takeShotToken, weaponDef } from '../../../shared/rules';
import type { ActiveBonus, BonusMessage, GameAuthority } from '../types';
import { clampAnchor } from './targeting';

export const PRACTICE_PLAYER_ID = 'practice-me';
export const PRACTICE_MAX_HEALTH = 100;
export const PRACTICE_RESPAWN_MS = 3000;
/** Nameplate colour of training dummies. */
export const DUMMY_COLOR = '#FFB300';
/**
 * A dummy whose person left the view is kept this long. A person appearing meanwhile (typically the same one,
 * re-detected under a new track id) takes over its number and health instead of getting a fresh dummy.
 */
export const DUMMY_ADOPT_MS = 4000;

export interface PracticeDummy {
  /** `dummy-<trackId>` of the first track it was created for (stable when another track takes it over). */
  playerId: string;
  /** The track currently (or last) showing this dummy. */
  trackId: number;
  /** Display number ("DUMMY n"). */
  number: number;
  name: string;
  /** Nameplate colour (DUMMY_COLOR). */
  color: string;
  health: number;
  maxHealth: number;
  alive: boolean;
  /** Clock time of the respawn while dead, else null. */
  respawnAt: number | null;
  /** Clock time when its track was last reported visible. */
  lastSeen: number;
  visible: boolean;
  /** A practice drone (no person behind it): not bound to tracks, never forgotten, always visible. */
  virtual: boolean;
}

export interface PracticeStats {
  shots: number;
  hits: number;
  headshots: number;
  kills: number;
}

/** Practice bonus-target options (tests): timing overrides and the rewards that may be given. */
export interface PracticeBonusOptions {
  firstMs?: number;
  intervalMs?: number;
  lifetimeMs?: number;
  /** Rewards to give (heal is never given in practice). Default weapon + shield. */
  rewards?: RewardKind[];
}

/** The local player's practice rewards (ADR-0034). */
export interface PracticeRewards {
  shield: ShieldState | null;
  special: SpecialWeaponState | null;
  bonusPoints: number;
  bonusClaims: number;
}

export interface PracticeOptions {
  /** Clock (ms). Default Date.now (same time base as the server's epoch timestamps). */
  now?: () => number;
  /** Simulated delay before a shot result is delivered (ms). Default 0 = next update(). */
  latencyMs?: number;
  respawnMs?: number;
  maxHealth?: number;
  adoptMs?: number;
  /** Bonus targets: false = off; default on with practice timing. */
  bonus?: false | PracticeBonusOptions;
  /** Random source for the bonus schedule and reward roll (default Math.random). */
  rng?: () => number;
}

type Queued = { at: number; shot: ShotEvent; bonus?: undefined } | { at: number; shot?: undefined; bonus: BonusMessage };

export class PracticeAuthority implements GameAuthority {
  readonly myId = PRACTICE_PLAYER_ID;
  private readonly now: () => number;
  private readonly latencyMs: number;
  private readonly respawnMs: number;
  private readonly maxHealth: number;
  private readonly adoptMs: number;
  private readonly byTrack = new Map<number, PracticeDummy>();
  private readonly byPlayer = new Map<string, PracticeDummy>();
  private readonly outbox: Queued[] = [];
  private readonly shotListeners = new Set<(e: ShotEvent) => void>();
  private readonly respawnListeners = new Set<(e: RespawnEvent) => void>();
  private readonly bonusListeners = new Set<(m: BonusMessage) => void>();
  private readonly bonusOpts: PracticeBonusOptions | null;
  private readonly rng: () => number;
  private readonly allowedRewards: RewardKind[];
  private activeBonus: ActiveBonusRecord | null = null;
  private bonusView: ActiveBonus | null = null;
  private nextBonusAt: number | null = null;
  private bonusSeq = 0;
  private readonly rewards: PracticeRewards = { shield: null, special: null, bonusPoints: 0, bonusClaims: 0 };
  /** Shot rate limit, the same token bucket as the server's (ADR-0019). */
  private readonly shotBucket = createShotBucket();
  private readonly totals: PracticeStats = { shots: 0, hits: 0, headshots: 0, kills: 0 };
  /** Track ids seen in the current syncTracks() call (reused). */
  private readonly seen = new Set<number>();

  constructor(opts: PracticeOptions = {}) {
    this.now = opts.now ?? (() => Date.now());
    this.latencyMs = Math.max(0, opts.latencyMs ?? 0);
    this.respawnMs = opts.respawnMs ?? PRACTICE_RESPAWN_MS;
    this.maxHealth = opts.maxHealth ?? PRACTICE_MAX_HEALTH;
    this.adoptMs = opts.adoptMs ?? DUMMY_ADOPT_MS;
    this.bonusOpts = opts.bonus === false ? null : (opts.bonus ?? {});
    this.rng = opts.rng ?? Math.random;
    const allowed = (this.bonusOpts?.rewards ?? ['weapon', 'shield']).filter((k) => k === 'weapon' || k === 'shield');
    this.allowedRewards = allowed.length > 0 ? allowed : ['weapon', 'shield'];
  }

  /** Bonus targets are on. */
  get bonusesEnabled(): boolean {
    return this.bonusOpts !== null;
  }

  /** The local player's rewards and bonus points. */
  get myRewards(): Readonly<PracticeRewards> {
    return this.rewards;
  }

  /** The active bonus target (the same object until it ends: no allocation per call). */
  bonus(): ActiveBonus | null {
    const b = this.activeBonus;
    if (!b) return null;
    if (!this.bonusView || this.bonusView.id !== b.id) this.bonusView = { id: b.id, spawnAt: b.spawnedAt, expiresAt: b.expiresAt };
    return this.bonusView;
  }

  /** When the next bonus target appears (clock ms), or null (one is active / not scheduled yet). */
  get nextBonusTime(): number | null {
    return this.nextBonusAt;
  }

  onBonus(cb: (m: BonusMessage) => void): () => void {
    this.bonusListeners.add(cb);
    return () => {
      this.bonusListeners.delete(cb);
    };
  }

  get stats(): Readonly<PracticeStats> {
    return this.totals;
  }

  /** Current clock (the practice "server time"). */
  serverNow(): number {
    return this.now();
  }

  dummyForTrack(trackId: number): PracticeDummy | undefined {
    return this.byTrack.get(trackId);
  }

  dummy(playerId: string): PracticeDummy | undefined {
    return this.byPlayer.get(playerId);
  }

  /** All dummies (visible ones, recently lost ones and virtual ones), ordered by number. */
  dummies(): PracticeDummy[] {
    return [...this.byPlayer.values()].sort((a, b) => a.number - b.number);
  }

  /**
   * Reports the tracks visible this frame (all tracks the tracker returns, coasting ones included): a new track
   * gets a dummy, or takes over the most recently lost one; dummies out of view for `adoptMs` are forgotten.
   */
  syncTracks(tracks: ReadonlyArray<{ readonly id: number }>): void {
    const now = this.now();
    const seen = this.seen;
    seen.clear();
    for (const t of tracks) seen.add(t.id);
    // Unbind tracks that disappeared (deleting while iterating a Map is safe).
    for (const id of this.byTrack.keys()) if (!seen.has(id)) this.byTrack.delete(id);
    for (const d of this.byPlayer.values()) {
      if (d.virtual) continue;
      d.visible = this.byTrack.get(d.trackId) === d;
      if (d.visible) d.lastSeen = now;
    }
    // New tracks (after the pass above, so "lost" really means out of view this frame).
    for (const id of seen) if (!this.byTrack.has(id)) this.bind(id, now);
    for (const d of this.byPlayer.values()) {
      if (!d.virtual && !d.visible && now - d.lastSeen > this.adoptMs) this.byPlayer.delete(d.playerId);
    }
  }

  /**
   * Registers a virtual dummy (a practice drone) with its own player id, name, colour and health. Re-registering
   * an existing id resets it to full health.
   */
  addVirtual(playerId: string, name: string, color: string, maxHealth: number): PracticeDummy {
    const hp = Math.max(1, Math.round(maxHealth));
    const d: PracticeDummy = {
      playerId,
      trackId: -1,
      number: 0,
      name,
      color,
      health: hp,
      maxHealth: hp,
      alive: true,
      respawnAt: null,
      lastSeen: this.now(),
      visible: true,
      virtual: true,
    };
    this.byPlayer.set(playerId, d);
    return d;
  }

  removeVirtual(playerId: string): void {
    const d = this.byPlayer.get(playerId);
    if (d && d.virtual) this.byPlayer.delete(playerId);
  }

  sendShot(seq: number, weapon: AnyWeaponId, hit: ShotClaim | null, bonus?: number): void {
    if (!isAnyWeaponId(weapon)) return;
    const def = weaponDef(weapon);
    const now = this.now();
    // A bonus weapon only while held, with charges left (a forged shot costs no token), like the server.
    const sp = this.rewards.special;
    if (isBonusWeaponId(weapon) && !(sp && sp.weapon === weapon && sp.charges > 0 && now <= sp.until + BONUS_CLAIM_GRACE_MS)) return;
    // Same rate rule as the server: shots arriving too fast are dropped silently.
    if (!takeShotToken(this.shotBucket, weapon, now)) return;
    this.totals.shots++;
    const queued: BonusMessage[] = [];
    if (isBonusWeaponId(weapon) && sp) {
      sp.charges--;
      if (sp.charges <= 0) {
        this.rewards.special = null;
        queued.push({ t: 'reward_end', playerId: this.myId, kind: 'weapon', reason: 'depleted', at: now });
      }
    }
    const event: ShotEvent = { t: 'shot', shooterId: this.myId, weapon, seq, at: now, hit: null, blocked: null };
    if (hit) {
      const anchor = clampAnchor(hit.anchor);
      const target = this.byPlayer.get(hit.targetId);
      const zone: HitZone | null = HIT_ZONES.includes(hit.zone) ? hit.zone : null;
      if (!target || !zone) {
        event.blocked = { targetId: hit.targetId, reason: 'unknown_target', anchor };
      } else if (!target.alive) {
        event.blocked = { targetId: target.playerId, reason: 'dead', anchor };
      } else {
        const damage = def.damage[zone];
        target.health = Math.max(0, target.health - damage);
        this.totals.hits++;
        if (zone === 'head') this.totals.headshots++;
        const killed = target.health === 0;
        if (killed) {
          target.alive = false;
          target.respawnAt = now + this.respawnMs;
          this.totals.kills++;
        }
        event.hit = { targetId: target.playerId, zone, damage, health: target.health, killed, anchor };
      }
    } else if (bonus !== undefined && this.bonusOpts) {
      this.claim(bonus, now, queued);
    }
    const at = now + this.latencyMs;
    this.outbox.push({ at, shot: event });
    for (const m of queued) this.outbox.push({ at, bonus: m });
  }

  /** A claim of the active bonus target (hit === null): validated like the server's. */
  private claim(id: number, now: number, queued: BonusMessage[]): void {
    const check = claimCheck(this.activeBonus, id, now);
    if (check === 'expired') {
      this.activeBonus = null;
      this.nextBonusAt = now + this.delay('next');
      queued.push({ t: 'bonus_end', id, reason: 'expired' });
      return;
    }
    if (check !== 'ok') return; // too early / unknown: silent (the game retries)
    const r = this.rewards;
    const kind = this.pickReward();
    let reward: Reward;
    if (kind === 'weapon') {
      const w = BONUS_WEAPONS.nova;
      r.special = { weapon: w.id, until: now + w.durationMs, charges: w.charges };
      reward = { kind: 'weapon', weapon: w.id, until: r.special.until, charges: w.charges };
    } else {
      const hp = shieldHpFor(this.maxHealth);
      r.shield = { hp, max: hp, until: now + SHIELD_MS };
      reward = { kind: 'shield', hp, max: hp, until: r.shield.until };
    }
    r.bonusPoints += BONUS_POINTS;
    r.bonusClaims++;
    this.totals.hits++; // a claim is a hit (same as online)
    this.activeBonus = null;
    this.nextBonusAt = now + this.delay('next');
    queued.push({ t: 'bonus_claimed', playerId: this.myId, id, reward, points: BONUS_POINTS, bonusPoints: r.bonusPoints, at: now });
  }

  /**
   * First claim: the weapon, second: the shield once (a demo: nothing in practice can damage the player), then the
   * weapon. A restricted `rewards` list is honoured (only the shield allowed → always the shield).
   */
  private pickReward(): 'weapon' | 'shield' {
    const allowed = this.allowedRewards;
    const n = this.rewards.bonusClaims;
    const rotation: 'weapon' | 'shield' = n === 0 ? 'weapon' : 'shield';
    if (n < 2 && allowed.includes(rotation)) return rotation;
    return allowed.includes('weapon') ? 'weapon' : 'shield';
  }

  private delay(kind: 'first' | 'next'): number {
    const o = this.bonusOpts;
    if (kind === 'first' && o?.firstMs !== undefined) return Math.max(0, o.firstMs);
    if (kind === 'next' && o?.intervalMs !== undefined) return Math.max(0, o.intervalMs);
    return bonusDelay(this.rng, kind, 1, 0.5, true);
  }

  /** Delivers due shot results, bonus messages and respawns; runs the bonus schedule. Call every frame. */
  update(): void {
    const now = this.now();
    if (this.outbox.length > 0) {
      let n = 0;
      while (n < this.outbox.length && this.outbox[n].at <= now) n++;
      if (n > 0) {
        const due = this.outbox.splice(0, n);
        for (const q of due) {
          if (q.shot) this.emitShot(q.shot);
          else this.emitBonus(q.bonus);
        }
      }
    }
    for (const d of this.byPlayer.values()) {
      if (!d.alive && d.respawnAt !== null && now >= d.respawnAt) {
        d.alive = true;
        d.health = d.maxHealth;
        d.respawnAt = null;
        this.emitRespawn({ t: 'respawn', playerId: d.playerId, health: d.health, protectedUntil: now, at: now });
      }
    }
    if (this.bonusOpts) this.tickBonus(now);
  }

  /** Reward expiry, bonus expiry, scheduling and spawn: the server's tick order. */
  private tickBonus(now: number): void {
    const r = this.rewards;
    if (r.special && now > r.special.until + BONUS_CLAIM_GRACE_MS) {
      r.special = null;
      this.emitBonus({ t: 'reward_end', playerId: this.myId, kind: 'weapon', reason: 'expired', at: now });
    }
    if (r.shield && now >= r.shield.until) {
      r.shield = null;
      this.emitBonus({ t: 'reward_end', playerId: this.myId, kind: 'shield', reason: 'expired', at: now });
    }
    const b = this.activeBonus;
    if (b && now > b.expiresAt + BONUS_CLAIM_GRACE_MS) {
      this.activeBonus = null;
      this.nextBonusAt = now + this.delay('next');
      this.emitBonus({ t: 'bonus_end', id: b.id, reason: 'expired' });
    }
    if (!this.activeBonus && this.nextBonusAt === null) this.nextBonusAt = now + this.delay(this.bonusSeq === 0 ? 'first' : 'next');
    if (!this.activeBonus && this.nextBonusAt !== null && now >= this.nextBonusAt) {
      const lifetime = Math.max(500, this.bonusOpts?.lifetimeMs ?? BONUS_LIFETIME_MS);
      const nb: ActiveBonusRecord = { id: ++this.bonusSeq, spawnedAt: now, expiresAt: now + lifetime };
      this.activeBonus = nb;
      this.nextBonusAt = null;
      this.emitBonus({ t: 'bonus_spawn', id: nb.id, at: nb.spawnedAt, expiresAt: nb.expiresAt });
    }
  }

  onShot(cb: (e: ShotEvent) => void): () => void {
    this.shotListeners.add(cb);
    return () => {
      this.shotListeners.delete(cb);
    };
  }

  onRespawn(cb: (e: RespawnEvent) => void): () => void {
    this.respawnListeners.add(cb);
    return () => {
      this.respawnListeners.delete(cb);
    };
  }

  /** Forgets every dummy (virtual ones included), queued result and statistic. */
  reset(): void {
    this.byTrack.clear();
    this.byPlayer.clear();
    this.outbox.length = 0;
    resetShotBucket(this.shotBucket);
    this.totals.shots = this.totals.hits = this.totals.headshots = this.totals.kills = 0;
    this.activeBonus = null;
    this.nextBonusAt = null;
    this.bonusSeq = 0;
    this.rewards.shield = null;
    this.rewards.special = null;
    this.rewards.bonusPoints = 0;
    this.rewards.bonusClaims = 0;
  }

  /** Removes all listeners and state. */
  dispose(): void {
    this.reset();
    this.shotListeners.clear();
    this.respawnListeners.clear();
    this.bonusListeners.clear();
  }

  private bind(trackId: number, now: number): void {
    // Take over the most recently lost dummy, if any (the same person re-detected under a new track id keeps
    // its number and health). Its playerId stays the same so results of shots already sent still apply.
    let dummy: PracticeDummy | null = null;
    for (const d of this.byPlayer.values()) {
      if (!d.virtual && !d.visible && now - d.lastSeen <= this.adoptMs && (!dummy || d.lastSeen > dummy.lastSeen)) dummy = d;
    }
    if (!dummy) {
      const number = this.freeNumber();
      dummy = {
        playerId: `dummy-${trackId}`,
        trackId,
        number,
        name: `DUMMY ${number}`,
        color: DUMMY_COLOR,
        health: this.maxHealth,
        maxHealth: this.maxHealth,
        alive: true,
        respawnAt: null,
        lastSeen: now,
        visible: true,
        virtual: false,
      };
      this.byPlayer.set(dummy.playerId, dummy);
    }
    dummy.trackId = trackId;
    dummy.visible = true;
    dummy.lastSeen = now;
    this.byTrack.set(trackId, dummy);
  }

  /** Smallest positive number not used by a current dummy. */
  private freeNumber(): number {
    const used = new Set<number>();
    for (const d of this.byPlayer.values()) if (!d.virtual) used.add(d.number);
    let n = 1;
    while (used.has(n)) n++;
    return n;
  }

  private emitShot(e: ShotEvent): void {
    for (const cb of [...this.shotListeners]) {
      try {
        cb(e);
      } catch (err) {
        console.error('[practice] shot listener failed', err);
      }
    }
  }

  private emitBonus(m: BonusMessage): void {
    for (const cb of [...this.bonusListeners]) {
      try {
        cb(m);
      } catch (err) {
        console.error('[practice] bonus listener failed', err);
      }
    }
  }

  private emitRespawn(e: RespawnEvent): void {
    for (const cb of [...this.respawnListeners]) {
      try {
        cb(e);
      } catch (err) {
        console.error('[practice] respawn listener failed', err);
      }
    }
  }
}
