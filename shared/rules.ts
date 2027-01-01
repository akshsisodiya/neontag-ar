// Pure game rules shared by the authoritative server and the client (practice mode, UI).
// No Node or DOM APIs in here: this file is bundled into the browser as well.
// See SPEC.md §4.4.

import {
  BONUS_WEAPONS,
  BONUS_WEAPON_IDS,
  DESCRIPTOR_LENGTH,
  HIT_ZONES,
  KILL_POINTS,
  LOOK_COUNT,
  MAX_NAME_LENGTH,
  OUTFIT_BYTES,
  OUTFIT_TEXT_PREFIX,
  PLAYER_COLORS,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  SETTINGS_OPTIONS,
  SHOT_BURST,
  WEAPONS,
  WEAPON_IDS,
  type AnyWeaponDef,
  type AnyWeaponId,
  type BonusWeaponId,
  type GameMode,
  type GameSettings,
  type HitZone,
  type TeamId,
  type WeaponId,
} from './constants';
import type { BodyAnchor, EndReason, MatchResults, PlayerState, Standing } from './protocol';

/** Body anchors are clamped to [-ANCHOR_LIMIT, ANCHOR_LIMIT] (shoulder widths from the shoulder midpoint). */
export const ANCHOR_LIMIT = 4;

/** Outfit swatch colour format accepted by the server. */
export const SWATCH_PATTERN = /^#[0-9a-fA-F]{6}$/;

const hasOwn = (obj: object, key: PropertyKey): boolean => Object.prototype.hasOwnProperty.call(obj, key);

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/** Longest raw input we look at; anything beyond can never survive truncation in a meaningful way. */
const MAX_RAW_NAME_UNITS = 512;
/** Tabs / line breaks become spaces (so "John\nDoe" reads "John Doe") before control chars are stripped. */
const BREAKING_WHITESPACE_RE = /[\t\n\v\f\r\u0085\u2028\u2029]/g;
/**
 * Invisible characters removed from names:
 * - \p{Cc} control characters (C0/C1, DEL)
 * - \p{Cf} format characters: zero-width space / joiners (U+200B-U+200D), word joiner (U+2060),
 *   BOM (U+FEFF), soft hyphen, bidi embeddings / overrides / isolates (U+202A-U+202E, U+2066-U+2069)
 * - \p{Cs} lone surrogates (JSON.parse happily produces them from "\ud800")
 * - Hangul fillers and the Braille blank, which render as invisible "letters" (classic blank-name trick)
 */
const INVISIBLE_RE = /[\p{Cc}\p{Cf}\p{Cs}\u115F\u1160\u3164\uFFA0\u2800]/gu;
/** Any remaining whitespace or separator run (NBSP, ideographic space, en/em spaces, ...). */
const WHITESPACE_RUN_RE = /[\s\p{Z}]+/gu;
/** Stacked combining marks ("Zalgo" text) are limited to two per base character. */
const MARK_STACK_RE = /(\p{M}{2})\p{M}+/gu;

/**
 * Cleans a user-provided player name: strips control / zero-width / invisible characters,
 * collapses whitespace, trims and truncates to MAX_NAME_LENGTH code points.
 * Returns `fallback` when nothing printable is left (or the input is not a string).
 */
export function sanitizeName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  let s = raw.length > MAX_RAW_NAME_UNITS ? raw.slice(0, MAX_RAW_NAME_UNITS) : raw;
  s = s
    .normalize('NFC')
    .replace(BREAKING_WHITESPACE_RE, ' ')
    .replace(INVISIBLE_RE, '')
    .replace(MARK_STACK_RE, '$1')
    .replace(WHITESPACE_RUN_RE, ' ')
    .trim();
  s = truncateCodePoints(s, MAX_NAME_LENGTH).trimEnd();
  return s.length > 0 ? s : fallback;
}

function truncateCodePoints(s: string, max: number): string {
  // Fast path: a string of <= max UTF-16 units has <= max code points.
  if (s.length <= max) return s;
  const cps = Array.from(s);
  return cps.length > max ? cps.slice(0, max).join('') : s;
}

const nameKey = (name: string): string => name.toLowerCase();

/**
 * Makes `name` unique among `taken` (compared case-insensitively) by appending " 2", " 3", ...
 * The base is shortened when needed so the result never exceeds MAX_NAME_LENGTH code points.
 */
export function uniqueName(name: string, taken: Iterable<string>): string {
  const used = new Set<string>();
  for (const t of taken) used.add(nameKey(t));
  if (!used.has(nameKey(name))) return name;
  const base = Array.from(name);
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`;
    const room = MAX_NAME_LENGTH - suffix.length;
    const head = (base.length > room ? base.slice(0, room).join('') : name).trimEnd();
    const candidate = head + suffix;
    if (!used.has(nameKey(candidate))) return candidate;
  }
}

/** "Player N" with the smallest N >= 1 that is not taken (case-insensitive). */
export function defaultPlayerName(taken: Iterable<string>): string {
  const used = new Set<string>();
  for (const t of taken) used.add(nameKey(t));
  for (let n = 1; ; n++) {
    const candidate = `Player ${n}`;
    if (!used.has(nameKey(candidate))) return candidate;
  }
}

// ---------------------------------------------------------------------------
// Room codes
// ---------------------------------------------------------------------------

/** Uppercases, strips every character that is not in ROOM_CODE_ALPHABET and cuts to ROOM_CODE_LENGTH. */
export function normalizeRoomCode(raw: string): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (const ch of raw.toUpperCase()) {
    if (ROOM_CODE_ALPHABET.includes(ch)) {
      out += ch;
      if (out.length >= ROOM_CODE_LENGTH) break;
    }
  }
  return out;
}

export function isValidRoomCode(code: string): boolean {
  if (typeof code !== 'string' || code.length !== ROOM_CODE_LENGTH) return false;
  for (const ch of code) if (!ROOM_CODE_ALPHABET.includes(ch)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Weapons & damage
// ---------------------------------------------------------------------------

export function isWeaponId(x: unknown): x is WeaponId {
  return typeof x === 'string' && (WEAPON_IDS as readonly string[]).includes(x);
}

export function isHitZone(x: unknown): x is HitZone {
  return typeof x === 'string' && (HIT_ZONES as readonly string[]).includes(x);
}

/** A bonus weapon (ADR-0034), only usable for a limited time after a bonus pickup. */
export function isBonusWeaponId(x: unknown): x is BonusWeaponId {
  return typeof x === 'string' && (BONUS_WEAPON_IDS as readonly string[]).includes(x);
}

/** A regular or a bonus weapon. */
export function isAnyWeaponId(x: unknown): x is AnyWeaponId {
  return isWeaponId(x) || isBonusWeaponId(x);
}

/**
 * Definition of a regular or a bonus weapon. Use this (not `WEAPONS[id]`) wherever the id can come from a
 * shot event: bonus weapons are not in WEAPONS.
 */
export function weaponDef(id: AnyWeaponId): AnyWeaponDef {
  return isBonusWeaponId(id) ? BONUS_WEAPONS[id] : WEAPONS[id];
}

/** Damage of one hit. Unknown weapons / zones (only possible with unvalidated input) deal 0. */
export function computeDamage(weapon: AnyWeaponId, zone: HitZone): number {
  if (!isAnyWeaponId(weapon) || !isHitZone(zone)) return 0;
  return weaponDef(weapon).damage[zone];
}

// ---------------------------------------------------------------------------
// Shot rate limit (ADR-0019)
// ---------------------------------------------------------------------------

/**
 * Per-shooter shot token bucket, kept in milliseconds of "fire time" so that it works across weapons
 * (bonus weapons included, ADR-0034): `credit / weaponDef(w).fireIntervalMs` is the number of tokens (shots) available with weapon w.
 * Mutated in place by takeShotToken (no allocation per shot).
 */
export interface ShotBucket {
  /** Banked fire time (ms) as of `at`. */
  credit: number;
  /** Clock time of the last evaluation (-Infinity = never: the bucket counts as full). */
  at: number;
}

/** A full bucket (the first SHOT_BURST shots of any weapon are accepted at once). */
export function createShotBucket(): ShotBucket {
  return { credit: 0, at: Number.NEGATIVE_INFINITY };
}

/** Refills the bucket to full (match start). */
export function resetShotBucket(bucket: ShotBucket): void {
  bucket.credit = 0;
  bucket.at = Number.NEGATIVE_INFINITY;
}

/**
 * Shot rate check shared by the server (Room) and practice mode (PracticeAuthority). Token bucket with
 * capacity `burst` shots of the weapon being fired, refilling one token per `fireIntervalMs` of that weapon:
 * the banked fire time grows 1 ms per ms, is capped at `burst * fireIntervalMs` of the weapon being fired,
 * and an accepted shot costs one `fireIntervalMs`. Returns true (and takes the token) when the shot is
 * accepted, false when it comes too fast (or the weapon is unknown).
 *
 * Because the bank is in milliseconds, switching weapons cannot raise the rate: tokens saved with a slow
 * weapon are capped to `burst` shots of a fast one, and tokens saved with a fast weapon are worth
 * proportionally fewer shots of a slow one. Over any window of length T, the fire intervals of the accepted
 * shots add up to at most T + burst * (longest fireIntervalMs used).
 */
export function takeShotToken(bucket: ShotBucket, weapon: AnyWeaponId, now: number, burst: number = SHOT_BURST): boolean {
  if (!isAnyWeaponId(weapon) || !Number.isFinite(now)) return false;
  const interval = weaponDef(weapon).fireIntervalMs;
  // A clock that went backwards adds nothing (and cannot drain the bank either).
  const elapsed = now > bucket.at ? now - bucket.at : 0;
  const credit = Math.min(burst * interval, bucket.credit + elapsed);
  bucket.at = now;
  if (credit < interval) {
    bucket.credit = credit;
    return false;
  }
  bucket.credit = credit - interval;
  return true;
}

/** Hit ratio 0..1 (0 when no shots were fired). */
export function accuracy(shots: number, hits: number): number {
  if (!Number.isFinite(shots) || !Number.isFinite(hits) || shots <= 0) return 0;
  return Math.min(1, Math.max(0, hits / shots));
}

/** Validates a body anchor: both coordinates finite numbers, clamped to [-4, 4]. Anything else -> null. */
export function clampAnchor(a: unknown): BodyAnchor | null {
  if (a === null || typeof a !== 'object') return null;
  const { u, v } = a as { u?: unknown; v?: unknown };
  if (typeof u !== 'number' || typeof v !== 'number' || !Number.isFinite(u) || !Number.isFinite(v)) return null;
  return {
    u: Math.min(ANCHOR_LIMIT, Math.max(-ANCHOR_LIMIT, u)),
    v: Math.min(ANCHOR_LIMIT, Math.max(-ANCHOR_LIMIT, v)),
  };
}

// ---------------------------------------------------------------------------
// Outfit signature & settings validation
// ---------------------------------------------------------------------------

/** Exactly DESCRIPTOR_LENGTH finite numbers in [0, 1]. */
export function isValidSignature(sig: unknown): sig is number[] {
  if (!Array.isArray(sig) || sig.length !== DESCRIPTOR_LENGTH) return false;
  // Index loop (not .every) so holes in sparse arrays are rejected too.
  for (let i = 0; i < sig.length; i++) {
    const x: unknown = sig[i];
    if (typeof x !== 'number' || !Number.isFinite(x) || x < 0 || x > 1) return false;
  }
  return true;
}

const OUTFIT_PATTERN = new RegExp(`^${OUTFIT_TEXT_PREFIX}[A-Za-z0-9+/]{${(OUTFIT_BYTES / 3) * 4}}$`);

/** The newer outfit description as text. Every text of this form can be read. */
export function isValidOutfit(outfit: unknown): outfit is string {
  return typeof outfit === 'string' && OUTFIT_PATTERN.test(outfit);
}

export function isValidSwatch(swatch: unknown): swatch is string {
  return typeof swatch === 'string' && SWATCH_PATTERN.test(swatch);
}

/**
 * A plain object whose every key is a known setting and every value one of SETTINGS_OPTIONS.
 * The empty object is a valid (no-op) patch.
 */
export function isValidSettingsPatch(patch: unknown): patch is Partial<GameSettings> {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return false;
  const proto: unknown = Object.getPrototypeOf(patch);
  if (proto !== Object.prototype && proto !== null) return false;
  const record = patch as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!hasOwn(SETTINGS_OPTIONS, key)) return false;
    const allowed = SETTINGS_OPTIONS[key as keyof typeof SETTINGS_OPTIONS] as readonly unknown[];
    if (!allowed.includes(record[key])) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Colours & teams
// ---------------------------------------------------------------------------

/** First PLAYER_COLORS entry not in `used` (falls back to the first colour if all are taken). */
export function firstFreeColor(used: Iterable<string>): string {
  const taken = new Set(used);
  for (const c of PLAYER_COLORS) if (!taken.has(c)) return c;
  return PLAYER_COLORS[0] ?? '#FFFFFF';
}

/** A lobby character that exists (ADR-0056). */
export function isValidLook(look: unknown): look is number {
  return typeof look === 'number' && Number.isInteger(look) && look >= 0 && look < LOOK_COUNT;
}

/** The first character nobody in the room has, so that players who never pick one look different. */
export function firstFreeLook(used: Iterable<number | undefined>): number {
  const taken = new Set(used);
  for (let look = 0; look < LOOK_COUNT; look++) if (!taken.has(look)) return look;
  return 0;
}

/** Team for a newly joining player: the smaller team, team 0 on a tie. */
export function pickTeam(teams: Iterable<TeamId | null>): TeamId {
  let red = 0;
  let blue = 0;
  for (const t of teams) {
    if (t === 0) red++;
    else if (t === 1) blue++;
  }
  return blue < red ? 1 : 0;
}

/** Balanced assignment for `count` players in join order: 0, 1, 0, 1, ... */
export function balancedTeams(count: number): TeamId[] {
  const out: TeamId[] = [];
  for (let i = 0; i < count; i++) out.push(i % 2 === 0 ? 0 : 1);
  return out;
}

// ---------------------------------------------------------------------------
// Standings & results
// ---------------------------------------------------------------------------

function compareNames(a: string, b: string): number {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la !== lb) return la < lb ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Score that ranks a match (ADR-0034): KILL_POINTS per kill plus bonus points (0 when bonuses are off). */
export function playerScore(p: Pick<PlayerState, 'kills' | 'bonusPoints'>): number {
  return KILL_POINTS * p.kills + (Number.isFinite(p.bonusPoints) ? p.bonusPoints : 0);
}

const sameScore = (a: PlayerState, b: PlayerState): boolean =>
  playerScore(a) === playerScore(b) && a.deaths === b.deaths && a.hits === b.hits;

/**
 * Sorts players best first (score desc, deaths asc, hits desc, name asc, id) and assigns 1-based
 * competition ranks: players with equal score, deaths and hits share a rank ("1, 1, 3").
 * Score = KILL_POINTS * kills + bonusPoints, so with bonuses off this is kills desc as before.
 */
export function rankStandings(players: PlayerState[]): Standing[] {
  const sorted = players.slice().sort(
    (a, b) =>
      playerScore(b) - playerScore(a) ||
      a.deaths - b.deaths ||
      b.hits - a.hits ||
      compareNames(a.name, b.name) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const out: Standing[] = [];
  let rank = 0;
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i]!;
    if (i === 0 || !sameScore(sorted[i - 1]!, p)) rank = i + 1;
    out.push({
      playerId: p.id,
      name: p.name,
      color: p.color,
      team: p.team,
      kills: p.kills,
      deaths: p.deaths,
      shots: p.shots,
      hits: p.hits,
      headshots: p.headshots,
      bonusPoints: p.bonusPoints,
      bonusClaims: p.bonusClaims,
      score: playerScore(p),
      rank,
    });
  }
  return out;
}

/** Team kill totals computed from the players' kills (used when no running score is available). */
export function teamKillTotals(players: readonly PlayerState[]): [number, number] {
  const scores: [number, number] = [0, 0];
  for (const p of players) if (p.team === 0 || p.team === 1) scores[p.team] += p.kills;
  return scores;
}

/** Team points (KILL_POINTS * kills + bonus points of the members) computed from the players. */
export function teamPointTotals(players: readonly PlayerState[]): [number, number] {
  const points: [number, number] = [0, 0];
  for (const p of players) if (p.team === 0 || p.team === 1) points[p.team] += playerScore(p);
  return points;
}

/**
 * True when `player`'s last kill or bonus claim reached the match limit (SPEC §4.3, ADR-0034).
 * Bonuses off: kills (FFA) or team kills (`teamScores`) >= killLimit.
 * Bonuses on: a score limit of killLimit * KILL_POINTS on the player's score (FFA) or team points (teams).
 * killLimit 0 = time only.
 */
export function limitReached(
  settings: Pick<GameSettings, 'mode' | 'killLimit' | 'bonuses'>,
  player: Pick<PlayerState, 'kills' | 'bonusPoints' | 'team'>,
  teamPoints: readonly [number, number] | null,
  teamScores: readonly [number, number] | null,
): boolean {
  const limit = settings.killLimit;
  if (!(limit > 0)) return false;
  if (settings.mode === 'teams') {
    const team = player.team;
    if (team !== 0 && team !== 1) return false;
    if (settings.bonuses) return teamPoints !== null && teamPoints[team] >= limit * KILL_POINTS;
    return teamScores !== null && teamScores[team] >= limit;
  }
  return settings.bonuses ? playerScore(player) >= limit * KILL_POINTS : player.kills >= limit;
}

/**
 * Final results of a match.
 * FFA: winners = every rank-1 player with a score above 0 (at least one kill or bonus; none if nobody scored).
 * Teams: winnerTeam = the team with more team points when bonuses were on, else more kills (null on a draw),
 * winnerIds empty.
 */
export function computeResults(
  players: readonly PlayerState[],
  mode: GameMode,
  reason: EndReason,
  endedAt: number,
  teamScores: readonly [number, number] | null,
  teamPoints: readonly [number, number] | null = null,
  bonuses = false,
): MatchResults {
  const standings = rankStandings(players.slice());
  if (mode === 'teams') {
    const scores: [number, number] = teamScores ? [teamScores[0], teamScores[1]] : teamKillTotals(players);
    const points: [number, number] | null = bonuses
      ? teamPoints
        ? [teamPoints[0], teamPoints[1]]
        : teamPointTotals(players)
      : null;
    const decide = points ?? scores;
    const winnerTeam: TeamId | null = decide[0] > decide[1] ? 0 : decide[1] > decide[0] ? 1 : null;
    return { endedAt, reason, winnerIds: [], winnerTeam, teamScores: scores, bonuses, teamPoints: points, standings };
  }
  const winnerIds = standings.filter((s) => s.rank === 1 && s.score > 0).map((s) => s.playerId);
  return { endedAt, reason, winnerIds, winnerTeam: null, teamScores: null, bonuses, teamPoints: null, standings };
}
