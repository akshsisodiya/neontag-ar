// Reads the result buffer written by modules/neontag-native/cpp/neontag_frame.h (the layout is described there).

import {
  DESCRIPTOR_LENGTH,
  FULL_FRAME,
  NUM_LANDMARKS,
  isFullFrame,
  mapToFullFrame,
  type CropRect,
  type DetectedPose,
  type Landmark,
} from '../logic';

export const LAYOUT_VERSION = 1;
export const HEADER_VALUES = 12;
export const LANDMARK_FLOATS = NUM_LANDMARKS * 4;
export const POSE_FLOATS = LANDMARK_FLOATS + 1 + DESCRIPTOR_LENGTH;
export const MAX_POSES = 8;
const HEADER_BYTES = HEADER_VALUES * 8;
export const FRAME_CAPACITY = HEADER_BYTES + MAX_POSES * POSE_FLOATS * 4;

const PARTIAL = 2;

export interface NativeFrame {
  generation: number;
  /** Native clock (ClockSync turns it into performance.now() time). */
  captureMs: number;
  videoWidth: number;
  videoHeight: number;
  crop: CropRect;
  inferenceMs: number;
  delegate: 'GPU' | 'CPU';
  /** Landmarks already in full-frame coordinates. */
  poses: DetectedPose[];
}

/** Owns the one buffer all frames are copied into. */
export class FrameBuffer {
  readonly buffer = new ArrayBuffer(FRAME_CAPACITY);
  private readonly header = new Float64Array(this.buffer, 0, HEADER_VALUES);
  private readonly floats = new Float32Array(this.buffer, HEADER_BYTES);

  /** Decodes the first `bytes` bytes; null when they are not a complete frame of this layout. */
  read(bytes: number): NativeFrame | null {
    const h = this.header;
    if (bytes < HEADER_BYTES || h[0] !== LAYOUT_VERSION) return null;
    const count = h[11];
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
      poses,
    };
  }

  private pose(offset: number, crop: CropRect): DetectedPose {
    const f = this.floats;
    const landmarks: Landmark[] = [];
    for (let o = offset; o < offset + LANDMARK_FLOATS; o += 4) landmarks.push({ x: f[o], y: f[o + 1], z: f[o + 2], v: f[o + 3] });
    mapToFullFrame(landmarks, crop);
    const kind = f[offset + LANDMARK_FLOATS];
    if (kind === 0) return { landmarks, descriptor: null, descriptorPartial: false };
    const start = offset + LANDMARK_FLOATS + 1;
    const descriptor: number[] = [];
    for (let k = 0; k < DESCRIPTOR_LENGTH; k++) descriptor.push(f[start + k]);
    return { landmarks, descriptor, descriptorPartial: kind === PARTIAL };
  }
}
