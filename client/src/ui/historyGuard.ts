// System back button / back gesture handling (SPEC §7.2, ADR-0021).
//
// The app is a single page: screens swap DOM without history entries. Without a guard, Android's back gesture
// (and back in an installed PWA, which has no browser UI) leaves the app at once — mid-match, without the Leave
// confirmation, and an installed PWA loses its per-window resume session. While a room screen or a sheet is
// shown, one "guard" entry sits on top of the history; a back press pops it (popstate), the app handles the
// back itself (close a sheet, ask before leaving, ...) and re-arms the guard if it is still needed. At most one
// guard entry exists, and it is removed again (history.back()) when it is no longer needed, so the history does
// not grow and back on the Home screen exits as usual.

/** The parts of `window.history` the guard uses (injectable for tests). */
export interface HistoryLike {
  readonly state: unknown;
  pushState(data: unknown, unused: string): void;
  replaceState(data: unknown, unused: string): void;
  back(): void;
}

const GUARD_STATE = Object.freeze({ neontag: 'guard' });

export function isGuardState(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as { neontag?: unknown }).neontag === 'guard';
}

export class HistoryGuard {
  /** history.back() calls of our own whose popstate has not arrived yet (they must not count as a user back). */
  private ownPops = 0;

  constructor(
    private readonly history: HistoryLike,
    /** Whether a guard entry is needed right now (room screen shown or a sheet open). */
    private readonly needed: () => boolean,
    /** A user back press while guarded. The guard is re-armed afterwards if still needed. */
    private readonly onBack: () => void,
  ) {
    // A reload keeps the history entries: a guard left over from before the reload becomes a plain entry
    // (going back() to it from a reloaded document could reload the page again).
    if (isGuardState(history.state)) history.replaceState(null, '');
  }

  /** Arms or removes the guard entry so that it matches needed(). Call after every change that affects it. */
  sync(): void {
    // A traversal of our own is under way: history.state is stale until its popstate, which syncs again.
    if (this.ownPops > 0) return;
    const armed = isGuardState(this.history.state);
    const needed = this.needed();
    if (needed && !armed) {
      this.history.pushState(GUARD_STATE, '');
    } else if (!needed && armed) {
      this.ownPops++;
      this.history.back();
    }
  }

  /** The window's popstate handler. */
  handlePopState(): void {
    if (this.ownPops > 0) {
      this.ownPops--;
      this.sync();
      return;
    }
    // The user went back from the guard entry: the app stays where it is and decides what back means.
    this.onBack();
    this.sync();
  }
}
