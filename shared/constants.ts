// Shared game constants used by both the server (authoritative rules) and the client.
// CONTRACT FILE: changes here affect every module. See SPEC.md.

/**
 * Protocol this build speaks. v2 (ADR-0034) adds bonus targets, v3 the phone movement and the room setting `place`.
 * Every addition is optional or additive, so the server still accepts older clients (installed PWAs / store apps
 * that have not updated yet).
 */
export const PROTOCOL_VERSION = 3;
/** Oldest client protocol the server accepts (ADR-0034). Raised by hand, with an ADR. */
export const MIN_PROTOCOL_VERSION = 1;
/** First protocol version that understands bonus targets (bonus_* / reward_end messages, bonus weapons). */
export const BONUS_PROTOCOL_VERSION = 2;
/** First protocol version that is sent other players' movement (`motions`). */
export const MOTION_PROTOCOL_VERSION = 3;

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
/**
 * WebSocket close code ("service restart") of a server that stops, for example for an update: its rooms are gone. Older apps
 * treat it like any lost connection.
 */
export const CLOSE_SERVER_RESTART = 1012;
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
/** Movement batches per player (token bucket): 4 per second, plus a few that arrive together after a hiccup. */
export const MOTION_MSG_RATE = 4;
export const MOTION_MSG_BURST = 8;
/** Batches of one player waiting for the next `motions` message; the oldest goes first when there are more. */
export const MOTION_MAX_PENDING = 4;
/** A batch older than this, or this far in the future (wrong clock), is not passed on. */
export const MOTION_MAX_AGE_MS = 10_000;
export const MOTION_MAX_AHEAD_MS = 2_000;
/** `motions` messages are dropped, not queued, for a client with this much unsent data. */
export const MOTION_MAX_BACKLOG_BYTES = 32 * 1024;
/** PlayerState.motion during a public match: 'none' after this long without a batch, 'ok' after this many in a row. */
export const MOTION_SILENT_MS = 5_000;
export const MOTION_OK_BATCHES = 3;
/** PlayerState.motion changes at most this often per player. */
export const MOTION_STATE_INTERVAL_MS = 3_000;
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
    accent: '#8FD3CA',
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
    accent: '#B9D58A',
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
    accent: '#C2AEEA',
  },
};

// ---------------------------------------------------------------------------
// Bonus weapons (ADR-0034): only available for a limited time after claiming a bonus target
// ---------------------------------------------------------------------------
export type BonusWeaponId = 'nova';
export type AnyWeaponId = WeaponId | BonusWeaponId;
export const BONUS_WEAPON_IDS: readonly BonusWeaponId[] = ['nova'];

export interface BonusWeaponDef extends Omit<WeaponDef, 'id'> {
  id: BonusWeaponId;
  /** Shots per pickup; no reload (reloadMs 0, magazine = charges). */
  charges: number;
  /** How long the weapon stays available after the pickup. */
  durationMs: number;
  /** Weapon id relayed to protocol-1 clients, which do not know bonus weapons. */
  legacyAs: WeaponId;
}

export const BONUS_WEAPONS: Record<BonusWeaponId, BonusWeaponDef> = {
  nova: {
    id: 'nova',
    name: 'Nova Cannon',
    damage: { head: 100, torso: 70, limb: 45 },
    fireIntervalMs: 600,
    magazine: 6,
    charges: 6,
    reloadMs: 0,
    automatic: false,
    zoom: 2,
    aimAssist: 0.028,
    accent: '#E2C48F',
    durationMs: 15_000,
    legacyAs: 'rail',
  },
};

/** Definition of a regular or a bonus weapon (see shared/rules.ts `weaponDef`). */
export type AnyWeaponDef = WeaponDef | BonusWeaponDef;

// ---------------------------------------------------------------------------
// Bonus targets (ADR-0034)
// ---------------------------------------------------------------------------
/** How long a bonus target stays claimable. */
export const BONUS_LIFETIME_MS = 10_000;
/** First bonus of a match: per player, staggered, this long after the player became eligible. */
export const BONUS_FIRST_MIN_MS = 20_000;
export const BONUS_FIRST_MAX_MS = 35_000;
/** Next bonus: after the previous one ended (claim / expiry / withdrawal), and for mid-match joiners. */
export const BONUS_INTERVAL_MIN_MS = 30_000;
export const BONUS_INTERVAL_MAX_MS = 45_000;
/** Crowd factor: +5 % per connected player above 2, capped at x1.3. */
export const BONUS_CROWD_SCALE = 0.05;
export const BONUS_CROWD_MAX = 1.3;
/** Mild, disclosed catch-up: the leader waits x1.15, the last player x0.85. */
export const BONUS_CATCHUP = 0.15;
/** No bonus target spawns when less than this is left of the match. */
export const BONUS_NO_SPAWN_LAST_MS = 12_000;
/** Earliest spawn after a respawn. */
export const BONUS_AFTER_RESPAWN_MS = 2_000;
/** Earliest spawn after a reconnect (the camera and pose pipeline restart). */
export const BONUS_AFTER_RESUME_MS = 5_000;
/** Server: earliest accepted claim after the bonus spawned. */
export const BONUS_MIN_CLAIM_MS = 300;
/** Client gate: earliest claim attempt (server minimum + clock-offset error margin). */
export const BONUS_CLIENT_MIN_CLAIM_MS = 450;
/** Latency grace after a bonus's expiresAt / a bonus weapon's `until`. */
export const BONUS_CLAIM_GRACE_MS = 300;
/** Score: points per claimed bonus and per kill (score = KILL_POINTS * kills + bonus points). */
export const BONUS_POINTS = 25;
export const KILL_POINTS = 100;
/** Shield reward: SHIELD_FRACTION of maxHealth absorbed, for SHIELD_MS. */
export const SHIELD_MS = 10_000;
export const SHIELD_FRACTION = 0.5;
/** Heal reward: HEAL_FRACTION of maxHealth. */
export const HEAL_FRACTION = 0.4;
export type RewardKind = 'weapon' | 'shield' | 'heal';
export const REWARD_KINDS: readonly RewardKind[] = ['weapon', 'shield', 'heal'];
/** Base weights of the reward roll (adjusted by context, see shared/bonus.ts rewardWeights). */
export const REWARD_WEIGHTS: Readonly<Record<RewardKind, number>> = { weapon: 40, shield: 30, heal: 30 };
/** Practice mode timing (faster than online). */
export const PRACTICE_BONUS_FIRST_MS = 6_000;
export const PRACTICE_BONUS_INTERVAL_MIN_MS = 15_000;
export const PRACTICE_BONUS_INTERVAL_MAX_MS = 22_000;

/** Time to swap weapons (client-side; cannot fire while switching). */
export const WEAPON_SWITCH_MS = 350;

// ---------------------------------------------------------------------------
// Colours
// ---------------------------------------------------------------------------
/** Player colours, assigned in order to joining players (first unused). Muted Graphite tones (#57), every pair at
 *  least CIEDE2000 10 apart (constants.test.ts). */
export const PLAYER_COLORS: readonly string[] = [
  '#8FD3CA', // ice teal
  '#E2A9C8', // rose
  '#B9D58A', // sage
  '#E2C48F', // sand
  '#C2AEEA', // lavender
  '#E59A8C', // coral
  '#9DB8EC', // steel blue (tokens.css --p4)
  '#C9D0D4', // pale grey (tokens.css --p8)
];
/** Team colours (Red, Blue): muted Graphite tones (#57). */
export const TEAM_COLORS: readonly [string, string] = ['#E5867A', '#8FB6EE'];
export const TEAM_NAMES: readonly [string, string] = ['Red', 'Blue'];

/** Number of lobby characters (ADR-0056). Which one is which: client/src/ui/lobby/looks.ts. Only ever append. */
export const LOOK_COUNT = 10;

// ---------------------------------------------------------------------------
// Match settings
// ---------------------------------------------------------------------------
export type GameMode = 'ffa' | 'teams';
export type TeamId = 0 | 1;
/**
 * Who is around. 'public': strangers may be in view, so a name needs a confirmation (phone movement or a tap).
 * 'private': only players are here, the outfit colours alone decide.
 */
export type Place = 'public' | 'private';

export interface GameSettings {
  mode: GameMode;
  /** Match length in seconds. */
  durationSec: number;
  /**
   * Kills needed to win (per player in FFA, per team in teams mode). 0 = no limit (time only).
   * With `bonuses` on it is a score limit of killLimit * KILL_POINTS (ADR-0034).
   */
  killLimit: number;
  maxHealth: number;
  respawnSec: number;
  /**
   * Bonus targets on (ADR-0034). When on, the match is ranked by score (100 per kill, 25 per bonus) and the
   * kill limit becomes a score limit of killLimit * KILL_POINTS.
   */
  bonuses: boolean;
  place: Place;
}

export const DEFAULT_SETTINGS: GameSettings = {
  mode: 'ffa',
  durationSec: 300,
  killLimit: 10,
  maxHealth: 100,
  respawnSec: 5,
  bonuses: true,
  place: 'private',
};

/** The only values the server accepts for each setting. */
export const SETTINGS_OPTIONS = {
  mode: ['ffa', 'teams'] as readonly GameMode[],
  durationSec: [120, 180, 300, 600] as readonly number[],
  killLimit: [0, 5, 10, 20, 30] as readonly number[],
  maxHealth: [100, 150, 200] as readonly number[],
  respawnSec: [3, 5, 8, 12] as readonly number[],
  bonuses: [true, false] as readonly boolean[],
  place: ['public', 'private'] as readonly Place[],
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

// The newer description beside it (client/src/ar/outfit.ts): 72 bytes, sent as this prefix + 96 base64 characters.
export const OUTFIT_BYTES = 72;
export const OUTFIT_TEXT_PREFIX = '1:';
