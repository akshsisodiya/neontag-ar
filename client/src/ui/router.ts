// Mounts one Screen at a time into #app and publishes the route on window.__neontag (SPEC §3, §7.2).

import type { Route, Screen } from '../types';
import { sameRoute } from './routing';

interface NeontagHook {
  route?: string;
  [key: string]: unknown;
}

/**
 * Writes the route on the CURRENT window.__neontag object: the game screen replaces that object with a copy when
 * it installs its debug() hook, so a stale reference must never be kept.
 */
export function publishRoute(name: string): void {
  const w = window as unknown as { __neontag?: NeontagHook };
  if (!w.__neontag || typeof w.__neontag !== 'object') w.__neontag = {};
  w.__neontag.route = name;
}

export class Router {
  private current: Route | null = null;
  private screen: Screen | null = null;
  private seq = 0;
  private readonly listeners = new Set<(r: Route) => void>();

  constructor(
    private readonly root: HTMLElement,
    private readonly factory: (route: Route) => Screen,
    private readonly onMountError: (err: unknown, route: Route) => void,
  ) {}

  get route(): Route | null {
    return this.current;
  }

  onChange(cb: (r: Route) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  /** Passes a system back press to the current screen (ADR-0021). */
  back(): void {
    try {
      this.screen?.onBack?.();
    } catch (err) {
      console.error('[neontag] back handling failed', err);
    }
  }

  /** Shows `route` (no-op when it is already shown). */
  navigate(route: Route): void {
    if (sameRoute(this.current, route)) return;
    const token = ++this.seq;
    const prev = this.screen;
    this.screen = null;
    if (prev) {
      try {
        prev.unmount();
      } catch (err) {
        console.error('[neontag] unmount failed', err);
      }
    }
    // A screen's unmount may itself navigate (e.g. send leave): the newest navigation wins.
    if (token !== this.seq) return;
    this.root.replaceChildren();
    this.current = route;
    this.root.dataset.route = route.name;
    document.documentElement.dataset.route = route.name;
    publishRoute(route.name);
    window.scrollTo(0, 0);
    for (const cb of [...this.listeners]) cb(route);

    let screen: Screen;
    try {
      screen = this.factory(route);
    } catch (err) {
      this.onMountError(err, route);
      return;
    }
    this.screen = screen;
    try {
      const result = screen.mount(this.root);
      if (result instanceof Promise) {
        result.catch((err: unknown) => {
          if (token === this.seq) this.onMountError(err, route);
          else console.error('[neontag] screen failed after navigating away', err);
        });
      }
    } catch (err) {
      this.onMountError(err, route);
    }
  }
}
