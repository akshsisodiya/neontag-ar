// Practice drones on the screen (ADR-0031): places the drones of a DroneField through the camera pose (ArView) and turns them into
// synthetic bodies in the scene, or into edge pointers while they are outside the view. Health, hits and respawns belong to
// PracticeAuthority. Everything is allocated once; step() only writes into it.

import { dirFromAzEl, project, toCamera } from '../ar/devicePose';
import type { BodyShapes, DroneVisual, RenderTarget, ScreenPointer, TargetLabel } from '../types';
import type { ArView, Scene } from './arView';
import { buildDroneBody, createDroneBody } from './droneBody';
import { createPose, isDroneHittable, DRONE_COLOR, DRONE_MAX_HEALTH, DRONE_RADIUS_M, DroneField } from './drones';
import { createPointer, edgePointer } from './pointers';
import type { PracticeAuthority } from './PracticeAuthority';
import { dummyLabel } from './targeting';

/** One practice drone's render data (allocated once). */
export interface DroneSlot {
  body: BodyShapes;
  target: RenderTarget;
  label: TargetLabel;
  visual: DroneVisual;
  pointer: ScreenPointer;
  onScreen: boolean;
  x: number;
  y: number;
  size: number;
}

/** Drone track ids: positive and far above tracker ids; one id per drone life (effects never carry over). */
const DRONE_TRACK_BASE = 2 ** 30;

/** Size used to order drones for drawing: the drone body's scale (hull width, CSS px). */
function sizeOf(t: RenderTarget): number {
  return t.body.scale;
}

export class DroneStage {
  readonly field: DroneField;
  readonly slots: DroneSlot[] = [];
  /** When a drone was last in view (always "now" while they move on screen). */
  lastSeenAt: number;
  private readonly alive: boolean[] = [];
  private readonly pose = createPose();
  private width = 1;
  private height = 1;

  /** Registers the drones as virtual dummies and allocates their render data. */
  constructor(
    private readonly ar: ArView,
    private readonly scene: Scene,
    private readonly practice: PracticeAuthority,
    now: number,
    opts: { count: number; seed?: number },
  ) {
    this.lastSeenAt = now;
    this.field = new DroneField({
      count: opts.count,
      seed: opts.seed,
      rejectSpawn: (az, el) => this.spawnCoversPerson(az, el),
    });
    for (const d of this.field.drones) {
      const dmy = practice.addVirtual(d.playerId, d.name, DRONE_COLOR, DRONE_MAX_HEALTH);
      const body = createDroneBody();
      const label = dummyLabel(dmy, 0);
      const visual: DroneVisual = { bank: 0, warp: 0, damage: 0 };
      const pointer = createPointer();
      pointer.color = DRONE_COLOR;
      this.slots.push({
        body,
        label,
        visual,
        pointer,
        target: { trackId: DRONE_TRACK_BASE + d.slot * 4096, body, alpha: 1, label, aimed: false, drone: visual },
        onScreen: false,
        x: 0,
        y: 0,
        size: 0,
      });
      this.alive.push(true);
    }
  }

  /** The track id of a drone that is on screen, or null. */
  trackOf(playerId: string): number | null {
    for (const ds of this.slots) if (ds.onScreen && ds.label.playerId === playerId) return ds.target.trackId;
    return null;
  }

  /**
   * Places the drones for this frame: camera pose (motion sensors, or the fixed basis) → projection → synthetic
   * bodies appended to targets / bodies, or edge pointers for drones outside the view.
   */
  step(now: number, W: number, H: number, serverNow: number): void {
    this.width = W;
    this.height = H;
    const { ar, field, practice, scene } = this;
    const f = ar.focal;

    // Simulation follows the authority (alive / dead / revived).
    for (let i = 0; i < field.drones.length; i++) {
      const dmy = practice.dummy(field.drones[i].playerId);
      this.alive[i] = !!dmy && dmy.alive;
    }
    field.setKills(practice.stats.kills);
    field.update(now, ar.view, this.alive);

    const hidden = now < ar.hiddenUntil;
    const firstDrone = scene.targets.length;
    const cx = W / 2;
    const cy = H / 2;
    let anyOnScreen = false;
    for (let i = 0; i < field.drones.length; i++) {
      const d = field.drones[i];
      const slot = this.slots[i];
      slot.onScreen = false;
      slot.pointer.active = false;
      if (d.state === 'destroyed' || hidden) continue;
      const pose = field.poseAt(i, now, this.pose);
      dirFromAzEl(pose.az, pose.el, ar.dir);
      const inFront = project(ar.basis, ar.dir, f, cx, cy, ar.proj);
      let size = 0;
      if (inFront) {
        size = Math.min(480, Math.max(16, (2 * f * DRONE_RADIUS_M) / (pose.dist * ar.proj.depth)));
        const m = size * 0.5;
        slot.onScreen = ar.proj.x >= -m && ar.proj.x <= W + m && ar.proj.y >= -m && ar.proj.y <= H + m;
      }
      if (!slot.onScreen) {
        toCamera(ar.basis, ar.dir, ar.cam);
        edgePointer(ar.cam.x, -ar.cam.y, W, H, 28, slot.pointer);
        slot.pointer.alpha = d.state === 'warping' ? 0.5 : 0.95;
        continue;
      }
      anyOnScreen = true;
      slot.x = ar.proj.x;
      slot.y = ar.proj.y;
      slot.size = size;
      buildDroneBody(ar.proj.x, ar.proj.y, size, pose.bank, slot.body);
      const dmy = practice.dummy(d.playerId);
      if (dmy) dummyLabel(dmy, serverNow, slot.label);
      const v = slot.visual;
      v.bank = pose.bank;
      v.warp = pose.warp;
      v.damage = dmy ? 1 - dmy.health / Math.max(1, dmy.maxHealth) : 0;
      const t = slot.target;
      t.trackId = DRONE_TRACK_BASE + d.slot * 4096 + (d.life % 4096);
      t.body = slot.body;
      t.alpha = 1;
      t.label = slot.label;
      t.aimed = false;
      // Drawn from the start of the warp-in, hittable only once it is mostly there (the sprite grows from ~1 %).
      const first = scene.targets.length;
      scene.targets.push(t);
      scene.bodies.push(isDroneHittable(pose) ? slot.body : null);
      scene.layers.push(1);
      // Keep the drones in ascending size order: the renderer draws them in target order, so the nearest (largest)
      // is drawn on top, as pickAimedTarget's tie-break assumes. Insertion step, no allocation (≤ 8 drones).
      for (let j = first; j > firstDrone && sizeOf(scene.targets[j - 1]) > size; j--) {
        scene.targets[j] = scene.targets[j - 1];
        scene.bodies[j] = scene.bodies[j - 1];
        scene.targets[j - 1] = t;
        scene.bodies[j - 1] = isDroneHittable(pose) ? slot.body : null;
      }
    }
    if (anyOnScreen || !ar.world) this.lastSeenAt = now;
  }

  /** Spawn filter: a drone at (az, el) would cover a real person in view (people stay shootable). */
  private spawnCoversPerson(az: number, el: number): boolean {
    const { ar, scene } = this;
    if (scene.targets.length === 0) return false;
    dirFromAzEl(az, el, ar.dir);
    if (!project(ar.basis, ar.dir, ar.focal, this.width / 2, this.height / 2, ar.proj)) return false;
    const x = ar.proj.x;
    const y = ar.proj.y;
    for (const t of scene.targets) {
      if (t.drone) continue;
      const b = t.body.bounds;
      if (x >= b.x - 20 && x <= b.x + b.w + 20 && y >= b.y - 20 && y <= b.y + b.h + 20) return true;
    }
    return false;
  }

  /** Turns the drone group so it is centred in front of the camera again (world mode). */
  recenter(now: number): void {
    this.field.recenter(this.ar.view.headingAz, this.ar.view.headingEl);
    this.lastSeenAt = now;
  }
}
