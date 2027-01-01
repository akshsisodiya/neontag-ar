// Where the HUD's parts are, in dp from the top left corner of the screen. One place for the picture and for the fingers (TouchPad).

import { clamp } from '../../logic';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ControlId = 'fire' | 'scope' | 'reload' | 'switch' | 'menu' | 'exit' | 'motion' | 'who' | 'missed';

/** What reacts to a press; FIRE is held. */
export type ButtonId = Exclude<ControlId, 'fire'> | ListId;

/** The open list behind WHO?: a player, or away with it. */
export type ListId = `pick:${string}` | 'close';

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
  /** One short sentence for a few seconds. */
  hint: Rect;
  /** Where the list behind WHO? may be: beside the crosshair, between the menu and FIRE or the weapon. */
  list: Rect;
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
/** "Looks different from the scan. Tap WHO?" in two lines. */
const HINT_MIN = 190;
const HINT_MAX = 208;
const HINT_H = 44;
/** "NOT MAXIMILIAN" */
const WHO_W = 124;
const WHO_H = 44;
/** From the middle of the screen to the button: the crosshair with its caption, and somebody standing there. */
const WHO_X = 64;
const STATUS_H = 72;
const TOP_BUTTON = 44;
/** The kill feed's rows, and the space between them. */
export const FEED = { rows: 3, h: 24, gap: 4 } as const;

/** Between the clock, the team scores and "RECONNECTING…". */
export const CLOCK_GAP = 6;

/** The phones with the least height: everything is a step smaller. */
export const isLow = (h: number): boolean => h <= 360;

/** @param report the testers' button MISSED is there. */
export function hudLayout(w: number, h: number, safe: Insets, leftHanded: boolean, report = false): HudLayout {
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
  // The hint: in the middle, but between the weapon and the scope. From the weapon's side, as the offsets of fromWeapon().
  // On the lowest phones the gun and SWITCH begin right below the crosshair: there it stands above it, where the whole middle is free.
  const hintTop = low ? h / 2 - 34 - HINT_H : h / 2 + 55;
  const hintEnd = w - fireEdge - FIRE - ACTION - 2 * GAP - weaponEdge;
  const hintW = low ? HINT_MIN : clamp(hintEnd - (weaponW + 4), HINT_MIN, HINT_MAX);
  // Centred when there is room, and it ends before the gun.
  const hintX = Math.max(weaponW + 4, Math.min(w / 2 - hintW / 2 - weaponEdge, hintEnd - hintW));
  const feedTop = top + TOP_BUTTON + GAP;
  const feedH = FEED.rows * FEED.h + (FEED.rows - 1) * FEED.gap;
  // WHO? is on the side of FIRE, beside the crosshair and above the scope: the thumb is near, and the weapon's side has the notices.
  const whoX = leftHanded ? w / 2 - WHO_X - WHO_W : w / 2 + WHO_X;
  const whoY = Math.max(h / 2 - WHO_H / 2, feedTop + feedH + 2);
  // Under the place of "SHIELD 1.5s". It pushes the notices down a little.
  const missed: Rect = { x: left, y: top + STATUS_H + 36, w: 80, h: 44 };
  // On most phones the hint reaches into the notices' column.
  const noticesTop = Math.max(low ? hintTop + HINT_H + 4 : 0, top + STATUS_H + 44 + 2 * GAP, report && !leftHanded ? missed.y + missed.h + 4 : 0);
  const noticesBottom = !low && noticesW > hintX - 4 ? Math.min(weaponTop - GAP, hintTop - 4) : weaponTop - GAP;
  const listTop = top + TOP_BUTTON + 4;
  return {
    controls: {
      fire: fromFire(0, bottom - FIRE, FIRE, FIRE),
      scope: fromFire(FIRE + GAP, bottom - 2 * ACTION - GAP, ACTION, ACTION),
      reload: fromFire(FIRE + GAP, bottom - ACTION, ACTION, ACTION),
      switch: fromWeapon(weaponW + GAP, bottom - ACTION, ACTION, ACTION),
      menu: { x: w - right - TOP_BUTTON, y: top, w: TOP_BUTTON, h: TOP_BUTTON },
      exit: { x: w - right - TOP_BUTTON - GAP - 60, y: top, w: 60, h: TOP_BUTTON },
      motion: { x: left, y: top + STATUS_H + GAP, w: Math.min(300, w / 2 - left - 60), h: 44 },
      who: { x: whoX, y: whoY, w: WHO_W, h: WHO_H },
      missed,
    },
    weapon: fromWeapon(0, weaponTop, weaponW, weaponH),
    status: { x: left, y: top, w: statusW, h: STATUS_H },
    // Practice has no clock in the middle.
    practice: { x: left, y: top, w: 250, h: 58 },
    clock: { x: w / 2 - 80, y: top, w: 160, h: 32 },
    ping: { x: w - right - TOP_BUTTON - GAP - 86, y: top, w: 86, h: TOP_BUTTON },
    feed: { x: w - right - feedW, y: feedTop, w: feedW, h: feedH },
    hint: low ? { x: Math.min(w / 2 - hintW / 2, w - right - feedW - 4 - hintW), y: hintTop, w: hintW, h: HINT_H } : fromWeapon(hintX, hintTop, hintW, HINT_H),
    // On the right for left-handed players too: on the left are health and score.
    list: { x: w / 2 + WHO_X, y: listTop, w: w - right - w / 2 - WHO_X, h: (leftHanded ? weaponTop : bottom - FIRE) - 6 - listTop },
    notices: fromWeapon(0, noticesTop, noticesW, Math.max(0, noticesBottom - noticesTop)),
  };
}

const CELL_H = 44;
const CELL_GAP = 4;
const CELL_MAX = 136;

/**
 * The cells of the open list, for `players` and then one more that closes it. Two beside each other; three only where the phone is too low.
 * The first, the likeliest, is next to the crosshair.
 */
export function listCells({ list }: HudLayout, players: number): Rect[] {
  const cells = players + 1;
  const most = Math.max(1, Math.floor((list.h + CELL_GAP) / (CELL_H + CELL_GAP)));
  const columns = Math.max(2, Math.ceil(cells / most));
  // Three need the room right beside the crosshair as well.
  const more = columns > 2 ? 20 : 0;
  const w = Math.min(CELL_MAX, (list.w + more - (columns - 1) * CELL_GAP) / columns);
  const rows = Math.ceil(cells / columns);
  const height = rows * CELL_H + (rows - 1) * CELL_GAP;
  const middle = list.y + list.h / 2;
  return Array.from({ length: cells }, (_, i) => ({
    x: list.x - more + (i % columns) * (w + CELL_GAP),
    y: middle - height / 2 + Math.floor(i / columns) * (CELL_H + CELL_GAP),
    w,
    h: CELL_H,
  }));
}

export const overlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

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
