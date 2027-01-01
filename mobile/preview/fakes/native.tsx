// The app's native modules in the preview: the fakes of the Jest tests, a still photo as the camera, and the people in it as the detector's
// answer.

import { FakeMotion } from '../../__tests__/helpers/fakeMotion';
import { FakeVision, type FakePose } from '../../__tests__/helpers/fakeVision';
import duo from '../../../e2e/fixtures/duo_landscape.landmarks.json';
import { wear, type RGB, type Worn } from '../../../client/src/ar/test-helpers';
import { DESCRIPTOR_LENGTH, LM, type CropRect, type Landmark } from '../../src/logic';
import { device, type Photo, type Turned } from '../device';

const store = new Map<string, string>();
export const NeonTagStorage = {
  getItem: (k: string): string | null => store.get(k) ?? null,
  setItem: (k: string, v: string): boolean => {
    store.set(k, v);
    return true;
  },
  removeItem: (k: string): boolean => store.delete(k),
};
export const NeonTagHaptics = { vibrate: (): void => undefined };
export const NeonTagSound = { prepare: (): void => undefined, play: (): void => undefined, stopAll: (): void => undefined };
export const NeonTagEdges = { protect: (): void => undefined };
export const NeonTagMotion = new FakeMotion();
// Held upright on its side, the camera straight ahead: practice then keeps the drones in their place in the room.
NeonTagMotion.steady = null;

const DUO_LEFT = 230;
const SOLO_LEFT = 436;
const people = duo.poses as Landmark[][];
const PEOPLE: Record<Photo, Landmark[][]> = {
  duo_landscape: people,
  // The same photo of the same person, only standing elsewhere (scripts/make-test-video.py).
  solo_landscape: [people[0].map((l) => ({ ...l, x: l.x + (SOLO_LEFT - DUO_LEFT) / duo.width }))],
  solo_red_landscape: [people[0].map((l) => ({ ...l, x: l.x + (SOLO_LEFT - DUO_LEFT) / duo.width }))],
  empty_room: [],
};
/** Made-up outfit colours: each person of the photo has other ones. */
export const outfit = (person: number): number[] => {
  const v = Array.from({ length: DESCRIPTOR_LENGTH }, (_, i) => (i % 7 === (person * 3) % 7 ? 0.8 : 0.03));
  const length = Math.hypot(...v);
  return v.map((x) => x / length);
};

const CLOTHES: Array<{ top: RGB; middle?: RGB; legs: RGB }> = [
  { top: [142, 47, 53], legs: [40, 44, 60] },
  { top: [70, 104, 120], middle: [226, 224, 214], legs: [44, 52, 84] },
  { top: [63, 130, 90], legs: [120, 104, 80] },
  { top: [200, 205, 210], middle: [40, 60, 130], legs: [30, 30, 34] },
  { top: [200, 150, 40], legs: [60, 80, 120] },
  { top: [84, 60, 150], legs: [170, 160, 140] },
  { top: [225, 130, 150], legs: [90, 90, 96] },
  { top: [30, 32, 36], middle: [190, 40, 40], legs: [150, 130, 100] },
];
const worn: Worn[] = [];
/** The newer description of the same person. */
export const clothes = (person: number): Worn => (worn[person] ??= wear(CLOTHES[person % CLOTHES.length]));

const ACROSS: Record<Turned, number> = { front: 1, side: 0.15, back: -1, other_side: 0.15 };
/** As the detector sees somebody who has turned on the spot. */
function turn(pose: readonly Landmark[]): Landmark[] {
  const across = ACROSS[device.turned];
  const middle = (pose[LM.LEFT_SHOULDER].x + pose[LM.RIGHT_SHOULDER].x) / 2;
  const ahead = device.turned === 'side' ? -0.02 : device.turned === 'other_side' ? 0.02 : 0;
  return pose.map((l, i) => ({ ...l, x: middle + (l.x - middle) * across + (i === LM.NOSE ? ahead : 0) }));
}

class PreviewVision extends FakeVision {
  private region: CropRect = { x: 0, y: 0, w: 1, h: 1 };
  override nowMs(): number {
    return performance.now();
  }
  override startCamera(facing: string): ReturnType<FakeVision['startCamera']> {
    // The front camera shows a mirror picture.
    document.documentElement.style.setProperty('--mirror', facing === 'user' ? '-1' : '1');
    return super.startCamera(facing);
  }
  override setCrop(x: number, y: number, w: number, h: number): void {
    this.region = { x, y, w, h };
  }
  /** One analysed camera frame. */
  look(): void {
    if (!this.detecting) return;
    const { x, y, w, h } = this.region;
    const poses: FakePose[] = PEOPLE[device.photo].map((landmarks, i) => ({
      landmarks: turn(landmarks).map((l) => ({ ...l, x: (l.x - x) / w, y: (l.y - y) / h })),
      kind: 1,
      descriptor: outfit(i),
      outfit: clothes(i).outfit,
      light: 0.5,
    }));
    this.publish({ captureMs: performance.now(), crop: this.region, poses });
  }
}
export const NeonTagVision = new PreviewVision();
setInterval(() => NeonTagVision.look(), 50);

export function NeonTagCameraPreview({ zoom = 1 }: { zoom?: number }) {
  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', background: '#000' }}>
      <img src={`/photo/${device.photo}.png`} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', transform: `scale(${zoom}) scaleX(var(--mirror, 1))` }} />
    </div>
  );
}
