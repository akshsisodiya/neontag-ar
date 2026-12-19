import { describe, expect, it } from 'vitest';
import { HistoryGuard, isGuardState, type HistoryLike } from './historyGuard';

/** A session history with one document: back() pops asynchronously, like the browser (popstate is queued). */
class FakeHistory implements HistoryLike {
  entries: unknown[] = [null];
  index = 0;
  queued: (() => void)[] = [];
  onPop: () => void = () => undefined;
  get state(): unknown {
    return this.entries[this.index];
  }
  pushState(data: unknown): void {
    this.entries = this.entries.slice(0, this.index + 1);
    this.entries.push(data);
    this.index++;
  }
  replaceState(data: unknown): void {
    this.entries[this.index] = data;
  }
  back(): void {
    this.queued.push(() => {
      if (this.index === 0) return; // would leave the page
      this.index--;
      this.onPop();
    });
  }
  /** The user presses the system back button. */
  userBack(): 'left-app' | 'stayed' {
    if (this.index === 0) return 'left-app';
    this.index--;
    this.onPop();
    return 'stayed';
  }
  flush(): void {
    while (this.queued.length) this.queued.shift()?.();
  }
}

function setup(initiallyNeeded = false) {
  const history = new FakeHistory();
  const state = { needed: initiallyNeeded, backs: 0 };
  const guard = new HistoryGuard(history, () => state.needed, () => {
    state.backs++;
  });
  history.onPop = () => guard.handlePopState();
  return { history, state, guard };
}

describe('HistoryGuard', () => {
  it('keeps the app open on back while needed and hands the back press to the app', () => {
    const { history, state, guard } = setup();
    state.needed = true; // e.g. entered the lobby
    guard.sync();
    expect(isGuardState(history.state)).toBe(true);
    expect(history.userBack()).toBe('stayed');
    expect(state.backs).toBe(1);
    // Re-armed: a second back is handled by the app too.
    expect(isGuardState(history.state)).toBe(true);
    expect(history.userBack()).toBe('stayed');
    expect(state.backs).toBe(2);
    expect(history.entries.length).toBe(2);
  });

  it('pushes at most one guard entry', () => {
    const { history, state, guard } = setup(true);
    guard.sync();
    guard.sync();
    guard.sync();
    expect(history.entries.length).toBe(2);
    expect(state.backs).toBe(0);
  });

  it('removes the guard when no longer needed without reporting a user back', () => {
    const { history, state, guard } = setup(true);
    guard.sync();
    state.needed = false; // back on Home
    guard.sync();
    history.flush();
    expect(history.index).toBe(0);
    expect(state.backs).toBe(0);
    // On Home a back press leaves the app as usual.
    expect(history.userBack()).toBe('left-app');
  });

  it('re-arms after a quick leave-and-return while its own back() is still pending', () => {
    const { history, state, guard } = setup(true);
    guard.sync();
    state.needed = false;
    guard.sync(); // back() queued
    state.needed = true;
    guard.sync(); // ignored until the pop arrives
    history.flush();
    expect(isGuardState(history.state)).toBe(true);
    expect(state.backs).toBe(0);
  });

  it('turns a guard entry left over from before a reload into a plain entry', () => {
    const history = new FakeHistory();
    history.entries = [null, { neontag: 'guard' }];
    history.index = 1;
    const guard = new HistoryGuard(history, () => false, () => undefined);
    guard.sync();
    expect(history.state).toBeNull();
    expect(history.queued.length).toBe(0);
  });
});
