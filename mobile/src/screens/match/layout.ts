// Where the HUD's parts are, in dp from the top left corner of the screen. One place for the picture and for the fingers (TouchPad).

import { clamp } from '../../logic';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ControlId = 'fire' | 'scope' | 'reload' | 'switch' | 'menu' | 'exit' | 'motion' | 'dismiss';

/** What reacts to a press; FIRE is held. */
export type ButtonId = Exclude<ControlId, 'fire'>;

export interface HudLayout {
  controls: Record<ControlId, Rect>;
  weapon: Rect;
  /** Health and score. */
  status: Rect;
  /** Practice instead of `status`: the most room there is, the panel is as wide as its text. */
  practice: Rect;
  clock: Rect;
  /** Milliseconds to the server. */
  ping: Rect;
  /** Who got whom. */
  feed: Rect;
  /** Room for "Anna?"; the box is as wide as the name and goes on under the button that says no (`dismiss`). FIRE says yes. */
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

export const FIRE = 96;
const ACTION = 56;
const GAP = 8;
/** "Maximilian Weber?" in the largest text of the HUD needs 143 with its frame. */
const ASK_MIN = 146;
const ASK_MAX = 164;
const DISMISS = 44;
const STATUS_H = 72;
const TOP_BUTTON = 44;
/** The kill feed's rows, and the space between them. */
export const FEED = { rows: 3, h: 24, gap: 4 } as const;

/** Between the clock, the team scores and "RECONNECTING…". */
export const CLOCK_GAP = 6;

/** The phones with the least height: everything is a step smaller. */
export const isLow = (h: number): boolean => h <= 360;

export function hudLayout(w: number, h: number, safe: Insets, leftHanded: boolean): HudLayout {
  const low = isLow(h);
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
  const statusW = clamp(w * 0.26, 148, 188);
  const feedW = Math.min(240, w / 2 - 84 - right);
  const noticesW = Math.min(300, w / 2 - 70 - weaponEdge);
  // The question and its X: in the middle, but between the weapon and the scope. From the weapon's side, as the offsets of fromWeapon().
  // On the lowest phones the gun and SWITCH begin right below the crosshair: there it stands above it, where the whole middle is free.
  const askTop = low ? h / 2 - 34 - DISMISS : h / 2 + 55;
  const askEnd = w - fireEdge - FIRE - ACTION - 2 * GAP - weaponEdge;
  const askW = low ? ASK_MIN : clamp(askEnd - DISMISS - (weaponW + 4), ASK_MIN, ASK_MAX);
  // The X just beside the middle: with a name of usual length the box is centred, and it ends before the gun.
  const askX = Math.max(weaponW + 4, w / 2 - askW - weaponEdge);
  const place = (offset: number, rw: number): Rect => (low ? { x: w / 2 - askW + offset, y: askTop, w: rw, h: DISMISS } : fromWeapon(askX + offset, askTop, rw, DISMISS));
  // On most phones the question reaches into the notices' column.
  const noticesTop = Math.max(low ? askTop + DISMISS + 4 : 0, top + STATUS_H + 44 + 2 * GAP);
  const noticesBottom = !low && noticesW > askX - 4 ? Math.min(weaponTop - GAP, askTop - 4) : weaponTop - GAP;
  return {
    controls: {
      fire: fromFire(0, bottom - FIRE, FIRE, FIRE),
      scope: fromFire(FIRE + GAP, bottom - 2 * ACTION - GAP, ACTION, ACTION),
      reload: fromFire(FIRE + GAP, bottom - ACTION, ACTION, ACTION),
      switch: fromWeapon(weaponW + GAP, bottom - ACTION, ACTION, ACTION),
      menu: { x: w - right - TOP_BUTTON, y: top, w: TOP_BUTTON, h: TOP_BUTTON },
      exit: { x: w - right - TOP_BUTTON - GAP - 60, y: top, w: 60, h: TOP_BUTTON },
      motion: { x: left, y: top + STATUS_H + GAP, w: Math.min(300, w / 2 - left - 60), h: 44 },
      dismiss: place(askW, DISMISS),
    },
    weapon: fromWeapon(0, weaponTop, weaponW, weaponH),
    status: { x: left, y: top, w: statusW, h: STATUS_H },
    // Practice has no clock in the middle.
    practice: { x: left, y: top, w: 250, h: 58 },
    clock: { x: w / 2 - 80, y: top, w: 160, h: 32 },
    ping: { x: w - right - TOP_BUTTON - GAP - 86, y: top, w: 86, h: TOP_BUTTON },
    feed: { x: w - right - feedW, y: top + TOP_BUTTON + GAP, w: feedW, h: FEED.rows * FEED.h + (FEED.rows - 1) * FEED.gap },
    ask: place(0, askW),
    notices: fromWeapon(0, noticesTop, noticesW, Math.max(0, noticesBottom - noticesTop)),
  };
}

/** What covers the picture at the top: names over people's heads stay clear of it. The boxes as they are drawn, not their columns. */
export function topPanels({ clock, status, practice, ping, controls: { menu, exit } }: HudLayout, match: boolean, timer: boolean, teams: boolean, lost: boolean): Rect[] {
  // Up to the menu button: the ping stands beside it, in practice EXIT.
  const from = match ? ping : exit;
  const side = [match ? status : practice, { ...from, w: menu.x + menu.w - from.x }];
  const pill = (width: number, top: number, height: number): Rect => ({ x: clock.x + (clock.w - width) / 2, y: clock.y + top, w: width, h: height });
  if (timer) side.push(pill(92, 0, clock.h));
  const below = timer ? clock.h + CLOCK_GAP : 0;
  if (teams) side.push(pill(164, below, 28));
  if (lost) side.push(pill(156, below + (teams ? 28 + CLOCK_GAP : 0), 28));
  return side;
}

/** What NeonTagEdges.protect() gets: the thumbs' places (FIRE, weapon, menu), out to the edge of the screen. */
export function edgePlaces({ controls, weapon }: HudLayout, w: number): number[] {
  return [controls.fire, weapon, controls.menu].flatMap((r) => {
    const right = r.x + r.w / 2 > w / 2;
    const x = right ? r.x : 0;
    return [x, r.y - 4, right ? w - x : r.x + r.w, r.h + 8];
  });
}
