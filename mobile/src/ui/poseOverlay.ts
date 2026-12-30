// Turns tracked people into plain screen geometry for the overlay views (pure, tested).

import { LM, buildBody, descriptorSwatch, type Landmark, type Track, type Vec2, type ViewportApi } from '../logic';

/** Skeleton segments (BlazePose indices), as on the web's outfit scan. */
const BONES: ReadonlyArray<readonly [number, number]> = [
  [LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER],
  [LM.LEFT_SHOULDER, LM.LEFT_ELBOW],
  [LM.LEFT_ELBOW, LM.LEFT_WRIST],
  [LM.RIGHT_SHOULDER, LM.RIGHT_ELBOW],
  [LM.RIGHT_ELBOW, LM.RIGHT_WRIST],
  [LM.LEFT_SHOULDER, LM.LEFT_HIP],
  [LM.RIGHT_SHOULDER, LM.RIGHT_HIP],
  [LM.LEFT_HIP, LM.RIGHT_HIP],
  [LM.LEFT_HIP, LM.LEFT_KNEE],
  [LM.LEFT_KNEE, LM.LEFT_ANKLE],
  [LM.RIGHT_HIP, LM.RIGHT_KNEE],
  [LM.RIGHT_KNEE, LM.RIGHT_ANKLE],
];
const MIN_V = 0.5;

/** A line as a rotated box: its centre, length and angle (radians). */
export interface Bone {
  key: number;
  x: number;
  y: number;
  length: number;
  angle: number;
}

export interface PersonOverlay {
  id: number;
  box: { x: number; y: number; w: number; h: number };
  bones: Bone[];
  alpha: number;
  /** Outfit colour, or null while it is not known. */
  swatch: string | null;
}

export function bone(key: number, a: Vec2, b: Vec2): Bone {
  return { key, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, length: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.atan2(b.y - a.y, b.x - a.x) };
}

export function skeleton(landmarks: readonly Landmark[], viewport: ViewportApi): Bone[] {
  const out: Bone[] = [];
  BONES.forEach(([i, j], key) => {
    const a = landmarks[i];
    const b = landmarks[j];
    if (a && b && a.v >= MIN_V && b.v >= MIN_V) out.push(bone(key, viewport.toScreen(a), viewport.toScreen(b)));
  });
  return out;
}

export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Between shoulders and hips, where the outfit's colour is read. null: not all four are seen, or they are too close together. */
export function sampleFrame(landmarks: readonly Landmark[], viewport: ViewportApi): Frame | null {
  const [ls, rs, lh, rh] = [LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER, LM.LEFT_HIP, LM.RIGHT_HIP].map((i) => landmarks[i]);
  if (![ls, rs, lh, rh].every((l) => l && l.v >= MIN_V)) return null;
  const [a, b, c, d] = [ls, rs, lh, rh].map((l) => viewport.toScreen(l));
  const [x0, x1] = [Math.min(a.x, b.x, c.x, d.x), Math.max(a.x, b.x, c.x, d.x)];
  const [y0, y1] = [Math.min(a.y, b.y), Math.max(c.y, d.y)];
  const [w, h] = [(x1 - x0) * 0.6, (y1 - y0) * 0.55];
  return w > 12 && h > 12 ? { x: (x0 + x1 - w) / 2, y: y0 + (y1 - y0) * 0.22, w, h } : null;
}

export function personOverlays(tracks: readonly Track[], viewport: ViewportApi): PersonOverlay[] {
  const out: PersonOverlay[] = [];
  for (const t of tracks) {
    const body = buildBody(t.landmarks, viewport);
    if (!body) continue;
    out.push({
      id: t.id,
      box: body.bounds,
      bones: skeleton(t.landmarks, viewport),
      alpha: t.alpha,
      swatch: t.descriptor ? descriptorSwatch(t.descriptor) : null,
    });
  }
  return out;
}
