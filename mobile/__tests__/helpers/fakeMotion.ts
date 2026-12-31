// A NeonTagMotion module in JS that keeps the native contract (src/specs/NativeNeonTagMotion.ts).

import type { Quat } from '../../src/logic';
import type { MotionPort } from '../../src/motion';

export class FakeMotion implements MotionPort {
  /** This phone has the sensors. */
  exists = true;
  running = false;
  angle = 90;
  /** What the sensors would say at every look; null: they are silent. */
  steady: Quat | null = null;
  /** Native clock. */
  nowMs: () => number = () => performance.now();
  readonly calls: string[] = [];
  private queue: number[][] = [];

  start(): boolean {
    if (this.running) return true;
    this.calls.push('start');
    if (this.exists) this.queue = [];
    this.running = this.exists;
    return this.exists;
  }
  stop(): boolean {
    this.calls.push('stop');
    this.running = false;
    this.queue = [];
    return true;
  }
  add(kind: 0 | 1, at: number, q: Quat): void {
    if (this.running) this.queue.push([kind, at, q.x, q.y, q.z, q.w]);
  }
  readSamples(target: ArrayBuffer): number {
    if (this.steady) this.add(0, this.nowMs(), this.steady);
    const samples = this.queue.splice(0, 128);
    const values = [1, samples.length, this.angle, ...samples.flat()];
    new Float64Array(target).set(values);
    return values.length * 8;
  }
}
