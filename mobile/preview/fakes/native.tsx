// The app's native modules in the preview: the fakes of the Jest tests, a still photo as the camera, and the people in it as the detector's
// answer.

import { FakeSignIn } from '../../__tests__/helpers/fakeSignIn';
import { FakeMotion } from '../../__tests__/helpers/fakeMotion';
import { FakeVision, type FakePose } from '../../__tests__/helpers/fakeVision';
import duo from '../../../e2e/fixtures/duo_landscape.landmarks.json';
import { DESCRIPTOR_LENGTH, type CropRect, type Landmark } from '../../src/logic';
import { device, type Photo } from '../device';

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
export const NeonTagSignIn = new FakeSignIn();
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
      landmarks: landmarks.map((l) => ({ ...l, x: (l.x - x) / w, y: (l.y - y) / h })),
      kind: 1,
      descriptor: outfit(i),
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
