// What the match shows as text and buttons, between the engine (every frame) and React. React hears about it once per frame at most, and
// in quiet moments ten times a second: that is how often the engine calls update(). A component gets only the part it shows.

import { useSyncExternalStore } from 'react';
import { HudRows, type HudView, type MatchHud, type MotionHudView } from '../logic';

type Death = Parameters<MatchHud['setDeath']>[0];

export interface HudState {
  /** null until the first frame. */
  readonly view: HudView | null;
  readonly motion: MotionHudView;
  readonly feed: HudRows['feed'];
  readonly notices: HudRows['notices'];
  readonly countdown: string | null;
  /** The others recognise this phone by a movement: ask for one. */
  readonly tilt: boolean;
  readonly centerMessage: string | null;
  readonly death: Death;
  /** A finger is on FIRE and it counts. */
  readonly fireHeld: boolean;
  /** The other button under a finger. */
  readonly pressed: string | null;
  readonly zoom: number;
  /** For testers: one line per person in view, and how often MISSED was pressed. null: switched off. Twice a second at most. */
  readonly report: { readonly lines: string; readonly missed: number } | null;
}

export class HudStore implements MatchHud {
  state: HudState = {
    view: null,
    motion: { chip: null, chipMuted: false, recenter: false },
    feed: [],
    notices: [],
    countdown: null,
    tilt: false,
    centerMessage: null,
    death: null,
    fireHeld: false,
    pressed: null,
    zoom: 1,
    report: null,
  };
  private changes: Partial<HudState> = {};
  private dirty = false;
  private readonly rows = new HudRows();
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };

  /** After a frame or a touch: shows what has changed. */
  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.state = { ...this.state, ...this.changes };
    this.changes = {};
    for (const cb of [...this.listeners]) cb();
  }

  set<K extends keyof HudState>(key: K, value: HudState[K]): void {
    const now = key in this.changes ? this.changes[key] : this.state[key];
    if (now === value) return;
    this.changes[key] = value;
    this.dirty = true;
  }

  update(v: HudView): void {
    this.set('view', v);
  }

  setMotion(v: MotionHudView): void {
    const now = this.changes.motion ?? this.state.motion;
    if (now.chip !== v.chip || now.chipMuted !== v.chipMuted || now.recenter !== v.recenter) this.set('motion', v);
  }

  tick(now: number): void {
    this.rows.tick(now);
    this.showRows();
  }

  addKill(...args: Parameters<MatchHud['addKill']>): void {
    this.rows.addKill(...args);
    this.showRows();
  }

  addHitNotice(...args: Parameters<MatchHud['addHitNotice']>): void {
    this.rows.addHit(...args);
    this.showRows();
  }

  addRewardNotice(...args: Parameters<MatchHud['addRewardNotice']>): void {
    this.rows.addReward(...args);
    this.showRows();
  }

  clearTransient(): void {
    this.rows.clear();
    this.showRows();
  }

  setCountdown(text: string | null, tilt = false): void {
    this.set('countdown', text);
    this.set('tilt', tilt && text !== null && text !== 'GO');
  }

  setCenterMessage(text: string | null): void {
    this.set('centerMessage', text);
  }

  setDeath(info: Death): void {
    this.set('death', info);
  }

  private showRows(): void {
    this.set('feed', this.rows.feed);
    this.set('notices', this.rows.notices);
  }
}

/** `select` picks a text, a number or a part of the state that keeps its identity; a new object from it would render for ever. */
export function useHud<T>(hud: HudStore, select: (s: HudState) => T): T {
  return useSyncExternalStore(hud.subscribe, () => select(hud.state));
}
