import { describe, expect, it } from 'vitest';
import { APPLY_FALLBACK_MS, FOREGROUND_CHECK_MIN_MS, SKIP_WAITING_MESSAGE, UpdateManager, isUpdateSafe, type ContainerLike, type RegistrationLike, type WorkerLike } from './update';

class FakeWorker implements WorkerLike {
  messages: unknown[] = [];
  private cbs: (() => void)[] = [];
  constructor(public state: string) {}
  postMessage(msg: unknown): void {
    this.messages.push(msg);
  }
  addEventListener(_t: 'statechange', cb: () => void): void {
    this.cbs.push(cb);
  }
  setState(s: string): void {
    this.state = s;
    for (const cb of this.cbs) cb();
  }
}

class FakeReg implements RegistrationLike {
  active: unknown = {};
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  updates = 0;
  private cbs: (() => void)[] = [];
  update(): Promise<unknown> {
    this.updates++;
    return Promise.reject(new Error('offline'));
  }
  addEventListener(_t: 'updatefound', cb: () => void): void {
    this.cbs.push(cb);
  }
  /** The browser found a new sw.js and installs it. */
  found(): FakeWorker {
    const w = new FakeWorker('installing');
    this.installing = w;
    for (const cb of this.cbs) cb();
    return w;
  }
  installed(w: FakeWorker): void {
    this.installing = null;
    this.waiting = w;
    w.setState('installed');
  }
}

class FakeContainer implements ContainerLike {
  private cbs: (() => void)[] = [];
  constructor(public controller: unknown) {}
  addEventListener(_t: 'controllerchange', cb: () => void): void {
    this.cbs.push(cb);
  }
  change(): void {
    this.controller = {};
    for (const cb of this.cbs) cb();
  }
}

function setup(controlled = true) {
  const container = new FakeContainer(controlled ? {} : null);
  const reg = new FakeReg();
  if (!controlled) reg.active = null;
  let reloads = 0;
  let clock = 1_000_000;
  const timers: { cb: () => void; ms: number }[] = [];
  const mgr = new UpdateManager({
    container,
    reload: () => reloads++,
    now: () => clock,
    setTimeout: (cb, ms) => timers.push({ cb, ms }),
  });
  return {
    container,
    reg,
    mgr,
    timers,
    reloads: () => reloads,
    advance: (ms: number) => (clock += ms),
  };
}

describe('isUpdateSafe', () => {
  it('allows Home, Lobby and Results outside a countdown or match', () => {
    expect(isUpdateSafe({ name: 'home' }, null)).toBe(true);
    expect(isUpdateSafe({ name: 'lobby' }, 'lobby')).toBe(true);
    expect(isUpdateSafe({ name: 'results' }, 'ended')).toBe(true);
    expect(isUpdateSafe(null, null)).toBe(true);
  });
  it('refuses during countdown / playing, in the game, practice and outfit scan', () => {
    expect(isUpdateSafe({ name: 'lobby' }, 'countdown')).toBe(false);
    expect(isUpdateSafe({ name: 'game', mode: 'online' }, 'playing')).toBe(false);
    expect(isUpdateSafe({ name: 'game', mode: 'practice' }, null)).toBe(false);
    expect(isUpdateSafe({ name: 'calibrate', returnTo: 'home' }, null)).toBe(false);
  });
});

describe('UpdateManager', () => {
  it('checks on attach and throttles foreground checks', () => {
    const t = setup();
    t.mgr.attach(t.reg);
    expect(t.reg.updates).toBe(1);
    t.mgr.check();
    expect(t.reg.updates).toBe(1);
    t.advance(FOREGROUND_CHECK_MIN_MS);
    t.mgr.check();
    expect(t.reg.updates).toBe(2);
  });

  it('a new worker installed while an old one controls the page is an update', () => {
    const t = setup();
    t.mgr.attach(t.reg);
    let changes = 0;
    t.mgr.onChange(() => changes++);
    expect(t.mgr.available).toBe(false);
    const w = t.reg.found();
    expect(t.mgr.available).toBe(false);
    t.reg.installed(w);
    expect(t.mgr.available).toBe(true);
    expect(changes).toBe(1);
  });

  it('a worker already waiting when the app opens is an update', () => {
    const t = setup();
    t.reg.waiting = new FakeWorker('installed');
    t.mgr.attach(t.reg);
    expect(t.mgr.available).toBe(true);
  });

  it('the first install is not an update, and its claim does not reload', () => {
    const t = setup(false);
    t.mgr.attach(t.reg);
    const w = t.reg.found();
    t.reg.installed(w);
    expect(t.mgr.available).toBe(false);
    t.reg.active = w;
    t.container.change();
    expect(t.reloads()).toBe(0);
    // A later deploy is an update.
    const w2 = t.reg.found();
    t.reg.installed(w2);
    expect(t.mgr.available).toBe(true);
  });

  it('apply() messages the waiting worker and reloads exactly once on controllerchange', () => {
    const t = setup();
    t.mgr.attach(t.reg);
    const w = t.reg.found();
    t.reg.installed(w);
    t.mgr.apply();
    expect(w.messages).toEqual([SKIP_WAITING_MESSAGE]);
    expect(t.reloads()).toBe(0);
    t.container.change();
    t.container.change();
    expect(t.reloads()).toBe(1);
    // The fallback timer does not reload a second time.
    expect(t.timers[0].ms).toBe(APPLY_FALLBACK_MS);
    t.timers[0].cb();
    expect(t.reloads()).toBe(1);
  });

  it('apply() falls back to a reload when the worker never takes over', () => {
    const t = setup();
    t.mgr.attach(t.reg);
    t.reg.installed(t.reg.found());
    t.mgr.apply();
    t.timers[0].cb();
    expect(t.reloads()).toBe(1);
  });

  it('an uncontrolled page (hard reload) with an active worker reloads at once when Update takes over', () => {
    const container = new FakeContainer(null);
    const reg = new FakeReg();
    let reloads = 0;
    const timers: { cb: () => void; ms: number }[] = [];
    const mgr = new UpdateManager({ container, reload: () => reloads++, now: () => 0, setTimeout: (cb, ms) => timers.push({ cb, ms }) });
    mgr.attach(reg);
    reg.installed(reg.found());
    expect(mgr.available).toBe(true);
    mgr.apply();
    container.change();
    expect(reloads).toBe(1);
    timers[0].cb();
    expect(reloads).toBe(1);
  });

  it('another tab applied the update: reload now when safe, else after the match', () => {
    const t = setup();
    t.mgr.attach(t.reg);
    t.mgr.setSafe(false);
    t.container.change();
    expect(t.reloads()).toBe(0);
    t.mgr.setSafe(true);
    expect(t.reloads()).toBe(1);

    const u = setup();
    u.mgr.attach(u.reg);
    u.container.change();
    expect(u.reloads()).toBe(1);
  });
});
