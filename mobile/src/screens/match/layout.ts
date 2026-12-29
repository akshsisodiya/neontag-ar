// Where the HUD's parts are, in dp from the top left corner of the screen. One place for the picture and for the fingers (TouchPad).

import { clamp } from '../../logic';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ControlId = 'fire' | 'scope' | 'reload' | 'switch' | 'menu' | 'motion' | 'dismiss';

/** What reacts to a press; FIRE is held. */
export type ButtonId = Exclude<ControlId, 'fire'>;

export interface HudLayout {
  controls: Record<ControlId, Rect>;
  weapon: Rect;
  /** Health, or the practice numbers. */
  status: Rect;
  clock: Rect;
  /** Countdown in a public place: what to do now. */
  hint: Rect;
  /** Milliseconds to the server. */
  ping: Rect;
  /** Who got whom. */
  feed: Rect;
  /** "Anna?" beside the button that says no (`dismiss`); FIRE says yes. */
  ask: Rect;
  /** Filled from the bottom. */
  notices: Rect;
}

export interface Insets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

const FIRE = 96;
const ACTION = 56;
const GAP = 8;
/** "Maximilian Weber?" in the largest text of the HUD needs 143 with its frame. */
const ASK_MIN = 146;
const ASK_MAX = 164;
const DISMISS = 44;

export function hudLayout(w: number, h: number, safe: Insets, leftHanded: boolean): HudLayout {
  const low = h <= 360;
  const edge = low ? 10 : 14;
  const left = Math.max(edge, safe.left);
  const right = Math.max(edge, safe.right);
  const top = Math.max(edge, safe.top);
  const bottom = h - Math.max(edge, safe.bottom);

  // FIRE's side is the right one; left-handed players get the lower half mirrored.
  const fireEdge = leftHanded ? left : right;
  const weaponEdge = leftHanded ? right : left;
  const fromFire = (offset: number, y: number, rw: number, rh: number): Rect => ({ x: leftHanded ? fireEdge + offset : w - fireEdge - offset - rw, y, w: rw, h: rh });
  const fromWeapon = (offset: number, y: number, rw: number, rh: number): Rect => ({ x: leftHanded ? w - weaponEdge - offset - rw : weaponEdge + offset, y, w: rw, h: rh });

  const weaponW = low ? 184 : 212;
  const weaponH = low ? 74 : 80;
  const weaponTop = bottom - weaponH;
  const statusW = clamp(w * 0.3, 172, 220);
  const feedW = Math.min(240, w / 2 - 84 - right);
  const noticesW = Math.min(300, w / 2 - 70 - weaponEdge);
  const noticesTop = top + 62 + 44 + 2 * GAP;
  // The question and its X: in the middle, but between the weapon and the scope. From the weapon's side, as the offsets of fromWeapon().
  const askTop = h / 2 + 63;
  const askEnd = w - fireEdge - FIRE - ACTION - 2 * GAP - weaponEdge;
  const askW = clamp(askEnd - DISMISS - 2 - (weaponW + 4), ASK_MIN, ASK_MAX);
  const askX = Math.max(weaponW + 4, w / 2 - (askW + 2 + DISMISS) / 2 - weaponEdge);
  // On most phones the question reaches into the notices' column.
  const noticesBottom = noticesW > askX - 4 ? Math.min(weaponTop - GAP, askTop - 4) : weaponTop - GAP;
  return {
    controls: {
      fire: fromFire(0, bottom - FIRE, FIRE, FIRE),
      scope: fromFire(FIRE + GAP, bottom - 2 * ACTION - GAP, ACTION, ACTION),
      reload: fromFire(FIRE + GAP, bottom - ACTION, ACTION, ACTION),
      switch: fromWeapon(weaponW + GAP, bottom - ACTION, ACTION, ACTION),
      menu: { x: w - right - ACTION, y: top, w: ACTION, h: 44 },
      motion: { x: left, y: top + 62 + GAP, w: Math.min(300, w / 2 - left - 60), h: 44 },
      dismiss: fromWeapon(askX + askW + 2, h / 2 + 55, DISMISS, 44),
    },
    weapon: fromWeapon(0, weaponTop, weaponW, weaponH),
    status: { x: left, y: top, w: statusW, h: 62 },
    clock: { x: w / 2 - 80, y: top, w: 160, h: 32 },
    hint: { x: w / 2 - 140, y: top + 72, w: 280, h: 24 },
    ping: { x: w - right - ACTION - GAP - 60, y: top, w: 60, h: 44 },
    feed: { x: w - right - feedW, y: top + 44 + GAP, w: feedW, h: 62 },
    ask: fromWeapon(askX, askTop, askW, 28),
    notices: fromWeapon(0, noticesTop, noticesW, Math.max(0, noticesBottom - noticesTop)),
  };
}

/** What NeonTagEdges.protect() gets: the thumbs' places (FIRE, weapon, menu), out to the edge of the screen. */
export function edgePlaces({ controls, weapon }: HudLayout, w: number): number[] {
  return [controls.fire, weapon, controls.menu].flatMap((r) => {
    const right = r.x + r.w / 2 > w / 2;
    const x = right ? r.x : 0;
    return [x, r.y - 4, right ? w - x : r.x + r.w, r.h + 8];
  });
}
