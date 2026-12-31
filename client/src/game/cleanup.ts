// Clean-up work collected in one place (no DOM: the match engine uses it in the native app too).

/** Collects cleanup functions; dispose() runs them all, last first. One that throws does not stop the others. */
export class Cleanup {
  private fns: Array<() => void> = [];
  private disposed = false;

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Registers a cleanup function (runs immediately if already disposed). */
  add(fn: () => void): void {
    if (this.disposed) {
      safeRun(fn);
      return;
    }
    this.fns.push(fn);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const fns = this.fns;
    this.fns = [];
    for (let i = fns.length - 1; i >= 0; i--) safeRun(fns[i]);
  }
}

export function safeRun(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    console.error('[game] cleanup failed', err);
  }
}
