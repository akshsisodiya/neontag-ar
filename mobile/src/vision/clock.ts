/** Calls per synchronisation; the one with the shortest round trip wins. */
const SAMPLES = 5;
/** The two clocks may drift apart when the phone sleeps: measure again after this long. */
const RESYNC_MS = 30_000;
/** One of the clocks can stop while the phone sleeps: look this often whether they still fit, and measure again when they moved this far. */
const CHECK_MS = 1000;
const MOVED_MS = 20;

/** Converts native capture times to performance.now() time, the clock of every reused module. */
export class ClockSync {
  private offset = 0;
  private syncedAt = -Infinity;
  private checkedAt = -Infinity;

  constructor(
    private readonly nativeNow: () => number,
    private readonly now: () => number,
  ) {}

  sync(): void {
    let best = Infinity;
    for (let i = 0; i < SAMPLES; i++) {
      const before = this.now();
      const native = this.nativeNow();
      const after = this.now();
      if (after - before < best) {
        best = after - before;
        this.offset = (before + after) / 2 - native;
      }
    }
    this.syncedAt = this.checkedAt = this.now();
  }

  private moved(): boolean {
    this.checkedAt = this.now();
    return Math.abs(this.checkedAt - this.nativeNow() - this.offset) > MOVED_MS;
  }

  /** Never in the future: consumers compute ages from it. */
  toJs(nativeMs: number): number {
    const now = this.now();
    if (now - this.syncedAt > RESYNC_MS || (now - this.checkedAt > CHECK_MS && this.moved())) this.sync();
    return Math.min(now, nativeMs + this.offset);
  }
}
