// Helpers for the vision unit tests: synthetic poses and RGBA images (no DOM needed).
// Only imported by *.test.ts files.

import { computeDescriptor } from './descriptor';
import { describeOutfit, encodeOutfit } from './outfit';
import type { DetectedPose, DetectionFrame, Landmark } from '../types';
import { FULL_FRAME, LM, NUM_LANDMARKS } from '../types';

export type RGB = readonly [number, number, number];

export interface SynthImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export function makeImage(width: number, height: number, bg: RGB): SynthImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = bg[0];
    data[i * 4 + 1] = bg[1];
    data[i * 4 + 2] = bg[2];
    data[i * 4 + 3] = 255;
  }
  return { data, width, height };
}

/** Fills the pixel rectangle [x0,x1) × [y0,y1) (clamped to the image). */
export function fillRect(img: SynthImage, x0: number, y0: number, x1: number, y1: number, c: RGB): void {
  const xa = Math.max(0, Math.floor(x0));
  const xb = Math.min(img.width, Math.ceil(x1));
  const ya = Math.max(0, Math.floor(y0));
  const yb = Math.min(img.height, Math.ceil(y1));
  for (let y = ya; y < yb; y++) {
    for (let x = xa; x < xb; x++) {
      const i = (y * img.width + x) * 4;
      img.data[i] = c[0];
      img.data[i + 1] = c[1];
      img.data[i + 2] = c[2];
    }
  }
}

/** Deterministic pseudo random generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Adds uniform noise of ±amp to every RGB channel. */
export function addNoise(img: SynthImage, amp: number, seed = 1): void {
  const r = rng(seed);
  for (let i = 0; i < img.data.length; i += 4) {
    for (let c = 0; c < 3; c++) img.data[i + c] = img.data[i + c] + (r() * 2 - 1) * amp;
  }
}

export interface UprightPoseSpec {
  /** Horizontal centre (normalized). */
  cx: number;
  /** Shoulder line y (normalized). */
  shoulderY: number;
  /** Shoulder width (normalized x units). */
  shoulderW: number;
  /** Shoulder → hip distance (normalized y units). */
  torsoH: number;
  /** Hip → knee distance (normalized y units). */
  thighH: number;
  /** Per-landmark visibility overrides. */
  vis?: Partial<Record<number, number>>;
}

/**
 * Builds 33 landmarks of a person standing upright facing the camera (their left shoulder appears on the
 * RIGHT of the image, as for a real person facing a back camera).
 */
export function uprightPose(spec: UprightPoseSpec): Landmark[] {
  const { cx, shoulderY, shoulderW, torsoH, thighH } = spec;
  const lms: Landmark[] = [];
  for (let i = 0; i < NUM_LANDMARKS; i++) lms.push({ x: cx, y: shoulderY, z: 0, v: 1 });
  const set = (i: number, x: number, y: number): void => {
    lms[i] = { x, y, z: 0, v: spec.vis?.[i] ?? 1 };
  };
  const half = shoulderW / 2;
  const headY = shoulderY - torsoH * 0.45;
  set(LM.NOSE, cx, headY);
  set(1, cx + half * 0.12, headY - torsoH * 0.04);
  set(LM.LEFT_EYE, cx + half * 0.18, headY - torsoH * 0.04);
  set(3, cx + half * 0.24, headY - torsoH * 0.04);
  set(4, cx - half * 0.12, headY - torsoH * 0.04);
  set(LM.RIGHT_EYE, cx - half * 0.18, headY - torsoH * 0.04);
  set(6, cx - half * 0.24, headY - torsoH * 0.04);
  set(LM.LEFT_EAR, cx + half * 0.42, headY);
  set(LM.RIGHT_EAR, cx - half * 0.42, headY);
  set(LM.MOUTH_LEFT, cx + half * 0.12, headY + torsoH * 0.06);
  set(LM.MOUTH_RIGHT, cx - half * 0.12, headY + torsoH * 0.06);
  set(LM.LEFT_SHOULDER, cx + half, shoulderY);
  set(LM.RIGHT_SHOULDER, cx - half, shoulderY);
  set(LM.LEFT_ELBOW, cx + half * 1.15, shoulderY + torsoH * 0.55);
  set(LM.RIGHT_ELBOW, cx - half * 1.15, shoulderY + torsoH * 0.55);
  set(LM.LEFT_WRIST, cx + half * 1.2, shoulderY + torsoH * 1.05);
  set(LM.RIGHT_WRIST, cx - half * 1.2, shoulderY + torsoH * 1.05);
  for (let i = 17; i <= 22; i++) {
    const left = i % 2 === 1;
    set(i, cx + (left ? 1 : -1) * half * 1.22, shoulderY + torsoH * 1.15);
  }
  const hipY = shoulderY + torsoH;
  set(LM.LEFT_HIP, cx + half * 0.62, hipY);
  set(LM.RIGHT_HIP, cx - half * 0.62, hipY);
  set(LM.LEFT_KNEE, cx + half * 0.58, hipY + thighH);
  set(LM.RIGHT_KNEE, cx - half * 0.58, hipY + thighH);
  set(LM.LEFT_ANKLE, cx + half * 0.55, hipY + thighH * 2);
  set(LM.RIGHT_ANKLE, cx - half * 0.55, hipY + thighH * 2);
  set(29, cx + half * 0.55, hipY + thighH * 2.05);
  set(30, cx - half * 0.55, hipY + thighH * 2.05);
  set(31, cx + half * 0.7, hipY + thighH * 2.1);
  set(32, cx - half * 0.7, hipY + thighH * 2.1);
  return lms;
}

/** Translates / scales a pose (normalized coords) about its shoulder midpoint. */
export function transformPose(lms: readonly Landmark[], dx: number, dy: number, scale = 1): Landmark[] {
  const ls = lms[LM.LEFT_SHOULDER];
  const rs = lms[LM.RIGHT_SHOULDER];
  const mx = (ls.x + rs.x) / 2;
  const my = (ls.y + rs.y) / 2;
  return lms.map((l) => ({ x: mx + (l.x - mx) * scale + dx, y: my + (l.y - my) * scale + dy, z: l.z, v: l.v }));
}

/** Paints a shirt (shoulders → hips) and trousers (hips → knees+) for an upright pose. */
export function paintPerson(img: SynthImage, lms: readonly Landmark[], shirt: RGB, trousers: RGB | null): void {
  const W = img.width;
  const H = img.height;
  const ls = lms[LM.LEFT_SHOULDER];
  const rs = lms[LM.RIGHT_SHOULDER];
  const lh = lms[LM.LEFT_HIP];
  const lk = lms[LM.LEFT_KNEE];
  const x0 = Math.min(ls.x, rs.x) * W;
  const x1 = Math.max(ls.x, rs.x) * W;
  const sy = Math.min(ls.y, rs.y) * H;
  const hy = lh.y * H;
  fillRect(img, x0, sy - 4, x1, hy + 2, shirt);
  if (trousers) {
    const ky = lk.y * H;
    const w = (x1 - x0) * 0.75;
    const c = (x0 + x1) / 2;
    fillRect(img, c - w / 2, hy + 2, c + w / 2, ky + (ky - hy) * 0.3, trousers);
  }
}

export function makeFrame(poses: DetectedPose[], captureTime: number, videoWidth = 1280, videoHeight = 720): DetectionFrame {
  return { poses, captureTime, videoWidth, videoHeight, crop: { ...FULL_FRAME }, inferenceMs: 20 };
}

export function makeDetected(landmarks: Landmark[], descriptor: number[] | null = null, descriptorPartial = false): DetectedPose {
  return { landmarks, descriptor, descriptorPartial };
}

/** A synthetic descriptor whose shirt region is concentrated on `shirtBin` and trousers on `trouserBin`. */
export function syntheticDescriptor(shirtBin: number, trouserBin: number | null, spread = 0.1): number[] {
  const d = new Array<number>(56).fill(0);
  d[shirtBin] = 1 - spread;
  d[(shirtBin + 1) % 28] += spread;
  if (trouserBin !== null) {
    d[28 + trouserBin] = 1 - spread;
    d[28 + ((trouserBin + 1) % 28)] += spread;
  }
  return d;
}

export interface Worn {
  descriptor: number[];
  outfit: Uint8Array;
  /** As the server hands it out. */
  text: string;
}

/** Both descriptions of somebody in these clothes, read from a drawn picture. `light`: brightness of red, green and blue. */
export function wear({ top, middle = top, legs, light = [1, 1, 1], noise = 8, seed = 1 }: { top: RGB; middle?: RGB; legs: RGB; light?: RGB; noise?: number; seed?: number }): Worn {
  const lit = (c: RGB): RGB => [c[0] * light[0], c[1] * light[1], c[2] * light[2]];
  const image = makeImage(360, 640, lit([150, 155, 160]));
  fillRect(image, 90, 140, 270, 330, lit(top));
  fillRect(image, 150, 140, 210, 330, lit(middle));
  fillRect(image, 90, 325, 270, 640, lit(legs));
  addNoise(image, noise, seed);
  const pose = uprightPose({ cx: 0.5, shoulderY: 0.25, shoulderW: 0.28, torsoH: 0.25, thighH: 0.2 });
  const descriptor = computeDescriptor(image, pose);
  const outfit = describeOutfit(image, pose);
  if (!descriptor || !outfit) throw new Error('not readable');
  return { descriptor, outfit, text: encodeOutfit(outfit) };
}
