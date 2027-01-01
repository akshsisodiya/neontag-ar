// Pure targeting helpers for the game screen (SPEC §7.3): who is under the crosshair, how each visible
// person is labelled (enemy / ally / training dummy) from the room snapshot, which players are identity
// candidates, and what a shot claims.

import { BONUS_PROTOCOL_VERSION, BONUS_WEAPONS, SHIELD_MS, TEAM_COLORS, WEAPONS } from '../../../shared/constants';
import type { AnyWeaponId, BonusWeaponId, GameMode, Place } from '../../../shared/constants';
import { isBonusWeaponId, isValidOutfit, weaponDef } from '../../../shared/rules';
import type { BodyAnchor, PlayerState, RoomSnapshot, ShotClaim } from '../../../shared/protocol';
import { hitTestBody } from '../ar/BodyModel';
import type { BodyHit, BodyShapes, CrosshairState, IdentityCandidate, TargetLabel, Vec2 } from '../types';

/** Distances closer than this (px) count as a tie. */
const TIE_EPS = 1e-6;

/** Aim-assist tolerance (px) of a weapon on a screen of the given size. */
export function aimTolerancePx(weapon: AnyWeaponId, screenW: number, screenH: number): number {
  const def = (isBonusWeaponId(weapon) || weapon in WEAPONS ? weaponDef(weapon) : null) ?? WEAPONS.blaster;
  return def.aimAssist * Math.max(0, Math.min(screenW, screenH));
}

export interface AimResult {
  /** Index into the bodies passed to pickAimedTarget(). */
  index: number;
  hit: BodyHit;
}

/**
 * The body under `point` (the crosshair): the best hitTestBody() within `tolerancePx` — smallest distance;
 * ties (e.g. the crosshair inside two overlapping shapes) go to the higher `layers[i]` (what is drawn on top:
 * practice drones over the camera image of people), then to the larger body, i.e. the one in front.
 * Entries may be null (people without a usable body this frame, a drone still warping in).
 * `shootable[i]`: a shot there can count. Within the tolerance they come before everybody else, also when somebody without a name is
 * nearer to the point: a stranger beside Anna must not swallow the shot.
 */
export function pickAimedTarget(
  bodies: ReadonlyArray<BodyShapes | null | undefined>,
  point: Vec2,
  tolerancePx: number,
  layers?: ArrayLike<number>,
  shootable?: ArrayLike<boolean>,
): AimResult | null {
  let best: AimResult | null = null;
  let bestScale = 0;
  let bestLayer = 0;
  let bestCounts = false;
  for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i];
    if (!body) continue;
    const hit = hitTestBody(body, point, tolerancePx);
    if (!hit) continue;
    const layer = layers && i < layers.length ? layers[i] : 0;
    const counts = shootable?.[i] === true;
    const tie = best !== null && Math.abs(hit.distance - best.hit.distance) <= TIE_EPS;
    const better =
      best === null ||
      (counts && !bestCounts) ||
      (counts === bestCounts &&
        (hit.distance < best.hit.distance - TIE_EPS || (tie && (layer > bestLayer || (layer === bestLayer && body.scale > bestScale)))));
    if (better) {
      best = { index: i, hit };
      bestScale = body.scale;
      bestLayer = layer;
      bestCounts = counts;
    }
  }
  return best;
}

/**
 * Identity candidates: every other player in the room (alive or not, connected or not). In teams mode allies
 * are candidates too, so they can be recognised and labelled as allies.
 */
export function identityCandidates(room: RoomSnapshot | null, myId: string | null): IdentityCandidate[] {
  if (!room) return [];
  const out: IdentityCandidate[] = [];
  const me = room.players.find((p) => p.id === myId);
  for (const p of room.players) {
    if (p.id === myId) continue;
    const c: IdentityCandidate = { playerId: p.id, signature: p.signature, outfit: isValidOutfit(p.outfit) ? p.outfit : null };
    if (relationTo(me, p, room.settings.mode) === 'ally') c.ally = true;
    if (!p.connected) c.away = true;
    out.push(c);
  }
  return out;
}

/** Ally = same team in teams mode; everyone else is an enemy. */
export function relationTo(me: PlayerState | null | undefined, other: PlayerState, mode: GameMode): 'enemy' | 'ally' {
  if (mode === 'teams' && me && me.team !== null && other.team !== null && me.team === other.team) return 'ally';
  return 'enemy';
}

/** Nameplate / tracer colour of a player: team colour in teams mode, personal colour in FFA. */
export function playerColor(p: PlayerState, mode: GameMode): string {
  if (mode === 'teams' && p.team !== null) return TEAM_COLORS[p.team] ?? p.color;
  return p.color;
}

function emptyLabel(): TargetLabel {
  return {
    playerId: '',
    name: '',
    color: '#FFFFFF',
    health: 0,
    maxHealth: 1,
    alive: true,
    protected: false,
    respawnInMs: null,
    relation: 'enemy',
    confidence: 0,
    sure: true,
    shield: null,
    special: null,
  };
}

/**
 * Nameplate shield data of a player (ADR-0034), written into `out` (reused per track) or null. The shield is shown
 * while its `until` (server time) is ahead and it has HP left.
 */
export function shieldLabel(
  p: Pick<PlayerState, 'alive' | 'shield'>,
  serverNow: number,
  out: { frac: number; timeFrac: number } | null | undefined,
): { frac: number; timeFrac: number } | null {
  const sh = p.shield;
  if (!p.alive || !sh || sh.hp <= 0 || sh.until <= serverNow) return null;
  const o = out ?? { frac: 0, timeFrac: 0 };
  o.frac = clamp(sh.hp / Math.max(1, sh.max), 0, 1);
  o.timeFrac = clamp((sh.until - serverNow) / SHIELD_MS, 0, 1);
  return o;
}

/** The bonus weapon a player holds right now (nameplate tag), or null. */
export function specialLabel(p: Pick<PlayerState, 'alive' | 'special'>, serverNow: number): BonusWeaponId | null {
  const sp = p.special;
  if (!p.alive || !sp || sp.charges <= 0 || sp.until <= serverNow || !isBonusWeaponId(sp.weapon)) return null;
  return BONUS_WEAPONS[sp.weapon].id;
}

/** The player's client cannot take part in bonus targets (an old app version, ADR-0034). */
export function isLegacyClient(p: Pick<PlayerState, 'protocol'>): boolean {
  return typeof p.protocol === 'number' && p.protocol < BONUS_PROTOCOL_VERSION;
}

/**
 * Nameplate data of another player. `serverNow` = estimated server time (respawn countdown, spawn
 * protection). Writes into `out` when given (no allocation per frame). `sure` false: the name is a guess ("Anna?").
 */
export function playerLabel(
  other: PlayerState,
  room: RoomSnapshot,
  me: PlayerState | null | undefined,
  confidence: number,
  serverNow: number,
  out: TargetLabel = emptyLabel(),
  sure = true,
): TargetLabel {
  const mode = room.settings.mode;
  out.playerId = other.id;
  out.name = other.name;
  out.color = playerColor(other, mode);
  out.maxHealth = Math.max(1, room.settings.maxHealth);
  out.health = clamp(other.health, 0, out.maxHealth);
  out.alive = other.alive;
  out.protected = other.alive && other.protectedUntil !== null && other.protectedUntil > serverNow;
  out.respawnInMs = !other.alive && other.respawnAt !== null ? Math.max(0, other.respawnAt - serverNow) : null;
  out.relation = relationTo(me, other, mode);
  out.confidence = clamp(confidence, 0, 1);
  out.sure = sure;
  // Reuse the shield object of this label (no allocation per frame).
  out.shield = shieldLabel(other, serverNow, out.shield ?? undefined);
  out.special = specialLabel(other, serverNow);
  return out;
}

export interface DummyInfo {
  playerId: string;
  name: string;
  color: string;
  health: number;
  maxHealth: number;
  alive: boolean;
  respawnAt: number | null;
}

/** Nameplate data of a practice dummy (never protected, always identified). */
export function dummyLabel(d: DummyInfo, now: number, out: TargetLabel = emptyLabel()): TargetLabel {
  out.playerId = d.playerId;
  out.name = d.name;
  out.color = d.color;
  out.maxHealth = Math.max(1, d.maxHealth);
  out.health = clamp(d.health, 0, out.maxHealth);
  out.alive = d.alive;
  out.protected = false;
  out.respawnInMs = !d.alive && d.respawnAt !== null ? Math.max(0, d.respawnAt - now) : null;
  out.relation = 'dummy';
  out.confidence = 1;
  out.sure = true;
  out.shield = null;
  out.special = null;
  return out;
}

/** True when a shot at this person may claim a hit: a named enemy (sure or not) or a dummy that is alive. */
export function isShootable(label: TargetLabel | null): label is TargetLabel {
  return !!label && (label.relation === 'enemy' || label.relation === 'dummy') && label.alive && label.confidence > 0;
}

/** Crosshair colour state for the aimed person (null label = unidentified person). */
export function crosshairState(aimed: boolean, label: TargetLabel | null, place: Place = 'private'): CrosshairState {
  if (!aimed) return 'idle';
  if (!label) return place === 'public' ? 'unnamed' : 'unknown';
  if (label.relation === 'ally') return 'ally';
  return label.alive && !label.protected ? 'enemy' : 'blocked';
}

/**
 * What a shot claims: the aimed person when shootable (spawn-protected enemies included — the server answers
 * with `blocked{protected}`), else null (a miss: nobody, an ally, an unidentified or a dead person).
 */
export function buildShotClaim(aim: AimResult | null, label: TargetLabel | null): ShotClaim | null {
  if (!aim || !isShootable(label)) return null;
  return { targetId: label.playerId, zone: aim.hit.zone, anchor: clampAnchor(aim.hit.anchor) };
}

/** Server rule: anchor components clamped to [-4, 4]; non-finite → null. */
export function clampAnchor(a: BodyAnchor | null | undefined): BodyAnchor | null {
  if (!a || !Number.isFinite(a.u) || !Number.isFinite(a.v)) return null;
  return { u: clamp(a.u, -4, 4), v: clamp(a.v, -4, 4) };
}

/** The other player a track was identified as (null = unidentified, me, or no longer in the room). */
export function playerForIdentity(playerId: string | null, myId: string | null, room: RoomSnapshot | null): PlayerState | null {
  if (!room || !playerId || playerId === myId) return null;
  for (const p of room.players) if (p.id === playerId) return p;
  return null;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}
