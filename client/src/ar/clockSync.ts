// Server time for performance.now() readings, from ping / pong (issue #94). The game's Connection takes the median of its last
// offsets; here the exchange with the shortest way there and back wins, because it has the smallest possible error.

const KEEP = 45;

export class ClockSync {
  private samples: { rtt: number; offset: number }[] = [];

  /** `sent` and `received` in performance.now() time. */
  add(sent: number, serverTime: number, received: number): void {
    const rtt = received - sent;
    if (!Number.isFinite(rtt) || rtt < 0 || rtt > 10_000 || !Number.isFinite(serverTime)) return;
    this.samples.push({ rtt, offset: serverTime - (sent + rtt / 2) });
    if (this.samples.length > KEEP) this.samples.shift();
  }

  /** After the phone slept its clocks may have stopped. */
  reset(): void {
    this.samples = [];
  }

  get ready(): boolean {
    return this.samples.length >= 3;
  }

  private get best(): { rtt: number; offset: number } | null {
    let b: { rtt: number; offset: number } | null = null;
    for (const s of this.samples) if (!b || s.rtt < b.rtt) b = s;
    return b;
  }

  /** Server time (ms since 1970) of a performance.now() value; NaN before the first answer. */
  toServer(at: number): number {
    const b = this.best;
    return b ? at + b.offset : NaN;
  }

  /** The offset cannot be wrong by more than this (ms): half of the shortest way there and back, rounded up. */
  get errorMs(): number {
    const b = this.best;
    return b ? Math.min(60_000, Math.ceil(b.rtt / 2) + 1) : 60_000;
  }
}
