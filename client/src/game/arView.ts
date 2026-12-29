// How this frame looks through the camera, for things that are placed in the room (practice drones ADR-0031, bonus target ADR-0034):
// camera pose from the motion sensors (or the fixed basis without them) and projection onto the screen. Shared by DroneStage and
// BonusStage. Nothing here allocates per frame.

import {
  azimuthOf,
  cameraBasis,
  createBasis,
  elevationOf,
  fixedBasis,
  focalPx,
  FOV_DEFAULT_DEG,
  quat,
  vec3,
  type Projected,
} from '../ar/devicePose';
import type { BodyShapes, FacingMode, MotionSensorApi, RenderTarget, ViewportApi } from '../types';
import type { DroneView } from './drones';

/** The camera image lags the motion sensor: drones are placed with the pose this long ago. */
const CAMERA_LATENCY_MS = 50;
/** Drones are hidden this long after the screen rotates (angle and size change at different moments). */
const ROTATE_HIDE_MS = 250;

/** Everybody and everything that can be aimed at this frame: three lists with the same order. */
export interface Scene {
  targets: RenderTarget[];
  bodies: Array<BodyShapes | null>;
  /** Draw layer per target (0 = a person in the camera image, 1 = a practice drone drawn over it): aim tie-break. */
  readonly layers: number[];
}

export class ArView {
  readonly basis = createBasis();
  readonly view: DroneView = { world: false, headingAz: 0, headingEl: 0, halfX: 30, halfY: 50 };
  /** Camera field of view (degrees along the frame's long side). */
  fovDeg = FOV_DEFAULT_DEG;
  /** Focal length (CSS px), scope zoom included. */
  focal = 1;
  /** World-locked with the motion sensors this frame. */
  world = false;
  /** Drones are hidden until then (the screen has just rotated). */
  hiddenUntil = 0;
  /** Scratch values for the stages. */
  readonly dir = vec3();
  readonly cam = vec3();
  readonly proj: Projected = { x: 0, y: 0, depth: 0 };
  private readonly poseQ = quat();
  private lastScreenAngle = -1;

  constructor(private readonly viewport: ViewportApi, private readonly motion: MotionSensorApi) {}

  /**
   * Camera pose and projection for world-locked drones and the bonus target (motion sensors, or the fixed basis):
   * sets basis, world, focal and view. No allocation.
   */
  update(now: number, W: number, H: number, facing: FacingMode): void {
    const motion = this.motion;

    // Camera pose.
    const angle = motion.screenAngle();
    if (angle !== this.lastScreenAngle) {
      if (this.lastScreenAngle >= 0) this.hiddenUntil = now + ROTATE_HIDE_MS;
      this.lastScreenAngle = angle;
    }
    const world = facing === 'environment' && motion.state === 'active' && motion.readPose(now - CAMERA_LATENCY_MS, this.poseQ);
    if (world) cameraBasis(this.poseQ, angle, this.basis);
    else fixedBasis(this.basis);
    this.world = world;

    // Projection (the focal length includes the cover scale and the scope zoom).
    const cfg = this.viewport.config;
    const f = focalPx(cfg.videoW, cfg.videoH, this.viewport.pxPerVideoPx, this.fovDeg);
    this.focal = f;
    const f1 = f / Math.max(1, cfg.zoom);
    const view = this.view;
    view.world = world;
    view.headingAz = world ? azimuthOf(this.basis.fwd) : 0;
    view.headingEl = world ? elevationOf(this.basis.fwd) : 0;
    view.basis = this.basis; // a frame change keeps drones where they are on screen (roll and pitch included)
    view.halfX = (Math.atan(W / 2 / f1) * 180) / Math.PI;
    view.halfY = (Math.atan(H / 2 / f1) * 180) / Math.PI;
  }
}
