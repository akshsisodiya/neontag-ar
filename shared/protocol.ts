// WebSocket protocol between the game client and the game server.
// CONTRACT FILE: both sides import these types. See SPEC.md "Networking".
//
// Transport: one WebSocket per player at path `/ws`, JSON text frames, one message per frame.
// Every message is an object with a string discriminator `t`.
// All timestamps sent by the server (`at`, `serverNow`, `phaseEndsAt`, ...) are server epoch ms
// (Date.now() on the server). Clients convert with the clock offset estimated from ping/pong.

import type { AnyWeaponId, BonusWeaponId, GameMode, GameSettings, HitZone, Place, RewardKind, TeamId, WeaponId } from './constants';
import type { MotionBatch } from './motionWire';

export type { AnyWeaponId, BonusWeaponId, GameMode, GameSettings, HitZone, MotionBatch, Place, RewardKind, TeamId, WeaponId };

export type Phase = 'lobby' | 'countdown' | 'playing' | 'ended';

/**
 * A point expressed in a body-relative frame so it stays attached to a moving person.
 * Origin = midpoint between the shoulders. Unit length = shoulder width.
 * u: along the person's shoulder axis, in camera-frame orientation (+u = towards camera-frame +x,
 *    i.e. the shoulder on the right of the screen in an UNMIRRORED view). Mirrored (selfie) views
 *    convert with wireAnchor() before sending and after receiving (ADR-0024).
 * v: along the body's "down" axis (+v = towards the hips/feet; the head is at about v = -0.9).
 * Values are clamped to [-4, 4] by the server.
 */
export interface BodyAnchor {
  u: number;
  v: number;
}

/** Bonus shield (ADR-0034): absorbs damage before health until `hp` is used up or `until` passes. */
export interface ShieldState {
  hp: number;
  max: number;
  /** Server epoch ms. */
  until: number;
}

/** Bonus weapon held for a limited time / number of charges (ADR-0034). */
export interface SpecialWeaponState {
  weapon: BonusWeaponId;
  /** Server epoch ms. */
  until: number;
  charges: number;
}

/**
 * 'ok': this player's phone reports its movement (or said in the lobby that it can), so others can recognise the player by it.
 * 'none': it does not (refused, no sensor, older client): others confirm the player by tap.
 */
export type MotionReport = 'ok' | 'none';

export interface PlayerState {
  id: string;
  name: string;
  /** Personal colour from PLAYER_COLORS (used in FFA for nameplates, tracers, kill feed). */
  color: string;
  /** Team in teams mode, null in FFA. */
  team: TeamId | null;
  connected: boolean;
  ready: boolean;
  health: number;
  alive: boolean;
  /** Server epoch ms when a dead player respawns, else null. */
  respawnAt: number | null;
  /** Server epoch ms until which the player cannot be damaged (spawn protection), else null. */
  protectedUntil: number | null;
  kills: number;
  deaths: number;
  /** Shots fired / shots that hit a valid target this match. */
  shots: number;
  hits: number;
  headshots: number;
  /** Outfit colour signature (length DESCRIPTOR_LENGTH) or null if not scanned yet. */
  signature: number[] | null;
  /**
   * The same scan in the newer description (isValidOutfit: "1:" + 96 base64 characters), or null when it came from an app that does not
   * know it. Not there on older servers. Two outfits are compared by it when both have it, else by `signature`.
   */
  outfit?: string | null;
  /** Representative outfit colour (#RRGGBB) shown in the lobby, or null. */
  swatch: string | null;
  joinedAt: number;
  /** Protocol version of this player's connection (v2 lobbies tag v1 players: they get no bonus targets). */
  protocol: number;
  /** Points from claimed bonus targets this match (BONUS_POINTS each) and the number of claims. */
  bonusPoints: number;
  bonusClaims: number;
  /** Bonus shield, else null (spawn protection stays `protectedUntil`). */
  shield: ShieldState | null;
  /** Bonus weapon currently held, else null. */
  special: SpecialWeaponState | null;
  /** v3: changes at most once per MOTION_STATE_INTERVAL_MS. Kept between matches. */
  motion: MotionReport;
  /**
   * The player's lobby character: 0..LOOK_COUNT-1 (ADR-0056). The server gives everybody a free one on joining; the player may pick
   * another. Absent = a server from before the characters.
   */
  look?: number;
}

export interface Standing {
  playerId: string;
  name: string;
  color: string;
  team: TeamId | null;
  kills: number;
  deaths: number;
  shots: number;
  hits: number;
  headshots: number;
  /** Points from bonus targets and number of claims (0 when bonuses are off). */
  bonusPoints: number;
  bonusClaims: number;
  /** KILL_POINTS * kills + bonusPoints. */
  score: number;
  /** 1-based rank (ties share a rank). */
  rank: number;
}

export type EndReason = 'time' | 'kill_limit' | 'host_ended' | 'not_enough_players';

export interface MatchResults {
  endedAt: number;
  reason: EndReason;
  /** Winning player ids (FFA; several on a tie) — empty in teams mode. */
  winnerIds: string[];
  /** Winning team in teams mode (null on a draw or in FFA). */
  winnerTeam: TeamId | null;
  /** Team kill totals [red, blue] in teams mode, else null. */
  teamScores: [number, number] | null;
  /** Bonus targets were on in this match (results rank by score, ADR-0034). */
  bonuses: boolean;
  /** Team points [red, blue] (KILL_POINTS * kills + members' bonus points) in a teams match with bonuses, else null. */
  teamPoints: [number, number] | null;
  /**
   * Sorted best first: score desc, deaths asc, hits desc, name asc, id. With bonuses off the score is
   * KILL_POINTS * kills, so this is the same as kills desc.
   */
  standings: Standing[];
}

export interface RoomSnapshot {
  code: string;
  hostId: string;
  phase: Phase;
  /** Countdown end (phase 'countdown') or match end (phase 'playing'), server epoch ms; else null. */
  phaseEndsAt: number | null;
  settings: GameSettings;
  /** Players in join order. */
  players: PlayerState[];
  /** Team kill totals [red, blue] during a teams match, else null. */
  teamScores: [number, number] | null;
  /**
   * Team points [red, blue] (KILL_POINTS * kills + members' bonus points) during a teams match with bonuses,
   * else null. Decides the score limit and the winner then (ADR-0034).
   */
  teamPoints: [number, number] | null;
  /** Results of the last match (phase 'ended', and kept while back in the lobby until the next start). */
  results: MatchResults | null;
  /** Server clock when the snapshot was sent. */
  serverNow: number;
}

// ---------------------------------------------------------------------------
// Client -> Server
// ---------------------------------------------------------------------------
export interface ShotClaim {
  /** Player id the shooter's device identified under the crosshair. */
  targetId: string;
  zone: HitZone;
  /** Where on the body the shot landed (for impact effects on other devices). */
  anchor: BodyAnchor | null;
}

export type ClientMessage =
  /** Create a new room; the creator becomes host. Reply: welcome | error. */
  | { t: 'create'; v: number; name: string }
  /** Join an existing room by code (case-insensitive). Reply: welcome | error. */
  | { t: 'join'; v: number; code: string; name: string }
  /** Re-attach to a slot after a disconnect / page reload. Reply: welcome | error(SESSION_EXPIRED). */
  | { t: 'resume'; v: number; code: string; playerId: string; token: string }
  /** Leave the room for good. Reply: left. */
  | { t: 'leave' }
  /**
   * How the others see me, in any phase. The optional `look` (0..LOOK_COUNT-1, ADR-0056) picks my lobby character; older servers
   * ignore it, and a name that did not change changes nothing.
   */
  | { t: 'name'; name: string; look?: number }
  /**
   * v3: the optional `motion` tells the lobby whether this phone can report its movement (permission given, sensor
   * works), because `motion` batches are only sent during a match. May be repeated with an unchanged `ready`.
   */
  | { t: 'ready'; ready: boolean; motion?: boolean }
  /** Lobby only, teams mode only. */
  | { t: 'team'; team: TeamId }
  /**
   * Upload (or clear) the outfit signature. Allowed in any phase. The optional `outfit` is the newer description of the same scan; a scan
   * without it clears the one of the scan before. Older servers ignore it.
   */
  | { t: 'signature'; signature: number[] | null; swatch: string | null; outfit?: string | null }
  /** Host only, lobby only. Unknown keys / values outside SETTINGS_OPTIONS -> error BAD_REQUEST. */
  | { t: 'settings'; settings: Partial<GameSettings> }
  /** Host only, lobby only, needs MIN_PLAYERS_TO_START connected players. */
  | { t: 'start' }
  /** Host only: end the running match now (reason host_ended). */
  | { t: 'end' }
  /** Host only, phase 'ended': go back to the lobby (keeps results visible until next start). */
  | { t: 'lobby' }
  /** Host only, lobby only: remove a player (they receive `left` with reason 'kicked'). */
  | { t: 'kick'; playerId: string }
  /**
   * A shot was fired. `seq` increments per shot per client. hit=null for a miss.
   * v2: `bonus` claims the sender's own active bonus target with that id (requires hit === null); a bonus
   * weapon may only be fired while held (ADR-0034).
   */
  | { t: 'shot'; seq: number; weapon: AnyWeaponId; hit: ShotClaim | null; bonus?: number }
  /**
   * v3: movement of the sender's phone, one batch per MOTION_BATCH_MS, only in a public place during countdown and
   * playing. Silently ignored at any other time, when it comes too fast, or when `t0` is far from the server clock.
   */
  | ({ t: 'motion' } & MotionBatch)
  | { t: 'ping'; id: number; clientTime: number };

// ---------------------------------------------------------------------------
// Server -> Client
// ---------------------------------------------------------------------------
export type BlockReason = 'protected' | 'dead' | 'friendly' | 'disconnected' | 'unknown_target';

export interface ShotHit {
  targetId: string;
  zone: HitZone;
  damage: number;
  /** Target health after the hit. */
  health: number;
  killed: boolean;
  anchor: BodyAnchor | null;
  /** v2: damage the target's bonus shield absorbed (absent = no shield involved). `damage` is what reached health. */
  shielded?: number;
  /** v2: shield HP left after the hit (present when the target had a shield; 0 = it broke). */
  shield?: number;
}

export interface ShotEvent {
  t: 'shot';
  shooterId: string;
  /** Bonus weapons are relayed to protocol-1 clients as their `legacyAs` weapon. */
  weapon: AnyWeaponId;
  /** The shooter's own sequence number (lets the shooter match it to its local prediction). */
  seq: number;
  at: number;
  /** Damage applied, or null (miss, or blocked). */
  hit: ShotHit | null;
  /** Set when the shooter claimed a hit that did no damage. */
  blocked: { targetId: string; reason: BlockReason; anchor: BodyAnchor | null } | null;
}

export interface RespawnEvent {
  t: 'respawn';
  playerId: string;
  health: number;
  protectedUntil: number;
  at: number;
}

/** What a claimed bonus target gave (rolled at claim time). Server epoch ms. */
export type Reward =
  | { kind: 'weapon'; weapon: BonusWeaponId; until: number; charges: number }
  | { kind: 'shield'; hp: number; max: number; until: number }
  | { kind: 'heal'; amount: number; health: number };

/** Terminal end of a bonus target that was not claimed. */
export type BonusEndReason = 'expired' | 'withdrawn' | 'match_end';
/** A reward ended on its own. Death and match end are implied (hit.killed / phase) and send nothing. */
export type RewardEndReason = 'expired' | 'depleted';

export type ErrorCode =
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'BAD_REQUEST'
  | 'NOT_HOST'
  | 'INVALID_STATE'
  | 'NOT_IN_ROOM'
  | 'RATE_LIMITED'
  | 'SESSION_EXPIRED'
  | 'VERSION_MISMATCH'
  | 'SERVER_FULL';

export type LeftReason = 'left' | 'kicked' | 'replaced' | 'expired';

/** A batch and the player whose phone sent it. */
export type PlayerMotion = { id: string } & MotionBatch;

export type ServerMessage =
  /** Sent after a successful create / join / resume. Store `token` to resume later. */
  | { t: 'welcome'; playerId: string; token: string; room: RoomSnapshot }
  /** Full room snapshot; broadcast after any structural change (join/leave/ready/settings/phase/kill/respawn/signature...). */
  | { t: 'room'; room: RoomSnapshot }
  /** Broadcast to everyone in the room (including the shooter) for every accepted shot. */
  | ShotEvent
  /** Broadcast when a dead player comes back. A `room` snapshot follows. */
  | RespawnEvent
  | { t: 'error'; code: ErrorCode; message: string }
  | { t: 'pong'; id: number; clientTime: number; serverTime: number }
  /** You are no longer in the room ('replaced' = the same player resumed on another connection). */
  | { t: 'left'; reason: LeftReason }
  /** v2, owner only: your private bonus target appeared; claim it with a `shot` carrying `bonus: id`. */
  | { t: 'bonus_spawn'; id: number; at: number; expiresAt: number }
  /** v2, owner only: your bonus target is gone without a claim (terminal states only). */
  | { t: 'bonus_end'; id: number; reason: BonusEndReason }
  /** v2, everyone: a player claimed a bonus target. `bonusPoints` = their new total. */
  | { t: 'bonus_claimed'; playerId: string; id: number; reward: Reward; points: number; bonusPoints: number; at: number }
  /** v2, everyone: a player's bonus weapon or shield ended (expired / used up). */
  | { t: 'reward_end'; playerId: string; kind: Exclude<RewardKind, 'heal'>; reason: RewardEndReason; at: number }
  /**
   * v3, public place, countdown and playing: movement of the OTHER players' phones, about every MOTION_BATCH_MS. The same
   * id can occur more than once (late batches), oldest first. Batches can be missing: never repeated, dropped for slow readers.
   */
  | { t: 'motions'; from: PlayerMotion[] };

export type ServerMessageType = ServerMessage['t'];
export type ClientMessageType = ClientMessage['t'];
