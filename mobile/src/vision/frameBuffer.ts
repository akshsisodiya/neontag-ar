// Reads the result buffer written by modules/neontag-native/cpp/neontag_frame.h (the layout is described there).

import {
  DESCRIPTOR_LENGTH,
  FULL_FRAME,
  NUM_LANDMARKS,
  OUTFIT_BYTES,
  isFullFrame,
  mapToFullFrame,
  type CropRect,
  type DetectedPose,
  type FinderStats,
  type Landmark,
} from '../logic';

export const LAYOUT_VERSION = 3;
export const HEADER_VALUES = 16;
export const LANDMARK_FLOATS = NUM_LANDMARKS * 4;
export const POSE_FLOATS = LANDMARK_FLOATS + 1 + DESCRIPTOR_LENGTH + 1 + 5 + OUTFIT_BYTES / 4;
export const MAX_POSES = 8;
const HEADER_BYTES = HEADER_VALUES * 8;
export const FRAME_CAPACITY = HEADER_BYTES + MAX_POSES * POSE_FLOATS * 4;

const PARTIAL = 2;
/** From the start of a person, in floats. */
const LIGHT = LANDMARK_FLOATS + 1 + DESCRIPTOR_LENGTH;
/** How the person was found, then x, y, w, h of the box. */
const FOUND_BY = LIGHT + 1;
const BOX = FOUND_BY + 1;
const OUTFIT = BOX + 4;
/** Values of FOUND_BY; 0 = the pose model in the whole picture. */
const BY_CROP = 1;
const BY_BOX = 2;

export interface NativeFrame {
  generation: number;
  /** Native clock (ClockSync turns it into performance.now() time). */
  captureMs: number;
  videoWidth: number;
  videoHeight: number;
  crop: CropRect;
  inferenceMs: number;
  delegate: 'GPU' | 'CPU';
  /** Null while the person detector is not loaded. */
  finder: FinderStats | null;
  /** Landmarks already in full-frame coordinates. */
  poses: DetectedPose[];
}

/** Owns the one buffer all frames are copied into. */
export class FrameBuffer {
  readonly buffer = new ArrayBuffer(FRAME_CAPACITY);
  private readonly header = new Float64Array(this.buffer, 0, HEADER_VALUES);
  private readonly floats = new Float32Array(this.buffer, HEADER_BYTES);
  private readonly bytes = new Uint8Array(this.buffer, HEADER_BYTES);

  /** Decodes the first `bytes` bytes; null when they are not a complete frame of this layout. */
  read(bytes: number): NativeFrame | null {
    const h = this.header;
    if (bytes < HEADER_BYTES || h[0] !== LAYOUT_VERSION) return null;
    const count = h[15];
    if (!Number.isInteger(count) || count < 0 || count > MAX_POSES || bytes < HEADER_BYTES + count * POSE_FLOATS * 4) return null;
    const rect: CropRect = { x: h[5], y: h[6], w: h[7], h: h[8] };
    const crop = isFullFrame(rect) ? FULL_FRAME : rect;
    const poses: DetectedPose[] = [];
    for (let i = 0; i < count; i++) poses.push(this.pose(i * POSE_FLOATS, crop));
    return {
      generation: h[1],
      captureMs: h[2],
      videoWidth: h[3],
      videoHeight: h[4],
      crop,
      inferenceMs: h[9],
      delegate: h[10] === 1 ? 'GPU' : 'CPU',
      finder: h[11] >= 0 ? { every: h[11], poseMs: h[12], detectorMs: h[13], cropMs: h[14] } : null,
      poses,
    };
  }

  private pose(offset: number, crop: CropRect): DetectedPose {
    const f = this.floats;
    const landmarks: Landmark[] = [];
    for (let o = offset; o < offset + LANDMARK_FLOATS; o += 4) landmarks.push({ x: f[o], y: f[o + 1], z: f[o + 2], v: f[o + 3] });
    mapToFullFrame(landmarks, crop);
    const pose: DetectedPose = {
      landmarks,
      descriptor: null,
      descriptorPartial: false,
      outfit: null,
      light: f[offset + LIGHT] >= 0 ? f[offset + LIGHT] : null,
    };
    const b = offset + BOX;
    if (f[b + 2] > 0) pose.box = { x: f[b], y: f[b + 1], w: f[b + 2], h: f[b + 3] };
    if (f[offset + FOUND_BY] === BY_CROP) pose.cropped = true;
    if (f[offset + FOUND_BY] === BY_BOX) pose.guessed = true;
    const kind = f[offset + LANDMARK_FLOATS];
    if (kind === 0) return pose;
    pose.descriptorPartial = kind === PARTIAL;
    const start = offset + LANDMARK_FLOATS + 1;
    pose.descriptor = [];
    for (let k = 0; k < DESCRIPTOR_LENGTH; k++) pose.descriptor.push(f[start + k]);
    // All zero = could not be read.
    const at = (offset + OUTFIT) * 4;
    for (let k = at; k < at + OUTFIT_BYTES && !pose.outfit; k++) if (this.bytes[k] !== 0) pose.outfit = this.bytes.slice(at, at + OUTFIT_BYTES);
    return pose;
  }
}
