// "Update available" flow (SPEC §7.5, ADR-0028).
//
// - Looks for a new service worker when the app opens, when it returns to the foreground and every 30 minutes while
//   visible (registration.update(); browsers otherwise check only on navigations, and a home-screen app is mostly
//   resumed, not navigated).
// - A new worker that finished installing while an older one controls the page is an update: `available` turns true.
//   The first install (no controller yet) is not an update.
// - apply(): tells the waiting worker to skipWaiting (postMessage SKIP_WAITING); the page reloads once on
//   `controllerchange`. Nothing happens without the player's tap, so the running version keeps working until then.
// - Another tab applied the update: this tab reloads at the next safe moment (never during a countdown or a match).
//
// No DOM here (main.ts owns the banner): the class takes the service-worker container as a dependency so the logic
// runs in node unit tests.

import type { Phase } from '../../../shared/protocol';
import type { Route } from '../types';

/** Message the page sends a waiting worker to activate it (client/public/sw.js). */
export const SKIP_WAITING_MESSAGE = { type: 'SKIP_WAITING' } as const;

/** Minimum time between two update checks triggered by the app returning to the foreground. */
export const FOREGROUND_CHECK_MIN_MS = 60_000;
/** Periodic check while the app stays open and visible. */
export const PERIODIC_CHECK_MS = 30 * 60_000;
/** Reload anyway when the new worker has not taken control this long after apply(). */
export const APPLY_FALLBACK_MS = 6_000;

/**
 * May the app reload now? Only on Home, Lobby and Results, and never while a countdown or a match runs (a lobby
 * screen can still be shown for a moment after the countdown started).
 */
export function isUpdateSafe(route: Route | null, phase: Phase | null): boolean {
  if (phase === 'countdown' || phase === 'playing') return false;
  return route === null || route.name === 'home' || route.name === 'lobby' || route.name === 'results';
}

/** The parts of ServiceWorker / ServiceWorkerRegistration / ServiceWorkerContainer used here. */
export interface WorkerLike {
  readonly state: string;
  postMessage(msg: unknown): void;
  addEventListener(type: 'statechange', cb: () => void): void;
}

export interface RegistrationLike {
  /** The worker that controls (or will control) the scope today; null before the first install finished. */
  readonly active: unknown;
  readonly waiting: WorkerLike | null;
  readonly installing: WorkerLike | null;
  update(): Promise<unknown>;
  addEventListener(type: 'updatefound', cb: () => void): void;
}

export interface ContainerLike {
  readonly controller: unknown;
  addEventListener(type: 'controllerchange', cb: () => void): void;
}

export interface UpdateDeps {
  container: ContainerLike;
  reload(): void;
  now(): number;
  setTimeout(cb: () => void, ms: number): unknown;
}

export class UpdateManager {
  private reg: RegistrationLike | null = null;
  private hadController: boolean;
  private applying = false;
  private reloading = false;
  /** Another tab activated a new version: reload when safe. */
  private pendingReload = false;
  private safe = true;
  private lastCheck = Number.NEGATIVE_INFINITY;
  private availableFlag = false;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly deps: UpdateDeps) {
    this.hadController = deps.container.controller != null;
    deps.container.addEventListener('controllerchange', () => this.onControllerChange());
  }

  /** A new version is installed and waits for the player's OK. */
  get available(): boolean {
    return this.availableFlag && !this.reloading;
  }

  /** Called with the registration once `navigator.serviceWorker.register()` resolved. Checks for an update. */
  attach(reg: RegistrationLike): void {
    this.reg = reg;
    if (reg.waiting) this.consider(reg.waiting);
    if (reg.installing) this.track(reg.installing);
    reg.addEventListener('updatefound', () => {
      if (reg.installing) this.track(reg.installing);
    });
    this.check(true);
  }

  /** Asks the browser to look for a new sw.js (throttled unless forced). Failures (offline) are ignored. */
  check(force = false): void {
    const reg = this.reg;
    if (!reg || this.reloading) return;
    const now = this.deps.now();
    if (!force && now - this.lastCheck < FOREGROUND_CHECK_MIN_MS) return;
    this.lastCheck = now;
    reg.update().catch(() => undefined);
  }

  /** Whether reloading would interrupt nothing (main.ts, from the route and the room phase). */
  setSafe(safe: boolean): void {
    if (this.safe === safe) return;
    this.safe = safe;
    if (safe && this.pendingReload) this.reload();
    else this.emit();
  }

  get isSafe(): boolean {
    return this.safe;
  }

  /** Activates the waiting version; the page reloads when it takes control. */
  apply(): void {
    const waiting = this.reg?.waiting;
    if (this.reloading) return;
    this.applying = true;
    if (!waiting) {
      // Already activated (by another tab) or gone: a reload picks up whatever controls the scope now.
      this.reload();
      return;
    }
    waiting.postMessage(SKIP_WAITING_MESSAGE);
    // Should controllerchange never come (worker became redundant), reload anyway.
    this.deps.setTimeout(() => {
      if (!this.reloading) this.reload();
    }, APPLY_FALLBACK_MS);
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private track(worker: WorkerLike): void {
    const onState = (): void => {
      if (worker.state === 'installed') this.consider(worker);
    };
    worker.addEventListener('statechange', onState);
    onState();
  }

  /** An installed worker waits: it is an update only when an older version controls this page. */
  private consider(worker: WorkerLike): void {
    if (worker.state !== 'installed' || !(this.hadController || this.reg?.active != null)) return;
    if (this.availableFlag) return;
    this.availableFlag = true;
    this.emit();
  }

  private onControllerChange(): void {
    // The player tapped Update: whatever the page's history (it may have loaded uncontrolled after a hard reload
    // while a worker was active), this is the new version taking over.
    if (this.applying) {
      this.hadController = true;
      this.reload();
      return;
    }
    if (!this.hadController) {
      // First install: the new worker claimed this page. Not an update.
      this.hadController = true;
      return;
    }
    if (this.reloading) return;
    if (this.safe) this.reload();
    else {
      this.pendingReload = true;
      this.emit();
    }
  }

  private reload(): void {
    if (this.reloading) return;
    this.reloading = true;
    this.emit();
    this.deps.reload();
  }

  private emit(): void {
    for (const cb of [...this.listeners]) cb();
  }
}
