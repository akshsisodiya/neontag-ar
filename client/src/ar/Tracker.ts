// Multi-person tracker (SPEC §5.4): associates per-frame pose detections into persistent tracks with stable
// ids, smooths landmarks (One Euro), averages outfit descriptions, and coasts briefly through missed frames.
//
// Coordinates stay in full-frame normalized camera coords; distances are aspect-corrected (units of the
// frame's longest side) so gating behaves the same in portrait and landscape.

import type { DetectedPose, DetectionFrame, FoundBy, Track, TrackerApi } from '../types';
import { NUM_LANDMARKS } from '../types';
import { Clothes, SeenClothes } from './clothes';
import { blendDescriptors } from './descriptor';
import { DEFAULT_ONE_EURO, OneEuroVector, type OneEuroParams } from './OneEuro';
import { blendOutfit } from './outfit';
import { measurePose, suppressNearDuplicates } from './poseGeometry';

export interface TrackerOptions {
  /** Max association cost: shoulder-midpoint distance in body sizes, plus the scale-change penalty. */
  gate: number;
  /** Weight of |ln(size ratio)| added to the association cost. */
  scalePenalty: number;
  /**
   * Weight of the outfit distance (0..1) in the association order, so people who cross paths keep their own
   * track. Only like is compared with like (full / partial views).
   */
  appearancePenalty: number;
  /** Two full views farther apart than this are different people, unless the person hardly moved (body sizes). */
  otherOutfitDistance: number;
  otherOutfitMinMove: number;
  /** Floor of the body size used for gating (fraction of the frame's longest side). */
  minSize: number;
  /** An unmatched track coasts this long (ms since it was last matched) before removal. */
  coastMs: number;
  /** Alpha fades from 1 to 0 over the last `fadeMs` of a track's life. */
  fadeMs: number;
  /** A track matched only once is shown once it is this old (unless contradicted by a newer frame). */
  confirmMs: number;
  /** A non-stale track survives this long without ANY new detection frame (stalled pipeline), then fades. */
  stallMs: number;
  /** Weight of a new descriptor in the running average. */
  descriptorWeight: number;
  /** EMA weight of new landmark visibilities. */
  visibilityAlpha: number;
  /** Landmark smoothing (derivative measured in body sizes per second). */
  oneEuro: OneEuroParams;
}

export const DEFAULT_TRACKER_OPTIONS: Readonly<TrackerOptions> = Object.freeze({
  gate: 1.5,
  scalePenalty: 0.5,
  appearancePenalty: 0.6,
  otherOutfitDistance: 0.7,
  otherOutfitMinMove: 0.5,
  minSize: 0.04,
  coastMs: 1000,
  fadeMs: 300,
  confirmMs: 150,
  stallMs: 1000,
  descriptorWeight: 0.2,
  visibilityAlpha: 0.5,
  oneEuro: DEFAULT_ONE_EURO,
});

/** Max predicted displacement time (ms) when matching moving people. */
const MAX_PREDICT_MS = 200;
/** Velocity samples older than this are not trusted (ms). */
const MAX_VELOCITY_DT_MS = 500;
/** Cap of the shoulder-midpoint speed estimate (frame lengths per ms ≈ 4 frames per second). */
const MAX_SPEED = 0.004;
const CHANNELS = NUM_LANDMARKS * 3;

interface Detection {
  pose: DetectedPose;
  clothes: SeenClothes;
  cx: number;
  cy: number;
  size: number;
  quality: number;
}

interface TrackState {
  pub: Track;
  filter: OneEuroVector;
  clothes: SeenClothes;
  /** Shoulder midpoint at the last match (aspect-corrected) and its velocity (units / ms). */
  cx: number;
  cy: number;
  vx: number;
  vy: number;
  /** Smoothed body size (aspect-corrected). */
  size: number;
  /** Shown by tracks(): matched ≥ 2 times, or created in the very first detection frame. */
  confirmed: boolean;
}

function foundBy(pose: DetectedPose): FoundBy {
  return pose.guessed ? 'box' : pose.cropped ? 'crop' : 'skeleton';
}

export class Tracker implements TrackerApi {
  private readonly opts: TrackerOptions;
  private states: TrackState[] = [];
  private nextId = 1;
  private sawDetections = false;
  private lastFrameTime = Number.NEGATIVE_INFINITY;
  private frameW = 0;
  private frameH = 0;
  /** Scratch buffer for filtering (aspect-corrected landmark coordinates). */
  private readonly buf = new Float64Array(CHANNELS);
  /** For the people of the current picture. */
  private readonly seen: SeenClothes[] = [];

  constructor(opts: Partial<TrackerOptions> = {}) {
    this.opts = { ...DEFAULT_TRACKER_OPTIONS, ...opts };
  }

  update(frame: DetectionFrame): void {
    const t = frame.captureTime;
    if (!Number.isFinite(t)) return;
    const W = frame.videoWidth > 0 ? frame.videoWidth : 1;
    const H = frame.videoHeight > 0 ? frame.videoHeight : 1;
    // A new frame geometry (device rotated, camera switched) invalidates every track: start over as after
    // reset() (ids stay unique).
    if (this.frameW !== 0 && (W !== this.frameW || H !== this.frameH)) {
      this.states = [];
      this.sawDetections = false;
    }
    this.frameW = W;
    this.frameH = H;
    const L = Math.max(W, H);
    const ax = W / L;
    const ay = H / L;
    this.lastFrameTime = Math.max(this.lastFrameTime, t);

    const dets = this.prepareDetections(frame.poses, W, H, L);

    // Forget tracks that coasted too long (relative to this frame).
    this.states = this.states.filter((s) => !(s.pub.stale && t - s.pub.lastSeen > this.opts.coastMs));

    // Greedy association by increasing cost.
    const pairs: Array<{ ti: number; di: number; cost: number }> = [];
    for (let ti = 0; ti < this.states.length; ti++) {
      const s = this.states[ti];
      const dt = Math.min(MAX_PREDICT_MS, Math.max(0, t - s.pub.lastSeen));
      const px = s.cx + s.vx * dt;
      const py = s.cy + s.vy * dt;
      for (let di = 0; di < dets.length; di++) {
        const d = dets[di];
        const dist = Math.min(Math.hypot(d.cx - px, d.cy - py), Math.hypot(d.cx - s.cx, d.cy - s.cy));
        const cost = dist / s.size + this.opts.scalePenalty * Math.abs(Math.log(d.size / s.size));
        if (!(cost < this.opts.gate)) continue;
        const partial = !!d.pose.descriptorPartial;
        const outfit = partial === s.pub.descriptorPartial ? (s.clothes.distanceTo(d.clothes) ?? 0) : 0;
        if (!partial && outfit > this.opts.otherOutfitDistance && dist > this.opts.otherOutfitMinMove * s.size && this.otherClothes(s, d)) continue;
        pairs.push({ ti, di, cost: cost + this.opts.appearancePenalty * Math.min(1, outfit) });
      }
    }
    pairs.sort((a, b) => a.cost - b.cost);
    const trackUsed = new Uint8Array(this.states.length);
    const detUsed = new Uint8Array(dets.length);
    for (const p of pairs) {
      if (trackUsed[p.ti] || detUsed[p.di]) continue;
      trackUsed[p.ti] = 1;
      detUsed[p.di] = 1;
      this.applyMatch(this.states[p.ti], dets[p.di], t, ax, ay);
    }
    for (let ti = 0; ti < this.states.length; ti++) if (!trackUsed[ti]) this.states[ti].pub.stale = true;
    const firstDetectionFrame = !this.sawDetections && dets.length > 0;
    for (let di = 0; di < dets.length; di++) {
      if (!detUsed[di]) this.states.push(this.createTrack(dets[di], t, ax, ay, firstDetectionFrame));
    }
    if (dets.length > 0) this.sawDetections = true;
  }

  tracks(now: number): Track[] {
    const { coastMs, fadeMs, stallMs, confirmMs } = this.opts;
    const out: Track[] = [];
    let write = 0;
    for (const s of this.states) {
      const tr = s.pub;
      const age = now - tr.lastSeen;
      // Stale tracks live `coastMs` after their last match; fresh ones only expire if frames stop coming.
      const end = tr.stale ? coastMs : stallMs + fadeMs;
      if (age > end) continue;
      this.states[write++] = s;
      const visible = s.confirmed || (!tr.stale && now - tr.firstSeen >= confirmMs);
      if (!visible) continue;
      tr.alpha = Math.min(1, Math.max(0, (end - age) / fadeMs));
      out.push(tr);
    }
    this.states.length = write;
    return out;
  }

  reset(): void {
    // Ids keep increasing so they stay unique for the lifetime of the tracker.
    this.states = [];
    this.sawDetections = false;
    this.lastFrameTime = Number.NEGATIVE_INFINITY;
    this.frameW = 0;
    this.frameH = 0;
  }

  /** Number of tracks held internally (including unconfirmed ones). */
  get size(): number {
    return this.states.length;
  }

  /** Valid detections with measurements; near-duplicate poses of the same person are suppressed. */
  private prepareDetections(poses: readonly DetectedPose[], W: number, H: number, L: number): Detection[] {
    const all: Detection[] = [];
    let n = 0;
    for (const pose of poses) {
      if (!pose || !Array.isArray(pose.landmarks) || pose.landmarks.length < NUM_LANDMARKS) continue;
      const m = measurePose(pose.landmarks, W, H, L);
      if (!m) continue;
      const clothes = (this.seen[n++] ??= new SeenClothes());
      clothes.set(pose.descriptor, pose.outfit);
      // Of two finds of one person a real skeleton is always the better one.
      const quality = pose.guessed ? m.quality - 1 : m.quality;
      all.push({ pose, clothes, cx: m.cx, cy: m.cy, size: Math.max(m.size, this.opts.minSize), quality });
    }
    return suppressNearDuplicates(all);
  }

  /** Also in another light: the camera adapts while it moves. Rare, so nothing is kept ready for it. */
  private otherClothes(s: TrackState, d: Detection): boolean {
    const { descriptor, outfit } = s.pub;
    return (new Clothes(descriptor, outfit).distance(d.clothes) ?? 0) > this.opts.otherOutfitDistance;
  }

  private createTrack(d: Detection, t: number, ax: number, ay: number, confirmed: boolean): TrackState {
    const src = d.pose.landmarks;
    const landmarks = src.slice(0, NUM_LANDMARKS).map((l) => ({
      x: Number.isFinite(l.x) ? l.x : 0,
      y: Number.isFinite(l.y) ? l.y : 0,
      z: Number.isFinite(l.z) ? l.z : 0,
      v: Number.isFinite(l.v) ? l.v : 0,
    }));
    const pub: Track = {
      id: this.nextId++,
      landmarks,
      descriptor: d.pose.descriptor ? d.pose.descriptor.slice() : null,
      outfit: d.pose.outfit ? d.pose.outfit.slice() : null,
      descriptorPartial: d.pose.descriptor !== null && !!d.pose.descriptorPartial,
      descriptorSeq: d.pose.descriptor ? 1 : 0,
      firstSeen: t,
      lastSeen: t,
      matchedFrames: 1,
      stale: false,
      alpha: 1,
      foundBy: foundBy(d.pose),
      identity: { playerId: null, confidence: 0 },
    };
    const state: TrackState = {
      pub,
      filter: new OneEuroVector(CHANNELS, this.opts.oneEuro),
      clothes: new SeenClothes(),
      cx: d.cx,
      cy: d.cy,
      vx: 0,
      vy: 0,
      size: d.size,
      confirmed,
    };
    state.clothes.set(pub.descriptor, pub.outfit);
    // Prime the filter with the first sample (passes through unchanged).
    this.filterInto(state, src, t, ax, ay, d.size);
    return state;
  }

  private applyMatch(s: TrackState, d: Detection, t: number, ax: number, ay: number): void {
    const tr = s.pub;
    const dtMs = t - tr.lastSeen;
    if (dtMs > 0 && dtMs < MAX_VELOCITY_DT_MS) {
      s.vx = 0.5 * s.vx + (0.5 * (d.cx - s.cx)) / dtMs;
      s.vy = 0.5 * s.vy + (0.5 * (d.cy - s.cy)) / dtMs;
      const sp = Math.hypot(s.vx, s.vy);
      if (sp > MAX_SPEED) {
        s.vx *= MAX_SPEED / sp;
        s.vy *= MAX_SPEED / sp;
      }
    } else if (dtMs >= MAX_VELOCITY_DT_MS) {
      s.vx = 0;
      s.vy = 0;
    }
    s.cx = d.cx;
    s.cy = d.cy;
    s.size = 0.7 * s.size + 0.3 * d.size;

    this.filterInto(s, d.pose.landmarks, t, ax, ay, s.size);
    const a = this.opts.visibilityAlpha;
    const src = d.pose.landmarks;
    for (let i = 0; i < NUM_LANDMARKS; i++) {
      const v = src[i].v;
      if (Number.isFinite(v)) tr.landmarks[i].v += a * (v - tr.landmarks[i].v);
    }
    this.takeOutfit(s, d.pose);
    tr.matchedFrames++;
    tr.lastSeen = Math.max(tr.lastSeen, t);
    tr.stale = false;
    tr.foundBy = foundBy(d.pose);
    if (tr.matchedFrames >= 2) s.confirmed = true;
  }

  /** A full view of the outfit replaces partial ones; a partial view never alters a full one. */
  private takeOutfit(s: TrackState, pose: DetectedPose): void {
    const tr = s.pub;
    if (!pose.descriptor) return;
    const partial = !!pose.descriptorPartial;
    if (partial && tr.descriptor && !tr.descriptorPartial) return;
    const { descriptorWeight } = this.opts;
    const startOver = !partial && tr.descriptorPartial;
    tr.descriptor = blendDescriptors(startOver ? null : tr.descriptor, pose.descriptor, descriptorWeight);
    if (startOver) tr.outfit = null;
    if (pose.outfit) {
      if (tr.outfit) blendOutfit(tr.outfit, pose.outfit, descriptorWeight);
      else tr.outfit = pose.outfit.slice();
    }
    s.clothes.set(tr.descriptor, tr.outfit);
    tr.descriptorPartial = partial;
    tr.descriptorSeq++;
  }

  /** Runs the One Euro filter on aspect-corrected coords and writes x/y/z into the public landmarks. */
  private filterInto(
    s: TrackState,
    src: readonly { x: number; y: number; z: number }[],
    t: number,
    ax: number,
    ay: number,
    size: number,
  ): void {
    const b = this.buf;
    for (let i = 0; i < NUM_LANDMARKS; i++) {
      const l = src[i];
      b[i * 3] = l.x * ax;
      b[i * 3 + 1] = l.y * ay;
      b[i * 3 + 2] = l.z * ax;
    }
    s.filter.filter(b, t, size, b);
    const out = s.pub.landmarks;
    for (let i = 0; i < NUM_LANDMARKS; i++) {
      out[i].x = b[i * 3] / ax;
      out[i].y = b[i * 3 + 1] / ay;
      out[i].z = b[i * 3 + 2] / ax;
    }
  }
}
