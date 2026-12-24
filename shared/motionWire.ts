// How a phone's movement travels: used by the game (protocol.ts `motion` / `motions`) and by the hidden test page
// (motionTest.ts). CONTRACT FILE. No browser or Node API here: the native app uses it too.

import type { PhoneSample } from './motionMatch';

/** Readings per batch at most. */
export const MOTION_MAX_SAMPLES = 12;
/** A phone reads its sensors this often ... */
export const MOTION_SAMPLE_MS = 60;
/** ... and sends a batch this often (4 per second). The server passes the batches on at the same pace. */
export const MOTION_BATCH_MS = 250;
/** Longest time between the start of a batch and its last reading. */
export const MOTION_MAX_SPAN_MS = 2000;

/** Where a phone's compass direction comes from. 'none': it has none. */
export type CompassSource = 'none' | 'ios' | 'absolute';

/**
 * One reading as whole numbers: [ms after the batch start, turn, tilt, roll, compass or null], angles in tenths of a degree.
 * Turn and compass 0..3599 clockwise, tilt -900..900 (up), roll -1800..1800 (right side of the screen higher).
 */
export type WireSample = [number, number, number, number, number | null];

export interface MotionBatch {
  /** Start of the batch, server clock (epoch ms). */
  t0: number;
  /** 1..MOTION_MAX_SAMPLES readings with rising times. */
  s: WireSample[];
  compass: CompassSource;
  /** The phone's estimate of the server clock cannot be wrong by more than this (ms, 0..60000). */
  clockErr: number;
  /** Screen angle of the phone, 0..359. */
  screen: number;
}

export function fromWire(t0: number, s: WireSample): PhoneSample & { roll: number } {
  return { t: t0 + s[0], yaw: s[1] / 10, pitch: s[2] / 10, roll: s[3] / 10, heading: s[4] === null ? null : s[4] / 10 };
}

const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

function parseSample(raw: unknown): WireSample | null {
  if (!Array.isArray(raw) || raw.length !== 5) return null;
  const [dt, turn, tilt, roll, compass] = raw as unknown[];
  if (!isInt(dt, 0, MOTION_MAX_SPAN_MS) || !isInt(turn, 0, 3599) || !isInt(tilt, -900, 900) || !isInt(roll, -1800, 1800)) return null;
  if (compass !== null && !isInt(compass, 0, 3599)) return null;
  return [dt, turn, tilt, roll, compass];
}

/** Checks the fields of a batch and returns a clean copy (unknown fields are not carried over), or null. */
export function parseMotionBatch(raw: Readonly<Record<string, unknown>>): MotionBatch | null {
  const { t0, s, compass, clockErr, screen } = raw;
  if (!isInt(t0, 0, Number.MAX_SAFE_INTEGER) || !isInt(clockErr, 0, 60_000) || !isInt(screen, 0, 359)) return null;
  if (compass !== 'none' && compass !== 'ios' && compass !== 'absolute') return null;
  if (!Array.isArray(s) || s.length < 1 || s.length > MOTION_MAX_SAMPLES) return null;
  const samples: WireSample[] = [];
  let last = -1;
  for (const item of s as unknown[]) {
    const v = parseSample(item);
    if (!v || v[0] <= last) return null;
    last = v[0];
    samples.push(v);
  }
  return { t0, s: samples, compass, clockErr, screen };
}
