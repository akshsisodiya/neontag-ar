// Outfit scan (SPEC §5.8): watches the pipeline's detection frames, guides the player into a good position
// (one person, sensible distance, holding still) and averages the outfit descriptors of 12 good frames into
// the player's signature.
//
// Distances are measured in units of the camera frame's SHORTER side (aspect-corrected), i.e. a fraction of
// the frame width for a portrait selfie camera.

import type {
  CalibrationApi,
  CalibrationProgress,
  CalibrationStatus,
  DetectedPose,
  DetectionFrame,
  SignatureResult,
  VisionPipelineApi,
} from '../types';
import { LM } from '../types';
import { averageDescriptors, descriptorDistance, descriptorSwatch } from './descriptor';
import { encodeOutfit, mergeOutfits } from './outfit';
import { measurePose, suppressNearDuplicates } from './poseGeometry';

export interface CalibrationOptions {
  /** Good frames to collect. */
  samples: number;
  /** Shoulders less visible than this → no_person. */
  minShoulderV: number;
  /** Shoulder width (fraction of the frame's shorter side) below → too_far, above → too_close. */
  minShoulderWidth: number;
  maxShoulderWidth: number;
  /** Another pose wider than this fraction of the main one → multiple_people. */
  secondPersonRatio: number;
  /** Shoulder midpoint movement since the previous frame above this → hold_still. */
  maxMove: number;
}

export const DEFAULT_CALIBRATION_OPTIONS: Readonly<CalibrationOptions> = Object.freeze({
  samples: 12,
  minShoulderV: 0.5,
  minShoulderWidth: 0.1,
  maxShoulderWidth: 0.75,
  secondPersonRatio: 0.6,
  maxMove: 0.04,
});

export interface CalibrationFrameEval {
  status: Exclude<CalibrationStatus, 'done'>;
  /** The largest person (used for the guide skeleton), or null. */
  pose: DetectedPose | null;
  /** Shoulder midpoint of `pose` (aspect-corrected units), for the next frame's movement check. */
  mid: { x: number; y: number } | null;
  /** The descriptor to collect when status is 'capturing'. */
  descriptor: number[] | null;
}

/** Classifies one detection frame (pure). `prevMid` = shoulder midpoint of the previous frame's person. */
export function evaluateCalibrationFrame(
  frame: DetectionFrame,
  prevMid: { x: number; y: number } | null,
  opts: CalibrationOptions = DEFAULT_CALIBRATION_OPTIONS,
): CalibrationFrameEval {
  const W = frame.videoWidth > 0 ? frame.videoWidth : 1;
  const H = frame.videoHeight > 0 ? frame.videoHeight : 1;
  const unit = Math.min(W, H);
  let best: DetectedPose | null = null;
  let bestW = -1;
  let bestMid: { x: number; y: number } | null = null;
  const measured: { pose: DetectedPose; cx: number; cy: number; size: number; quality: number; shoulderW: number }[] = [];
  for (const pose of frame.poses) {
    const m = pose?.landmarks ? measurePose(pose.landmarks, W, H, unit) : null;
    if (m) measured.push({ pose, cx: m.cx, cy: m.cy, size: m.size, quality: m.quality, shoulderW: m.shoulderW });
  }
  // A near-duplicate pose of the scanned person (MediaPipe artefact) is not a second person.
  const widths: number[] = [];
  for (const { pose, cx, cy, shoulderW } of suppressNearDuplicates(measured)) {
    const m = { cx, cy, shoulderW };
    widths.push(m.shoulderW);
    if (m.shoulderW > bestW) {
      bestW = m.shoulderW;
      best = pose;
      bestMid = { x: m.cx, y: m.cy };
    }
  }
  const out = (status: CalibrationFrameEval['status'], descriptor: number[] | null = null): CalibrationFrameEval => ({
    status,
    pose: best,
    mid: bestMid,
    descriptor,
  });
  if (!best) return out('no_person');
  let others = 0;
  for (const w of widths) if (w > opts.secondPersonRatio * bestW) others++;
  // `others` counts the largest person too.
  if (others > 1) return out('multiple_people');
  const ls = best.landmarks[LM.LEFT_SHOULDER];
  const rs = best.landmarks[LM.RIGHT_SHOULDER];
  if (!(ls.v >= opts.minShoulderV) || !(rs.v >= opts.minShoulderV)) return out('no_person');
  if (bestW < opts.minShoulderWidth) return out('too_far');
  if (bestW > opts.maxShoulderWidth) return out('too_close');
  if (prevMid && bestMid && Math.hypot(bestMid.x - prevMid.x, bestMid.y - prevMid.y) > opts.maxMove) {
    return out('hold_still');
  }
  // Shoulders are visible but the torso is cut off: a scan needs the whole shirt patch.
  if (!best.descriptor || best.descriptorPartial) return out('too_close');
  return out('capturing', best.descriptor);
}

/** Averages the collected descriptors into a signature (null when nothing usable was collected), and joins the newer descriptions. */
export function summarizeSamples(samples: readonly number[][], outfits: readonly Uint8Array[] = []): SignatureResult | null {
  const signature = averageDescriptors(samples);
  if (!signature) return null;
  let sum = 0;
  let n = 0;
  for (const s of samples) {
    const d = descriptorDistance(s, signature);
    if (d === null) continue;
    sum += d;
    n++;
  }
  const meanDistance = n > 0 ? sum / n : 1;
  const outfit = mergeOutfits(outfits);
  return {
    signature,
    outfit: outfit && encodeOutfit(outfit),
    swatch: descriptorSwatch(signature),
    quality: Math.min(1, Math.max(0, 1 - 2 * meanDistance)),
    samples: samples.length,
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(v: T): void;
  reject(e: Error): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // Marks the promise as handled: stop() rejecting a result nobody awaited must not log an unhandled rejection.
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

/**
 * Usage: `cal.onProgress(render); cal.start(pipeline); const sig = await cal.result();` (the pipeline must be
 * running on the camera). start() again = retry. stop() cancels: a pending result() rejects with an Error
 * named 'AbortError'.
 */
export class Calibration implements CalibrationApi {
  private readonly opts: CalibrationOptions;
  private unsubscribe: (() => void) | null = null;
  private readonly listeners = new Set<(p: CalibrationProgress) => void>();
  private samples: number[][] = [];
  private outfits: Uint8Array[] = [];
  private prevMid: { x: number; y: number } | null = null;
  private pending: Deferred<SignatureResult> | null = null;
  private finished: SignatureResult | null = null;

  constructor(opts: Partial<CalibrationOptions> = {}) {
    this.opts = { ...DEFAULT_CALIBRATION_OPTIONS, ...opts };
  }

  /** True between start() and completion / stop(). */
  get capturing(): boolean {
    return this.unsubscribe !== null;
  }

  start(pipeline: VisionPipelineApi): void {
    this.detach();
    this.samples = [];
    this.outfits = [];
    this.prevMid = null;
    this.finished = null;
    this.unsubscribe = pipeline.onFrame(this.onFrame);
  }

  stop(): void {
    const wasCapturing = this.capturing;
    this.detach();
    if (wasCapturing && this.pending) {
      const err = new Error('Outfit scan cancelled');
      err.name = 'AbortError';
      this.pending.reject(err);
      this.pending = null;
    }
  }

  onProgress(cb: (p: CalibrationProgress) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  result(): Promise<SignatureResult> {
    if (this.finished) return Promise.resolve(this.finished);
    if (!this.pending) this.pending = deferred<SignatureResult>();
    return this.pending.promise;
  }

  private detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private readonly onFrame = (frame: DetectionFrame): void => {
    if (!this.unsubscribe) return;
    const ev = evaluateCalibrationFrame(frame, this.prevMid, this.opts);
    this.prevMid = ev.mid;
    if (ev.status === 'capturing' && ev.descriptor) {
      this.samples.push(ev.descriptor);
      if (ev.pose?.outfit) this.outfits.push(ev.pose.outfit);
    }
    const target = Math.max(1, this.opts.samples);
    if (this.samples.length >= target) {
      const res = summarizeSamples(this.samples, this.outfits);
      if (res) {
        this.detach();
        this.finished = res;
        this.emit({ status: 'done', fraction: 1, pose: ev.pose });
        this.pending?.resolve(res);
        this.pending = null;
        return;
      }
      // Unusable samples (should not happen): start collecting again.
      this.samples = [];
      this.outfits = [];
    }
    this.emit({ status: ev.status, fraction: this.samples.length / target, pose: ev.pose });
  };

  private emit(p: CalibrationProgress): void {
    for (const cb of this.listeners) {
      try {
        cb(p);
      } catch (err) {
        console.error('[calibration] progress listener failed', err);
      }
    }
  }
}
