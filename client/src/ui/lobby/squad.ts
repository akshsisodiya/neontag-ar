// The squad stage of the lobby (ADR-0056): where everybody stands, for any screen, and where the words go. Pure functions of the players
// and the free area; the web page puts the numbers into CSS variables, the native app draws with the same ones.
//
// Seats follow the join order: you in front, then 1st right, 1st left, 2nd right ... Nobody changes seat or side; the group only slides to
// stay centred.  Up to 4 players: a shallow arc, nearly equal sizes. 5 to 8: a wedge, 1 in front, 3 in the middle, 4 at the back.
// Teams: two groups with a gap, red left, blue right.
//
// Sizes: V = height of a figure from the soles to a normal head. Everything else is a part of V.

import { MAX_PLAYERS, TEAM_NAMES, type TeamId } from '../../../../shared/constants';
import type { IconName } from '../icons';
import { FIGURE_GROUND, STANDARD_TOP, figureFor, type Figure } from './looks';

/** Below this usable width the lobby has its compact form. */
export const SMALL_STAGE_WIDTH = 700;
/** Up to this many players the QR code stands beside the group; from there on it is in the invite sheet. */
export const QR_BESIDE_MAX = 4;

const HEAD = 0.53;
const HEAD_HALF = 0.225;
const RING = 0.087;
const OWN_RING = 0.109;
/** No figure gets larger than this, also on a big screen (the pictures have 800 px). */
const MAX_V = 420;

export interface StagePlayer {
  id: string;
  name: string;
  me: boolean;
  host: boolean;
  /** null when the match has no teams. */
  team: TeamId | null;
  look: number;
  scanned: boolean;
  swatch: string | null;
  ready: boolean;
  offline: boolean;
  /** Shares no movement: the others confirm by tap (ADR-0044). */
  tap: boolean;
  /** An app version without bonus targets (ADR-0034). */
  old: boolean;
}

export interface StageArea {
  /** The whole screen; the stage lies behind the bars. */
  width: number;
  height: number;
  /** Free of notch and margin: the left and right edge of the bars. */
  left: number;
  right: number;
  /** Lower edge of the top bar, upper edge of the bottom bar. */
  top: number;
  bottom: number;
  /** The free middle of the bottom bar, where the front player may stand; null = none. */
  gap: { left: number; right: number } | null;
}

/** Width of a text in the UI font at `px` (weight about 600). */
export type MeasureText = (text: string, px: number) => number;

export type WordKind = 'you' | 'host' | 'ready' | 'notReady' | 'offline' | 'scan' | 'tap' | 'old' | 'team';

export interface Word {
  kind: WordKind;
  text: string;
  icon: IconName | null;
}

export interface StageFigure {
  id: string;
  /** Ground point. */
  x: number;
  y: number;
  /** Height of the 4:5 picture, and the screen y of the top of the head. */
  size: number;
  headY: number;
  figure: Figure;
  mirrored: boolean;
  /** 1 = farthest. Draw order; labels lie above all figures. */
  depth: number;
  /** Ring on the ground: where it means something. */
  ring: 'me' | 'team' | 'scan' | null;
  /** "Scan needed" on the blank head: as words, as the icon alone (then the label says it), or not. */
  scanMark: 'line' | 'two-lines' | 'icon' | null;
  scanMarkX: number;
  label: {
    /** Centre and lower edge. */
    x: number;
    bottom: number;
    width: number;
    height: number;
    /** The name as it fits; `lines[0]` stands beside it. */
    name: string;
    lines: Word[][];
  };
}

export interface StageLayout {
  small: boolean;
  /** The QR card: x, y of its left upper corner; null = in the invite sheet. */
  qr: { x: number; y: number; width: number; height: number } | null;
  figures: StageFigure[];
  /** Free places beside the group: a tap invites. */
  free: { x: number; y: number }[];
  /** A quiet patch of team colour on the ground and the team's name in front of it. */
  teams: { team: TeamId; x: number; y: number; width: number; height: number; word: { x: number; y: number } | null }[];
}

export function isSmallStage(left: number, right: number): boolean {
  return right - left < SMALL_STAGE_WIDTH;
}

// ---------------------------------------------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------------------------------------------

/** Close enough for Inter when nobody hands in a real measurement. */
export const roughTextWidth: MeasureText = (text, px) => {
  let em = 0;
  for (const c of text) {
    if (/[ijl.,'’!|]/.test(c)) em += 0.27;
    else if (/[ftr-]/.test(c)) em += 0.38;
    else if (/[mwMW]/.test(c)) em += 0.87;
    else if (c === ' ') em += 0.26;
    else if (/[A-Z]/.test(c)) em += 0.68;
    else if (c.charCodeAt(0) > 0x2e80) em += 1.05;
    else em += 0.59;
  }
  return em * px;
};

/**
 * A long name: its first word if nobody else's name begins like that, else as much as fits. Two names that begin alike keep their ends,
 * where they differ.
 */
export function fitName(name: string, max: number, px: number, everybody: readonly string[], measure: MeasureText = roughTextWidth): string {
  if (measure(name, px) <= max) return name;
  const first = name.split(/[ -]/)[0];
  const alike = first !== name && everybody.some((other) => other !== name && other.startsWith(first));
  if (first && first !== name && !alike && measure(first, px) <= max) return first;
  const chars = Array.from(name);
  const tail = alike ? chars.slice(-3).join('') : '';
  let keep = chars.length - 1;
  while (keep > 2 && measure(`${chars.slice(0, keep).join('')}…${tail}`, px) > max) keep--;
  return `${chars.slice(0, keep).join('').trimEnd()}…${tail}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------------------------------------------

/** arc: 1 to 4 players; front / middle / back: the rows of the wedge and of a team. */
type Row = 'front' | 'middle' | 'back' | 'arc';

interface Place {
  p: StagePlayer;
  x: number;
  y: number;
  v: number;
  row: Row;
  mirrored: boolean;
}

/** 0 = middle, 1 = first right, -1 = first left, 2 = second right ... */
const seatOf = (k: number): number => (k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2));
const WEDGE_ROW = (seat: number): Row => (seat === 0 ? 'front' : [-3, -1, 2, 4].includes(seat) ? 'back' : 'middle');

/** Head centres of neighbours with these sizes, in V, starting at 0. */
function line(sizes: readonly number[], spacing: (i: number) => number): number[] {
  let x = 0;
  return sizes.map((k, i) => (x = i ? x + ((k + sizes[i - 1]) * HEAD * spacing(i)) / 2 : 0));
}

interface Free {
  l: number;
  r: number;
  top: number;
  bottom: number;
  small: boolean;
  /** Space for the label of the tallest row. */
  label: number;
  gap: StageArea['gap'];
}

/** You first, then the others in join order. */
function seated(players: readonly StagePlayer[]): StagePlayer[] {
  const me = players.find((p) => p.me);
  return me ? [me, ...players.filter((p) => p !== me)] : [...players];
}

function placeTeams(players: readonly StagePlayer[], a: Free): Place[] {
  const others = [0.93, 0.84, 0.91, 0.84, 0.91, 0.84, 0.91, 0.84];
  const order = seated(players);
  const sides = ([0, 1] as const).map((t) => order.filter((p) => (p.team ?? 0) === t));
  const sizes = sides.map((side) => side.map((p, i) => (p.me ? 1 : others[i])));
  const at = sizes.map((s) => line(s, () => (a.small ? 0.88 : 0.89)));
  const gap = a.small ? 0.14 : players.length > 6 ? 0.2 : 0.34;
  const reach = [0, 1].map((t) => (sizes[t].length ? at[t][at[t].length - 1] + ((sizes[t][0] + sizes[t][sizes[t].length - 1]) * HEAD) / 2 : 0));
  const headroom = a.top + a.label + 2;
  const v = Math.min((a.bottom - 6 - headroom) / (1 + OWN_RING), (a.r - a.l) / (reach[0] + reach[1] + gap), MAX_V);
  const centre = (a.l + a.r) / 2 + ((reach[0] - reach[1]) * v) / 2;
  const floor = a.bottom - 6 - OWN_RING * v;
  const out: Place[] = [];
  sides.forEach((side, t) =>
    side.forEach((p, i) => {
      const k = sizes[t][i] * v;
      const x = centre + (t ? 1 : -1) * (gap / 2 + (sizes[t][0] * HEAD) / 2 + at[t][i]) * v;
      if (i % 2) out.push({ p, x, v: k, y: Math.max(headroom + k, floor - (a.small ? 30 : 38)), row: 'back', mirrored: t === 1 });
      else out.push({ p, x, v: k, y: floor - (i ? 2 : 0), row: i ? 'middle' : 'front', mirrored: t === 1 });
    }),
  );
  return out;
}

function placeGroup(players: readonly StagePlayer[], a: Free): { places: Place[]; free: { x: number; y: number }[] } {
  const order = seated(players);
  const n = order.length;
  const arc = n <= QR_BESIDE_MAX;
  const seats = order.map((_, i) => seatOf(i)).sort((x, y) => x - y);
  const sizeAt = (seat: number): number => (seat === 0 ? 1 : arc ? (a.small ? 0.89 : 0.93) : WEDGE_ROW(seat) === 'back' ? 0.84 : 0.9);
  const sizes = seats.map(sizeAt);
  const at = line(sizes, (i) => (arc ? (a.small ? 0.98 : 1.01) : seats[i] === 0 || seats[i - 1] === 0 ? 0.97 : 0.87));
  const last = n - 1;
  const span = at[last] + ((sizes[0] + sizes[last]) * HEAD) / 2;
  const width = a.r - a.l;
  const headroom = a.top + a.label + 2;

  // In the wedge the front player stands lower, between the buttons of the bottom bar, if there is room.
  const lower = a.bottom + (a.small ? 26 : 25);
  const share = a.small ? 0.785 : 0.82;
  let v = arc ? Math.min((a.bottom - 6 - headroom) / (1 + OWN_RING), width / span, MAX_V) : Math.min(share * (lower - headroom), width / span, MAX_V);
  const centreAt = (size: number): number => (a.l + a.r) / 2 - ((at[last] + ((sizes[last] - sizes[0]) * HEAD) / 2) * size) / 2;
  /** How far the whole group has to step aside so that the front player stands in the gap; null = there is no room for that. */
  const stepAside = (size: number): number | null => {
    if (!a.gap || a.gap.right - a.gap.left < 0.62 * size) return null;
    const lead = centreAt(size) + at[seats.indexOf(0)] * size;
    const step = Math.max(a.gap.left + 0.31 * size - lead, 0) + Math.min(a.gap.right - 0.31 * size - lead, 0);
    return Math.abs(step) <= (width - span * size) / 2 ? step : null;
  };
  let floor = lower;
  let step: number | null = null;
  if (!arc) {
    // Rather a slightly smaller group than a front player who hides the others.
    for (const k of [1, 0.96, 0.92, 0.88]) {
      step = stepAside(v * k);
      if (step === null) continue;
      v *= k;
      break;
    }
  }
  if (step === null) {
    if (!arc) v = Math.min(share * (a.bottom - headroom), v);
    floor = a.bottom - 6 - OWN_RING * v;
  }
  const centre = centreAt(v) + (step ?? 0);

  const ground = (seat: number): number => {
    const k = sizeAt(seat) * v;
    if (seat === 0) return floor;
    if (arc) return Math.max(floor - (a.small ? 8 : 12), headroom + k);
    if (WEDGE_ROW(seat) === 'back') return Math.max(headroom + k, floor - 0.45 * v);
    return Math.min(floor - 2, a.bottom - 6 - RING * k - (Math.abs(seat) > 1 ? 1 : 0));
  };
  const places = order.map((p, i): Place => {
    const seat = seatOf(i);
    return { p, x: centre + at[seats.indexOf(seat)] * v, y: ground(seat), v: sizeAt(seat) * v, row: arc ? 'arc' : WEDGE_ROW(seat), mirrored: seat > 0 };
  });

  const free: { x: number; y: number; side: number }[] = [];
  for (let k = n; k < MAX_PLAYERS && free.length < 2; k++) {
    const side = Math.sign(seatOf(k));
    const steps = free.some((f) => f.side === side) ? 2 : 1;
    const x = centre + (side > 0 ? at[last] : 0) * v + side * (((side > 0 ? sizes[last] : sizes[0]) * HEAD) / 2 + 0.25) * steps * v;
    const y = arc ? floor - (a.small ? 10 : 14) : Math.min(floor - (a.small ? 44 : 52), a.bottom - 26);
    if (x > a.l + 30 && x < a.r - 30) free.push({ x, y, side });
  }
  return { places, free: free.map(({ x, y }) => ({ x, y })) };
}

// ---------------------------------------------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------------------------------------------

/**
 * How much room a label takes: 0 = as wide as it likes; 1 = "Confirm by tap" on a line of its own; 2 = narrow lines; 3 = narrow lines with
 * short words; 4 = as 3, and "No scan" is left to the mark on the blank head.
 */
type Form = 0 | 1 | 2 | 3 | 4;

interface Draft extends Place {
  figure: Figure;
  size: number;
  headY: number;
  scanMark: StageFigure['scanMark'];
  scanMarkX: number;
  /** Width the seat allows without touching a neighbour's face. */
  cap: number;
  form: Form;
  lines: Word[][];
  /** The name as it fits, and the width it may have. */
  name: string;
  nameMax: number;
  width: number;
  height: number;
  /** Centre and lower edge. */
  labelX: number;
  labelY: number;
}

const WORDS: Record<Exclude<WordKind, 'team'>, { text: string; short?: string; icon: IconName | null }> = {
  you: { text: 'You', icon: null },
  host: { text: 'Host', icon: null },
  ready: { text: 'Ready', icon: 'check' },
  notReady: { text: 'Not ready', icon: null },
  offline: { text: 'Offline', icon: 'offline' },
  scan: { text: 'Scan needed', short: 'No scan', icon: null },
  tap: { text: 'Confirm by tap', short: 'By tap', icon: 'hand' },
  old: { text: 'Update app', short: 'Old app', icon: null },
};

/** Space between two labels, and how far one may move away from its head before its name gets shorter. */
const LABEL_GAP = 4;
const slackOf = (d: Draft): number => (d.p.me ? 6 : d.row === 'middle' ? 20 : 28);
const NAME_MIN = 44;
/** Widths of the lines in the two narrow forms. */
const NARROW = 84;
const NARROWEST = 58;

/**
 * Centres for labels in the order of their heads: as near to the heads as possible, `slack` px away at most, without meeting. Two passes,
 * from the left and from the right; the mean of two possible answers is possible too, and has no side. If there is no answer: the labels
 * that are in each other's way.
 */
function spread(row: readonly Draft[], lo: number, hi: number, slack: number): { x: number[] } | { stuck: Draft[] } {
  const n = row.length;
  const meet = (a: Draft, b: Draft): boolean => a.labelY - a.height < b.labelY + 1 && b.labelY - b.height < a.labelY + 1;
  const apart = (a: Draft, b: Draft): number => (a.width + b.width) / 2 + LABEL_GAP;
  const min: number[] = [];
  const max: number[] = [];
  const before: number[] = [];
  const after: number[] = [];
  row.forEach((d, i) => {
    min[i] = Math.max(lo + d.width / 2, d.x - slackOf(d) * slack);
    before[i] = -1;
    for (let j = 0; j < i; j++) {
      if (!meet(row[j], d) || min[j] + apart(row[j], d) <= min[i]) continue;
      min[i] = min[j] + apart(row[j], d);
      before[i] = j;
    }
  });
  for (let i = n - 1; i >= 0; i--) {
    const d = row[i];
    max[i] = Math.min(hi - d.width / 2, d.x + slackOf(d) * slack);
    after[i] = -1;
    for (let j = i + 1; j < n; j++) {
      if (!meet(d, row[j]) || max[j] - apart(d, row[j]) >= max[i]) continue;
      max[i] = max[j] - apart(d, row[j]);
      after[i] = j;
    }
  }
  const tight = row.findIndex((_, i) => min[i] > max[i] + 0.01);
  if (tight >= 0) {
    const stuck = [row[tight]];
    for (let i = before[tight]; i >= 0; i = before[i]) stuck.push(row[i]);
    for (let i = after[tight]; i >= 0; i = after[i]) stuck.push(row[i]);
    return { stuck };
  }
  const fromLeft: number[] = [];
  row.forEach((d, i) => {
    let from = min[i];
    for (let j = 0; j < i; j++) if (meet(row[j], d)) from = Math.max(from, fromLeft[j] + apart(row[j], d));
    fromLeft[i] = Math.max(from, Math.min(max[i], d.x));
  });
  const fromRight: number[] = [];
  for (let i = n - 1; i >= 0; i--) {
    let to = max[i];
    for (let j = i + 1; j < n; j++) if (meet(row[i], row[j])) to = Math.min(to, fromRight[j] - apart(row[i], row[j]));
    fromRight[i] = Math.min(to, Math.max(min[i], row[i].x));
  }
  return { x: row.map((_, i) => (fromLeft[i] + fromRight[i]) / 2) };
}

function layoutLabels(places: readonly Place[], o: { small: boolean; beside: boolean; lo: number; hi: number; top: number; measure: MeasureText }): Draft[] {
  const { small, measure } = o;
  const px = small ? 13 : 14;
  const pad = small ? 4 : 7;
  const everybody = places.map((s) => s.p.name);
  const wordWidth = (w: Word): number => measure(w.text, 12) + (w.icon ? 16 : 0);
  const lineWidth = (l: readonly Word[]): number => l.reduce((sum, w) => sum + wordWidth(w), 0) + (l.length - 1) * 12;

  // Far figures first.
  const drafts = [...places]
    .sort((a, b) => a.y - b.y)
    .map((s): Draft => {
      const { p } = s;
      const figure = figureFor(p.look, p.scanned, p.ready && !p.host && !p.offline ? 'ready' : 'idle', p.swatch);
      // Tall hair must not make a figure larger than its place.
      const size = (s.v / (FIGURE_GROUND - STANDARD_TOP)) * Math.min(1, (FIGURE_GROUND - STANDARD_TOP) / (FIGURE_GROUND - figure.headTop)) * figure.tall;
      const headY = s.y - (FIGURE_GROUND - figure.headTop) * size;
      return { ...s, figure, size, headY, scanMark: null, scanMarkX: 0, cap: 0, form: 0, lines: [], name: p.name, nameMax: Infinity, width: 0, height: 0, labelX: s.x, labelY: headY };
    });

  // One state has one wording: as soon as one label needs the short one, all have it.
  let shortScan = false;
  const write = (d: Draft): void => {
    const { p, form } = d;
    const word = (kind: Exclude<WordKind, 'team'>): Word => {
      const { text, short, icon } = WORDS[kind];
      return { kind, text: (form >= 3 || (kind === 'scan' && shortScan)) && short ? short : text, icon: kind === 'tap' && (small || form >= 3) ? null : icon };
    };
    const needsScan = !p.scanned && !p.offline;
    const state = p.offline ? word('offline') : p.host ? null : p.ready ? word('ready') : p.scanned ? word('notReady') : null;
    const scan = needsScan && d.scanMark === 'icon' && form < 4 ? word('scan') : null;
    const tap = p.tap && !p.me ? word('tap') : null;
    const old = p.old ? word('old') : null;
    const team: Word | null = p.team !== null && o.beside ? { kind: 'team', text: TEAM_NAMES[p.team], icon: null } : null;
    const you = p.me ? word('you') : null;
    const host = p.host ? word('host') : null;
    const some = (...words: (Word | null)[]): Word[] => words.filter((w): w is Word => w !== null);
    let first: Word[] = [];
    let rest: Word[][];
    if (form >= 2) {
      rest = [];
      const limit = form === 2 ? NARROW : NARROWEST;
      const room = team ? Math.min(measure(p.name, px), limit - 2 * pad) + 5 + wordWidth(team) + 2 * pad : 0;
      if (team && (form === 2 || room <= limit + 14)) first = [team];
      for (const w of some(first.length ? null : team, you, host, state, scan, tap, old)) {
        const line = rest[rest.length - 1];
        if (line && lineWidth([...line, w]) + 2 * pad <= limit) line.push(w);
        else rest.push([w]);
      }
    } else if (you) {
      first = some(team);
      const both = some(you, host ?? state);
      rest = [both, some(scan), some(old)];
      if (!team && lineWidth(both) > d.cap - 2 * pad) {
        first = [you];
        rest[0] = both.slice(1);
      }
    } else if (tap && form === 0 && (d.row === 'back' || d.row === 'arc') && !scan) {
      first = some(team, host, state);
      rest = [[tap], some(old)];
    } else {
      first = some(team);
      rest = [some(host, state, scan), some(tap, old)];
    }
    d.lines = [first, ...rest.filter((l) => l.length > 0)];
    const beside = first.reduce((sum, w) => sum + wordWidth(w) + 5, 0);
    // A name is never shorter than the lines below it allow.
    const below = Math.max(0, ...d.lines.slice(1).map(lineWidth));
    d.name = fitName(p.name, Math.max(below - beside, Math.min(d.nameMax, Math.max(small ? 44 : 52, d.cap - 2 * pad - beside))), px, everybody, measure);
    d.width = Math.max(measure(d.name, px) + beside, below) + 2 * pad;
    d.height = (small ? 16 + 14 * (d.lines.length - 1) : 17 + 15 * (d.lines.length - 1)) + 2;
    d.labelY = d.headY - 2 + Math.max(0, o.top + 2 - (d.headY - d.height - 2));
  };

  const longest = measure('needed', 12);
  const line = measure('Scan needed', 12);
  for (const d of drafts) {
    const near = drafts.filter((q) => q !== d);
    if (!d.p.scanned && !d.p.offline) {
      // The part of the blank head that nobody covers decides whether the words fit on it.
      const front = near.filter((q) => q.y > d.y);
      // The words stand below the middle, where the head is narrower than at its widest (0.47 of the figure).
      const l = Math.max(d.x - d.v * 0.2, ...front.filter((q) => q.x < d.x).map((q) => q.x + q.v * 0.28));
      const r = Math.min(d.x + d.v * 0.2, ...front.filter((q) => q.x > d.x).map((q) => q.x - q.v * 0.255));
      d.scanMarkX = Math.max(-8, Math.min(8, (l + r) / 2 - d.x));
      const room = r - l - 2;
      d.scanMark = room < longest ? 'icon' : d.size * 0.4 < 100 || room < line ? 'two-lines' : 'line';
    }
  }
  // One state has one look: when one head is too small for the words, all have the icon.
  const icons = drafts.some((d) => d.scanMark === 'icon');
  for (const d of drafts) {
    if (icons && d.scanMark) d.scanMark = 'icon';
    const near = drafts.filter((q) => q !== d);
    const dist = (q: Draft): number => Math.abs(q.x - d.x);
    d.cap =
      d.row === 'arc'
        ? Math.min(...near.map(dist), 170) * (small ? 1.02 : 1.06)
        : d.row === 'back'
          ? Math.min(...near.filter((q) => q.row === 'back').map(dist), 150) + 22
          : 2 * Math.min(...near.map((q) => dist(q) - q.v * HEAD_HALF), 75);
    write(d);
  }

  // Labels may not meet. They move a little to the free side; if that is not enough, the widest one in the way gets narrower: first other
  // lines, then a shorter name, then short words; last they may move further.
  const row = [...drafts].sort((a, b) => a.x - b.x);
  const steps: { slack: number; form: Form; name: number }[] = [
    { slack: 1, form: 1, name: 90 },
    { slack: 1.5, form: 1, name: 64 },
    { slack: 1.5, form: 2, name: 64 },
    { slack: 2.2, form: 2, name: 56 },
    { slack: 2.2, form: 4, name: 56 },
    { slack: 2.2, form: 4, name: NAME_MIN },
    { slack: 4, form: 4, name: NAME_MIN },
    { slack: 99, form: 4, name: NAME_MIN },
  ];
  for (const step of steps) {
    let found = spread(row, o.lo, o.hi, step.slack);
    while ('stuck' in found) {
      const narrower = (d: Draft): boolean => {
        const was = d.width;
        if (d.form < step.form) {
          d.form = (d.form + 1) as Form;
          if (d.form === 3 && !shortScan && row.some((q) => q.scanMark === 'icon')) {
            shortScan = true;
            for (const q of row) write(q);
          }
          write(d);
          if (d.width < was - 0.5) return true;
        }
        const name = measure(d.name, px);
        if (name <= step.name) return false;
        const max = d.nameMax;
        d.nameMax = Math.max(step.name, name - 6);
        write(d);
        if (d.width < was - 0.5) return true;
        // Another line decides the width: a shorter name would be for nothing.
        d.nameMax = max;
        write(d);
        return false;
      };
      // The own label has the least room to move and is the shortest already: the others first.
      if (!found.stuck.sort((a, b) => Number(a.p.me) - Number(b.p.me) || b.width - a.width).some(narrower)) break;
      found = spread(row, o.lo, o.hi, step.slack);
    }
    if ('x' in found) {
      for (let i = 0; i < row.length; i++) row[i].labelX = found.x[i];
      break;
    }
  }
  return drafts;
}

// ---------------------------------------------------------------------------------------------------------------
// All of it
// ---------------------------------------------------------------------------------------------------------------

/** Height of the row of buttons under the QR card. */
export const QR_BUTTONS = 44;

function qrCard(a: StageArea, small: boolean): NonNullable<StageLayout['qr']> {
  if (small) {
    const height = Math.min(a.bottom - a.top - 9, 230);
    return { x: a.right - (height - 12), y: a.top + 2, width: height - 12, height };
  }
  const height = Math.min(a.bottom - (a.top + 4) - 7 - QR_BUTTONS - 7, 300);
  return { x: a.right - (height + 4), y: a.top + 4, width: height + 4, height };
}

/** Everything on the stage. `players` in join order. */
export function layoutStage(players: readonly StagePlayer[], area: StageArea, measure: MeasureText = roughTextWidth): StageLayout {
  const small = isSmallStage(area.left, area.right);
  const beside = players.length <= QR_BESIDE_MAX;
  const teams = players.some((p) => p.team !== null);
  const qr = beside ? qrCard(area, small) : null;
  const edge = small ? 14 : 24;
  const notch = area.left > 24 || area.width - area.right > 24;
  const free: Free = {
    small,
    l: beside ? area.left : Math.max(area.left, edge),
    // In the compact form the two buttons stand left of the QR card.
    r: qr ? qr.x - (small ? 50 : 12) : Math.min(area.right, area.width - edge),
    top: area.top,
    bottom: area.bottom,
    label: small && beside && players.some((p) => p.tap) ? 40 : small ? 31 : beside || teams ? 35 : 32,
    gap: area.gap,
  };
  const { places, free: open } = teams ? { places: placeTeams(players, free), free: [] } : placeGroup(players, free);
  const margin = notch ? -2 : small ? -4 : -12;
  const drafts = layoutLabels(places, { small, beside, lo: area.left + margin, hi: qr ? free.r + 4 : area.right - margin, top: area.top, measure });

  const figures = drafts.map((d, i): StageFigure => {
    const { p } = d;
    return {
      id: p.id,
      x: d.x,
      y: d.y,
      size: d.size,
      headY: d.headY,
      figure: d.figure,
      mirrored: d.mirrored,
      depth: i + 1,
      ring: teams ? 'team' : p.me ? 'me' : !p.scanned && !p.offline ? 'scan' : null,
      scanMark: d.scanMark,
      scanMarkX: d.scanMarkX,
      label: { x: d.labelX, bottom: d.labelY, width: d.width, height: d.height, name: d.name, lines: d.lines },
    };
  });

  const zones: StageLayout['teams'] = [];
  if (teams) {
    for (const team of [0, 1] as const) {
      const side = drafts.filter((d) => (d.p.team ?? 0) === team);
      if (side.length === 0) continue;
      const x0 = Math.min(...side.map((d) => d.x - d.v * 0.26));
      const x1 = Math.max(...side.map((d) => d.x + d.v * 0.26));
      const y0 = Math.min(...side.map((d) => d.y));
      const y1 = Math.max(...side.map((d) => d.y + d.v * 0.1));
      // The word stands between the two front people, or beside the only one.
      const front = side.filter((d) => d.row !== 'back').sort((a, b) => a.x - b.x);
      const ring = (d: Draft): number => d.v * (d.p.me ? 0.155 : 0.13);
      const x = front.length > 1 ? (front[0].x + ring(front[0]) + front[1].x - ring(front[1])) / 2 : side[0].x + (team ? 1 : -1) * front[0].v * (side.length > 1 ? 0.52 : 0.4);
      zones.push({ team, x: (x0 + x1) / 2, y: (y0 + y1) / 2, width: x1 - x0, height: y1 - y0 + 26, word: beside ? null : { x, y: area.bottom - (small ? 14 : 19) } });
    }
  }
  return { small, qr, figures, free: open, teams: zones };
}
