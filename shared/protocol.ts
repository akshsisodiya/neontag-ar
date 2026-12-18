// WebSocket protocol between the game client and the game server.
// CONTRACT FILE: both sides import these types. See SPEC.md "Networking".
//
// Transport: one WebSocket per player at path `/ws`, JSON text frames, one message per frame.
// Every message is an object with a string discriminator `t`.
// All timestamps sent by the server (`at`, `serverNow`, `phaseEndsAt`, ...) are server epoch ms
// (Date.now() on the server). Clients convert with the clock offset estimated from ping/pong.

import type { GameMode, GameSettings, HitZone, TeamId, WeaponId } from './constants';

export type { GameMode, GameSettings, HitZone, TeamId, WeaponId };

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
  /** Representative outfit colour (#RRGGBB) shown in the lobby, or null. */
  swatch: string | null;
  joinedAt: number;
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
  /** Sorted best first: kills desc, deaths asc, hits desc, name asc. */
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
  | { t: 'name'; name: string }
  | { t: 'ready'; ready: boolean }
  /** Lobby only, teams mode only. */
  | { t: 'team'; team: TeamId }
  /** Upload (or clear) the outfit signature. Allowed in any phase. */
  | { t: 'signature'; signature: number[] | null; swatch: string | null }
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
  /** A shot was fired. `seq` increments per shot per client. hit=null for a miss. */
  | { t: 'shot'; seq: number; weapon: WeaponId; hit: ShotClaim | null }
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
}

export interface ShotEvent {
  t: 'shot';
  shooterId: string;
  weapon: WeaponId;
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
  | { t: 'left'; reason: LeftReason };

export type ServerMessageType = ServerMessage['t'];
export type ClientMessageType = ClientMessage['t'];
