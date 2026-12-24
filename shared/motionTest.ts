// Contract of the hidden test page /motion-test/ (issue #94, ADR-0043): messages of its relay and the format of its recordings.
// Not part of the game protocol. Goes away together with the page (docs/motion-test.md → "Removing the page").

import type { PhoneSample } from './motionMatch';

// ---------------------------------------------------------------------------------------------------------------
// Relay (server/motionTest.ts), WebSocket at MOTION_TEST_WS_PATH. JSON text messages.
// ---------------------------------------------------------------------------------------------------------------

export const MOTION_TEST_PATH = '/motion-test/';
export const MOTION_TEST_WS_PATH = '/motion-test/ws';

/** Letters and digits that cannot be confused, as in the room codes, but longer: nobody should find a test by guessing. */
export const MT_CODE_LENGTH = 6;
export const MT_MAX_PHONES = 6;
export const MT_MAX_SESSIONS = 20;
export const MT_MAX_CONNECTIONS = 120;
export const MT_MAX_MESSAGE_BYTES = 1024;
/** Messages per second and connection (4 batches + pings), with this many at once after a hiccup. */
export const MT_MSG_RATE = 10;
export const MT_MSG_BURST = 40;
export const MT_MAX_SAMPLES = 12;
/** A test ends after this long in any case ... */
export const MT_SESSION_MAX_MS = 3 * 60 * 60_000;
/** ... and this long after the filming phone has gone. */
export const MT_HOST_GRACE_MS = 5 * 60_000;
/** A connection that neither starts nor joins a test is closed. */
export const MT_IDLE_MS = 20_000;

export const MT_SAMPLE_MS = 60;
export const MT_BATCH_MS = 250;

export type MtErrorCode = 'BAD_MESSAGE' | 'NOT_FOUND' | 'FULL' | 'BUSY' | 'RATE_LIMITED' | 'ENDED';
/** Close codes after which a phone must not reconnect by itself. */
export const MT_CLOSE_ENDED = 4100;
export const MT_CLOSE_REPLACED = 4101;
export const MT_CLOSE_REFUSED = 4102;

/** Where a phone's compass direction comes from. 'none': it has none. */
export type CompassSource = 'none' | 'ios' | 'absolute';

/**
 * One reading as whole numbers: [ms after the batch start, turn, tilt, roll, compass or null], angles in tenths of a degree.
 * Turn and compass 0..3599 clockwise, tilt -900..900 (up), roll -1800..1800 (right side of the screen higher).
 */
export type WireSample = [number, number, number, number, number | null];

export type MtClientMessage =
  /** Same shape as the game's ping, so the client's Connection class works for both. */
  | { t: 'ping'; id: number; clientTime: number }
  /** Starts a test, or comes back to it (`code` + `key`) after a lost connection. */
  | { t: 'host'; code?: string; key?: string }
  /** `key`: comes back to the same place. */
  | { t: 'join'; code: string; name?: string; key?: string; device?: string }
  | { t: 'motion'; t0: number; s: WireSample[]; compass: CompassSource; clockErr: number; screen: number }
  /** Filming phone only: tells the others that it records. */
  | { t: 'rec'; on: boolean }
  /** Leaves; the filming phone ends the test for everybody. */
  | { t: 'bye' };

export interface MtPhone {
  slot: number;
  name: string;
  /** For example "iPhone 18, Safari 18"; '' = not told. */
  device: string;
  online: boolean;
}

export type MtServerMessage =
  | { t: 'pong'; id: number; clientTime: number; serverTime: number }
  | { t: 'hosting'; code: string; key: string; phones: MtPhone[] }
  | { t: 'joined'; code: string; slot: number; name: string; key: string }
  /** To the filming phone, whenever a phone joins, goes or comes back. */
  | { t: 'phones'; phones: MtPhone[] }
  | { t: 'motion'; slot: number; t0: number; s: WireSample[]; compass: CompassSource; clockErr: number; screen: number }
  /** To the player phones. */
  | { t: 'state'; host: boolean; recording: boolean }
  | { t: 'error'; code: MtErrorCode; message: string };

/** Player A, Player B, ... */
export const slotLetter = (slot: number): string => String.fromCharCode(65 + slot);
export const defaultName = (slot: number): string => `Player ${slotLetter(slot)}`;

export function fromWire(t0: number, s: WireSample): PhoneSample & { roll: number } {
  return { t: t0 + s[0], yaw: s[1] / 10, pitch: s[2] / 10, roll: s[3] / 10, heading: s[4] === null ? null : s[4] / 10 };
}

// ---------------------------------------------------------------------------------------------------------------
// Recording: one JSON file. Body points and movement as whole numbers; no pictures, no colours, no typed names.
// All times are ms after `start` (server clock).
// ---------------------------------------------------------------------------------------------------------------

export const RECORDING_FORMAT = 'neontag-motion-test';
export const RECORDING_VERSION = 1;
/** Body points: x and y as 1/10000 of the picture width / height, z as 1/10000 of the width, visibility in %. */
export const POINT_SCALE = 10_000;
/** Numbers per person in Recording.people: picture number, person number, then x, y, z, v of each of the BODY_POINTS. */
export const PERSON_HEAD = 2;

/** 'bystander', or the slot of the phone this person holds; null = not known (any more). */
export type Truth = number | 'bystander' | null;

export type PhoneClass = 'unknown' | 'iphone' | 'cheap-android' | 'better-android';

export interface RecordedPhone {
  slot: number;
  /** Operating system and browser with main version only. */
  device: string;
  compass: CompassSource;
  /** [time, turn, tilt, roll, compass] as in WireSample. */
  samples: [number, number, number, number, number | null][];
  /** [time, estimated clock error in ms, screen angle], when they change. */
  clock: [number, number, number][];
}

export interface Recording {
  format: typeof RECORDING_FORMAT;
  version: typeof RECORDING_VERSION;
  app: { build: string; model: string; delegate: string; detectMaxSize: number };
  /** Server clock at the start (ms since 1970). */
  start: number;
  durationMs: number;
  /** Why it ended: 'stopped' or 'full' (memory limit). */
  end: string;
  film: {
    device: string;
    phoneClass: PhoneClass;
    facing: string;
    /** Not reported by browsers: an assumption, along the longer side. */
    fovLongDeg: number;
    /** [time, width, height] of the camera picture, when it changes. */
    video: [number, number, number][];
    /** [time, highest number of people looked for]. */
    maxPeople: [number, number][];
    /** The filming phone's own movement, same columns as RecordedPhone.samples. Empty without permission. */
    samples: [number, number, number, number, number | null][];
    clock: [number, number, number][];
    compass: CompassSource;
  };
  phones: RecordedPhone[];
  /** Every analysed picture: time, detection time in ms, people found. */
  frames: { t: number[]; ms: number[]; n: number[] };
  /** Names of the columns, for people who read the file. */
  points: readonly string[];
  /** One row per person and stored picture (see PERSON_HEAD); the first number is an index into `frames`. */
  people: number[][];
  /** What the operator marked: [time, person number, who]. */
  truth: [number, number, Truth][];
}

function isRow(v: unknown, length: number): v is number[] {
  return Array.isArray(v) && v.length === length && v.every((x) => typeof x === 'number' && Number.isFinite(x));
}

const isSample = (v: unknown): boolean => Array.isArray(v) && v.length === 5 && isRow(v.slice(0, 4), 4) && (v[4] === null || Number.isFinite(v[4]));

/** Checks a parsed file. Returns what is wrong, or null. */
export function recordingProblem(raw: unknown, pointCount: number): string | null {
  const r = raw as Recording;
  if (typeof raw !== 'object' || raw === null || r.format !== RECORDING_FORMAT) return 'not a recording of the motion test page';
  if (r.version !== RECORDING_VERSION) return `recording version ${String(r.version)}, expected ${RECORDING_VERSION}`;
  if (!Number.isFinite(r.start) || !Number.isFinite(r.durationMs)) return 'no start time or duration';
  const f = r.film;
  if (typeof f !== 'object' || f === null || !Number.isFinite(f.fovLongDeg)) return '"film" is damaged';
  if (!Array.isArray(f.video) || !f.video.length || !f.video.every((v) => isRow(v, 3) && v[1] > 0 && v[2] > 0)) return 'no camera size';
  if (!Array.isArray(f.maxPeople) || !f.maxPeople.every((v) => isRow(v, 2))) return '"film.maxPeople" is damaged';
  if (!Array.isArray(f.samples) || !f.samples.every(isSample)) return '"film.samples" is damaged';
  const n = r.frames?.t?.length;
  if (!Array.isArray(r.frames?.t) || !isRow(r.frames.t, n) || !isRow(r.frames.ms, n) || !isRow(r.frames.n, n)) return '"frames" is damaged';
  if (!Array.isArray(r.phones) || !r.phones.every((p) => Number.isInteger(p?.slot) && Array.isArray(p.samples) && p.samples.every(isSample))) return '"phones" is damaged';
  const cols = PERSON_HEAD + 4 * pointCount;
  if (!Array.isArray(r.people) || !r.people.every((p) => isRow(p, cols) && p[0] >= 0 && p[0] < n)) return '"people" is damaged';
  const who = (v: unknown): boolean => v === null || v === 'bystander' || Number.isInteger(v);
  if (!Array.isArray(r.truth) || !r.truth.every((v) => Array.isArray(v) && v.length === 3 && isRow(v.slice(0, 2), 2) && who(v[2]))) return '"truth" is damaged';
  return null;
}
