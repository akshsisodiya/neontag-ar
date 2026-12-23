/** Calls per synchronisation; the one with the shortest round trip wins. */
const SAMPLES = 5;
/** The two clocks may drift apart when the phone sleeps: measure again after this long. */
const RESYNC_MS = 30_000;

/** Converts native capture times to performance.now() time, the clock of every reused module. */
export class ClockSync {
  private offset = 0;
  private syncedAt = -Infinity;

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
    this.syncedAt = this.now();
  }

  /** Never in the future: consumers compute ages from it. */
  toJs(nativeMs: number): number {
    const now = this.now();
    if (now - this.syncedAt > RESYNC_MS) this.sync();
    return Math.min(now, nativeMs + this.offset);
  }
}
