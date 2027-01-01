// Keeps the screen of a phone on while a match or an outfit scan is shown. The browser takes the lock away whenever the page is hidden.

export class ScreenLock {
  private wanted = false;
  private asking = false;
  private held: WakeLockSentinel | null = null;

  /** Also after the page was hidden. Without support, or when it is not allowed (battery saver), the screen may go dark. */
  request(): void {
    this.wanted = true;
    if (this.held || this.asking || document.hidden || !('wakeLock' in navigator) || !navigator.wakeLock) return;
    this.asking = true;
    navigator.wakeLock
      .request('screen')
      .then((lock) => {
        if (!this.wanted) {
          lock.release().catch(() => undefined);
          return;
        }
        this.held = lock;
        lock.addEventListener('release', () => {
          if (this.held === lock) this.held = null;
        });
      })
      .catch(() => undefined)
      .finally(() => {
        this.asking = false;
      });
  }

  release(): void {
    this.wanted = false;
    const lock = this.held;
    this.held = null;
    lock?.release().catch(() => undefined);
  }
}
