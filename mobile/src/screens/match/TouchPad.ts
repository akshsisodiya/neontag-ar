// The fingers on the HUD. The buttons cannot take touches themselves: on Android every finger's events go to the view that the first
// finger is on, so RELOAD would hear nothing while FIRE is held (React Native's JSTouchDispatcher). Therefore one view under all buttons
// takes everything and the place of each finger decides. It has to be `box-only`: a touch belongs to the innermost view under the finger, and
// when that one goes away (WHO? after a tap), React Native never reports the finger's end.

import type { NativeTouchEvent } from 'react-native';
import type { ButtonId, ControlId, HudLayout, Rect } from './layout';

type Touch = Pick<NativeTouchEvent, 'identifier' | 'pageX' | 'pageY'>;
interface TouchEvent { nativeEvent: { changedTouches: readonly Touch[]; touches: readonly Touch[] };
}

export interface PadTarget {
  fire(down: boolean): void;
  press(id: ButtonId): void;
  /** The button (not FIRE) that a finger touched last and still touches; null: none. Only for how it looks. */
  light(id: ButtonId | null): void;
  /** Buttons that are not shown do not take touches. */
  shown(id: ControlId): boolean;
  /** The cells of an open list, which lie over everything else. */
  list?(): ReadonlyArray<readonly [ButtonId, Rect]>;
}

/** Fingers land beside small buttons: this much around them still counts. */
const SLOP = 4;

export class TouchPad {
  layout: HudLayout | null = null;
  private readonly fingers = new Map<Touch['identifier'], ControlId | ButtonId>();

  constructor(private readonly target: PadTarget) {}

  readonly start = (e: TouchEvent): void => {
    const { changedTouches, touches } = e.nativeEvent;
    // A finger whose end was never reported.
    for (const id of [...this.fingers.keys()]) if (!touches.some((t) => t.identifier === id)) this.lift(id);
    for (const t of changedTouches) {
      // Numbers are used again. A finger that comes with a known one is new, and the end of the old one got lost.
      this.lift(t.identifier);
      const control = this.at(t.pageX, t.pageY);
      if (!control) continue;
      const held = this.fireHeld;
      this.fingers.set(t.identifier, control);
      if (control !== 'fire') {
        this.target.light(control);
        this.target.press(control);
      } else if (!held) this.target.fire(true);
    }
  };

  /** Also for touches that the system takes away. */
  readonly end = (e: TouchEvent): void => {
    for (const t of e.nativeEvent.changedTouches) this.lift(t.identifier);
  };

  /** The fingers that are down now count for nothing any more. */
  release(): void {
    const held = this.fireHeld;
    this.fingers.clear();
    this.target.light(null);
    if (held) this.target.fire(false);
  }

  private get fireHeld(): boolean {
    for (const c of this.fingers.values()) if (c === 'fire') return true;
    return false;
  }

  private lift(id: Touch['identifier']): void {
    const held = this.fireHeld;
    const control = this.fingers.get(id);
    this.fingers.delete(id);
    if (control && control !== 'fire') this.target.light(null);
    if (held && !this.fireHeld) this.target.fire(false);
  }

  private at(x: number, y: number): ControlId | ButtonId | null {
    if (!this.layout) return null;
    for (const [id, r] of this.target.list?.() ?? []) if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return id;
    for (const [id, r] of Object.entries(this.layout.controls) as Array<[ControlId, Rect]>) {
      if (this.target.shown(id) && x >= r.x - SLOP && x <= r.x + r.w + SLOP && y >= r.y - SLOP && y <= r.y + r.h + SLOP) return id;
    }
    return null;
  }
}
