// Shared game constants used by both the server (authoritative rules) and the client.
// CONTRACT FILE: changes here affect every module. See SPEC.md.

export const PROTOCOL_VERSION = 1;

// ---------------------------------------------------------------------------
// Rooms & players
// ---------------------------------------------------------------------------
export const ROOM_CODE_LENGTH = 4;
/** Unambiguous alphabet (no 0/O, 1/I). */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const MAX_PLAYERS = 8;
export const MIN_PLAYERS_TO_START = 2;
export const MAX_NAME_LENGTH = 16;

// ---------------------------------------------------------------------------
// Timing (milliseconds)
// ---------------------------------------------------------------------------
export const COUNTDOWN_MS = 3000;
export const SPAWN_PROTECTION_MS = 3000;
/** A disconnected player keeps their slot this long and may `resume`. */
export const RECONNECT_GRACE_MS = 60_000;
/** A room with no connected players is deleted after this long. */
export const EMPTY_ROOM_TTL_MS = 120_000;
/**
 * A room that never had a second player is deleted this long after its creator disconnected (instead of
 * EMPTY_ROOM_TTL_MS), so create-then-close floods cannot keep MAX_ROOMS filled (ADR-0017).
 */
export const LONELY_ROOM_TTL_MS = 30_000;
/** Server game-loop tick while a room is in countdown/playing. */
export const SERVER_TICK_MS = 100;
/** Client ping interval (also used for clock-offset estimation). */
export const PING_INTERVAL_MS = 2000;

// ---------------------------------------------------------------------------
// Server protection limits
// ---------------------------------------------------------------------------
export const MAX_ROOMS = 5000;
/** Server-wide token bucket for `create`: sustained new rooms per second and burst size (ADR-0017). */
export const ROOM_CREATE_RATE_PER_SEC = 10;
export const ROOM_CREATE_BURST = 50;
/**
 * Snapshot broadcasts a single player can trigger with name / ready / team / signature changes: one right
 * away per this interval; further changes are applied at once but broadcast at most once per interval (ADR-0018).
 */
export const PLAYER_UPDATE_INTERVAL_MS = 1000;
export const MAX_MESSAGE_BYTES = 16 * 1024;
/** Token bucket per connection: sustained messages per second and burst size. */
export const MSG_RATE_PER_SEC = 40;
export const MSG_BURST = 80;
/**
 * Shot rate limit (ADR-0019): token bucket per shooter holding up to SHOT_BURST shots of the current weapon,
 * refilled with one shot per fireIntervalMs. Absorbs network jitter / packet bunching (several shots arriving
 * close together) while the long-run rate stays at most one shot per fireIntervalMs (+ the burst).
 * See shared/rules.ts `takeShotToken`.
 */
export const SHOT_BURST = 3;
/** Failed join attempts (bad room code) allowed per connection per minute. */
export const MAX_JOIN_FAILURES_PER_MIN = 12;

// ---------------------------------------------------------------------------
// Weapons
// ---------------------------------------------------------------------------
export type WeaponId = 'blaster' | 'rifle' | 'rail';
export type HitZone = 'head' | 'torso' | 'limb';
export const WEAPON_IDS: readonly WeaponId[] = ['blaster', 'rifle', 'rail'];
export const HIT_ZONES: readonly HitZone[] = ['head', 'torso', 'limb'];

export interface WeaponDef {
  id: WeaponId;
  name: string;
  /** Damage dealt per hit zone (server-authoritative). */
  damage: Record<HitZone, number>;
  /** Minimum time between two shots. */
  fireIntervalMs: number;
  /** Shots per magazine. */
  magazine: number;
  reloadMs: number;
  /** true: holding the trigger keeps firing. false: one shot per press. */
  automatic: boolean;
  /** Zoom factor applied while aiming down sights (scope button). */
  zoom: number;
  /** Aim-assist tolerance for hit tests, as a fraction of min(screenWidth, screenHeight). */
  aimAssist: number;
  /** Tracer / UI accent colour for this weapon. */
  accent: string;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  blaster: {
    id: 'blaster',
    name: 'Volt Pistol',
    damage: { head: 34, torso: 20, limb: 12 },
    fireIntervalMs: 280,
    magazine: 12,
    reloadMs: 1100,
    automatic: false,
    zoom: 1.5,
    aimAssist: 0.03,
    accent: '#00E5FF',
  },
  rifle: {
    id: 'rifle',
    name: 'Pulse Rifle',
    damage: { head: 18, torso: 10, limb: 6 },
    fireIntervalMs: 110,
    magazine: 30,
    reloadMs: 1700,
    automatic: true,
    zoom: 1.8,
    aimAssist: 0.022,
    accent: '#B6FF00',
  },
  rail: {
    id: 'rail',
    name: 'Rail Lance',
    damage: { head: 100, torso: 55, limb: 35 },
    fireIntervalMs: 1100,
    magazine: 5,
    reloadMs: 2300,
    automatic: false,
    zoom: 3,
    aimAssist: 0.012,
    accent: '#FF2BD6',
  },
};

/** Time to swap weapons (client-side; cannot fire while switching). */
export const WEAPON_SWITCH_MS = 350;

// ---------------------------------------------------------------------------
// Colours
// ---------------------------------------------------------------------------
/** Player colours, assigned in order to joining players (first unused). */
export const PLAYER_COLORS: readonly string[] = [
  '#00E5FF', // cyan
  '#FF2BD6', // magenta
  '#B6FF00', // lime
  '#FFB300', // amber
  '#8C6BFF', // violet
  '#FF5A36', // orange-red
  '#00FFA3', // mint
  '#FF8AD8', // pink
];
export const TEAM_COLORS: readonly [string, string] = ['#FF3B5C', '#2E9BFF'];
export const TEAM_NAMES: readonly [string, string] = ['Red', 'Blue'];

// ---------------------------------------------------------------------------
// Match settings
// ---------------------------------------------------------------------------
export type GameMode = 'ffa' | 'teams';
export type TeamId = 0 | 1;

export interface GameSettings {
  mode: GameMode;
  /** Match length in seconds. */
  durationSec: number;
  /** Kills needed to win (per player in FFA, per team in teams mode). 0 = no limit (time only). */
  killLimit: number;
  maxHealth: number;
  respawnSec: number;
}

export const DEFAULT_SETTINGS: GameSettings = {
  mode: 'ffa',
  durationSec: 300,
  killLimit: 10,
  maxHealth: 100,
  respawnSec: 5,
};

/** The only values the server accepts for each setting. */
export const SETTINGS_OPTIONS = {
  mode: ['ffa', 'teams'] as readonly GameMode[],
  durationSec: [120, 180, 300, 600] as readonly number[],
  killLimit: [0, 5, 10, 20, 30] as readonly number[],
  maxHealth: [100, 150, 200] as readonly number[],
  respawnSec: [3, 5, 8, 12] as readonly number[],
};

// ---------------------------------------------------------------------------
// Outfit signature (colour descriptor used to tell players apart on camera).
// Layout (see SPEC.md "Identity"):
//   [region 0: upper torso / shirt (28 bins)] [region 1: upper legs / trousers (28 bins)]
//   per region: 12 hue bins x 2 saturation levels (24 chromatic bins) followed by 4 achromatic bins.
//   Each region histogram sums to 1, or is all zeros when the region had no usable pixels.
// ---------------------------------------------------------------------------
export const DESCRIPTOR_HUE_BINS = 12;
export const DESCRIPTOR_SAT_LEVELS = 2;
export const DESCRIPTOR_ACHROMATIC_BINS = 4;
export const DESCRIPTOR_REGION_BINS =
  DESCRIPTOR_HUE_BINS * DESCRIPTOR_SAT_LEVELS + DESCRIPTOR_ACHROMATIC_BINS; // 28
export const DESCRIPTOR_REGIONS = 2;
export const DESCRIPTOR_LENGTH = DESCRIPTOR_REGION_BINS * DESCRIPTOR_REGIONS; // 56
