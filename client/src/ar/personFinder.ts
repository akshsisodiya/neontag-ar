// People whom the pose model misses (docs/design/recognition.md, step 2; SPEC §5.2). A person detector gives boxes, this file decides what
// to do with them: which part of the picture to search, which box belongs to which skeleton, who gets the one closer look (the pose model
// on a crop) of a picture, and what body a person gets who is known by a box only. FinderPace decides how often all this may run.
//
// Skeletons of the pose model always pass through unchanged, so nobody is lost who is found without the detector.
//
// Plain numbers and arrays only: the native apps have a twin in C++, checked with personFinder.cases.json. Change both together.
// Places are pixels of the analysed picture, landmarks 0..1 of it.

import type { FoundBy, Landmark } from '../types';

// ---- How people are found -----------------------------------------------------------------------------------

/** Most people handed on, the same as the result buffer of the native apps. */
export const MAX_PEOPLE = 8;
/** Boxes below this score are ignored. */
export const MIN_SCORE = 0.3;
/** A box cut off by the edge of its tile ranks lower. */
const CUT_SCORE = 0.8;
/** Cut off: it ends this near to the edge of its tile (parts of the tile). The detector's boxes of half a person often end a little before it. */
const CUT_MARGIN = 0.035;
/** Two boxes of one picture are one person from this overlap on; a cut one when this much of it lies in the other. */
const SAME_BOX = 0.5;
const CUT_INSIDE = 0.7;
/** A box or skeleton belongs to a person known from before: overlap, or else this near (box heights) and of this size ratio. */
const SAME_PERSON = 0.3;
const NEAR = 0.8;
const NEAR_RATIO = 1.6;
/** Two known people with this overlap are one. */
const DOUBLE = 0.6;
/**
 * A person is remembered for this many pictures without a new find; for more when the detector runs in every third one only: a half is then
 * searched again after 6. Handed on are only those found in this picture: the tracker holds a lost one for a moment.
 */
const KEEP_PICTURES = 3;
const KEEP_LONG = 6;
/** A body moves along with its box for this many pictures after the last skeleton. */
const BODY_PICTURES = 5;
/** Somebody never seen with a skeleton counts from this many boxes on: one box alone is too often a coat or a poster. */
const BOXES_NEEDED = 2;
/** The crop for the closer look: box x this, at least this many pixels. */
export const CROP_GROW = 1.3;
const CROP_MIN = 24;
/** After this many looks without a skeleton, only every third picture. */
const FAILS = 2;
const FAIL_WAIT = 3;
/** Who gets the closer look: pictures waited (at most 8), plus up to 4 for the middle of the picture, where the player aims. */
const MAX_WAIT = 8;
const AIM_BONUS = 4;
/** Two skeletons are one person: mean distance of shoulders and hips in torso lengths. */
const SAME_SKELETON = 0.35;

/** Body made from a box, parts of its height (y) and width (x). */
const SHOULDER_Y = 0.2;
const HIP_Y = 0.48;
const SHOULDER_X = 0.21;
const HIP_X = 0.13;
/** Visibility of shoulders and hips of such a body; everything else has 0. */
export const GUESSED_V = 0.6;
/** Shoulders to hips of a body made from a box, in parts of the box. */
export const GUESSED_TORSO = HIP_Y - SHOULDER_Y;
/** The box of somebody cut off by the lower edge of the picture is too short: a person is at least this many widths tall. */
const HEIGHT_PER_WIDTH = 2.4;
const WIDTH_PER_HEIGHT = 0.45;

const JOINTS = 33;
const LS = 11;
const RS = 12;
const LH = 23;
const RH = 24;
/** An upright person who faces the camera: x in widths from the middle (their left is at the right), y in heights. Only to avoid jumps. */
const FIGURE: ReadonlyArray<readonly [number, number]> = [
  [0, 0.09], [0.02, 0.075], [0.03, 0.075], [0.04, 0.075], [-0.02, 0.075], [-0.03, 0.075], [-0.04, 0.075], [0.07, 0.085], [-0.07, 0.085], [0.02, 0.11], [-0.02, 0.11],
  [SHOULDER_X, SHOULDER_Y], [-SHOULDER_X, SHOULDER_Y], [0.25, 0.34], [-0.25, 0.34], [0.26, 0.47], [-0.26, 0.47],
  [0.26, 0.5], [-0.26, 0.5], [0.26, 0.5], [-0.26, 0.5], [0.26, 0.49], [-0.26, 0.49],
  [HIP_X, HIP_Y], [-HIP_X, HIP_Y], [0.13, 0.72], [-0.13, 0.72], [0.12, 0.94], [-0.12, 0.94], [0.12, 0.96], [-0.12, 0.96], [0.12, 0.98], [-0.12, 0.98],
];

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** What the detector found, already in pixels of the whole analysed picture. `tile`: the number given to tile(). */
export interface ScoredBox extends Box {
  score: number;
  tile: number;
}

export interface Square {
  x: number;
  y: number;
  size: number;
}

export interface FoundPerson {
  /** 33, 0..1 of the analysed picture. For 'skeleton' the very array that was given to look(). */
  landmarks: Landmark[];
  /** By the pose model in the whole picture / in a crop / only by a box: then the body is guessed. */
  by: FoundBy;
  box: Box;
  /** The clothes can be read at these landmarks: found in this picture, whole, and nobody stands in front. */
  readable: boolean;
}

/** `cut`: cut off by the edge of its tile. */
interface TileBox extends Box {
  tile: number;
  cut: boolean;
}

/** `tile`: of the last box. */
interface Person extends TileBox {
  /** Picture of the last find, of the last box, and of the last skeleton (0 = never). */
  seen: number;
  boxed: number;
  posed: number;
  boxes: number;
  /** The last box was a part that does not say where the rest is: the box is an older, whole one. */
  old: boolean;
  /** Skeleton of this picture. */
  fresh: Landmark[] | null;
  by: FoundBy;
  /** Last skeleton: x, y in parts of the box. */
  readonly body: Float64Array;
  /** 1 = their left is at the right of the picture (front), -1 = the other way round. */
  side: number;
  /** Picture of the last closer look, and how many in a row found nothing. */
  tried: number;
  fails: number;
}

const width = (b: Box): number => b.x1 - b.x0;
const height = (b: Box): number => b.y1 - b.y0;

function common(a: Box, b: Box): number {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Common area in parts of the area of both together. */
export function overlap(a: Box, b: Box): number {
  const i = common(a, b);
  return i > 0 ? i / (width(a) * height(a) + width(b) * height(b) - i) : 0;
}

/** 1 = the pose model found them in the whole picture of now: they are always handed on. */
const byPose = (p: Person): number => (p.fresh && p.by === 'skeleton' ? 1 : 0);

/** The part of a box that lies in a tile. */
function within(b: Box, tile: Box): Box {
  return { x0: Math.max(b.x0, tile.x0), y0: Math.max(b.y0, tile.y0), x1: Math.min(b.x1, tile.x1), y1: Math.min(b.y1, tile.y1) };
}

/** a becomes the whole of two parts. */
function join(a: TileBox, b: Box): void {
  setBox(a, { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
  a.cut = false;
}

function setBox(to: Box, from: Box): void {
  to.x0 = from.x0;
  to.y0 = from.y0;
  to.x1 = from.x1;
  to.y1 = from.y1;
}

export class PersonFinder {
  private people: Person[] = [];
  /** Number of the picture, from 1. */
  private k = 0;
  private W = 1;
  private H = 1;
  /** Number of tiles of this picture, the one searched last, and whether it was searched twice in a row. */
  private tiles = 1;
  private lastTile = -1;
  private repeated = false;
  /** Picture of the last search, and for how many pictures people are remembered now. */
  private searched = 0;
  private keep = KEEP_PICTURES;
  private crop: { person: Person; at: Square } | null = null;

  /** Another scene: nobody is known any more. */
  reset(): void {
    this.people = [];
    this.lastTile = -1;
    this.repeated = false;
    this.crop = null;
  }

  /** The next picture shows another part of the camera picture (zoom): x becomes ax * x + bx, y becomes ay * y + by. */
  move(ax: number, bx: number, ay: number, by: number): void {
    for (const p of this.people) {
      p.x0 = ax * p.x0 + bx;
      p.x1 = ax * p.x1 + bx;
      p.y0 = ay * p.y0 + by;
      p.y1 = ay * p.y1 + by;
    }
  }

  /** Starts the next picture. */
  begin(W: number, H: number): void {
    this.k++;
    this.W = W;
    this.H = H;
    this.tiles = Math.max(W, H) < 1.2 * Math.min(W, H) ? 1 : 2;
    this.crop = null;
    for (const p of this.people) p.fresh = null;
  }

  /**
   * Which tiles the detector should search now, as bits (1 = first, 2 = second). Both at the start, then in turn. A tile with somebody new who
   * is known by one box only is searched once more: the second box makes them count.
   */
  nextTiles(): number {
    this.keep = this.k - this.searched > 2 ? KEEP_LONG : KEEP_PICTURES;
    this.searched = this.k;
    if (this.tiles === 1) {
      this.lastTile = 0;
      return 1;
    }
    if (this.lastTile < 0) {
      this.lastTile = 1;
      return 3;
    }
    const again = !this.repeated && this.people.some((p) => p.posed === 0 && p.boxes < BOXES_NEEDED && this.inTile(p, this.lastTile));
    this.repeated = again;
    if (!again) this.lastTile = 1 - this.lastTile;
    return 1 << this.lastTile;
  }

  private inTile(b: Box, i: number): boolean {
    const t = this.tile(i);
    const x = (b.x0 + b.x1) / 2;
    const y = (b.y0 + b.y1) / 2;
    return x >= t.x0 && x <= t.x1 && y >= t.y0 && y <= t.y1;
  }

  /** Tile 0 or 1: two squares as high as the picture, at its left and right end (9/16 of the long side when that is more). */
  tile(i: number): Box {
    const { W, H } = this;
    if (this.tiles === 1) return { x0: 0, y0: 0, x1: W, y1: H };
    if (W >= H) {
      const s = Math.round(Math.max(H, 0.5625 * W));
      return i === 0 ? { x0: 0, y0: 0, x1: s, y1: H } : { x0: W - s, y0: 0, x1: W, y1: H };
    }
    const s = Math.round(Math.max(W, 0.5625 * H));
    return i === 0 ? { x0: 0, y0: 0, x1: W, y1: s } : { x0: 0, y0: H - s, x1: W, y1: H };
  }

  /** Takes in what was found in the whole picture: the boxes (none when the detector did not run) and the skeletons. */
  look(found: readonly ScoredBox[], skeletons: ReadonlyArray<Landmark[]>): void {
    if (found.length > 0) this.takeBoxes(found);
    const left = skeletons.slice();
    // The sure pairs of everybody first, then the less sure ones.
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < left.length; ) {
        const s = left[i];
        const p = this.ownerOf(s, round);
        if (!p) {
          i++;
          continue;
        }
        this.takeSkeleton(p, s, 'skeleton');
        left.splice(i, 1);
      }
    }
    for (const s of left) this.takeSkeleton(this.add(this.boxOf(s)), s, 'skeleton');
  }

  private takeBoxes(found: readonly ScoredBox[]): void {
    const { W, H } = this;
    const list: Array<ScoredBox & { cut: boolean; used: boolean }> = [];
    for (const b of found) {
      if (!(b.score >= MIN_SCORE) || !(width(b) > 2) || !(height(b) > 4)) continue;
      const t = this.tile(b.tile);
      const near = CUT_MARGIN * Math.max(width(t), height(t));
      const cut = (b.x0 < t.x0 + near && t.x0 > 0) || (b.x1 > t.x1 - near && t.x1 < W) || (b.y0 < t.y0 + near && t.y0 > 0) || (b.y1 > t.y1 - near && t.y1 < H);
      list.push({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, tile: b.tile, score: cut ? b.score * CUT_SCORE : b.score, cut, used: false });
    }
    // Best first; equal ones stay in order.
    list.sort((a, b) => b.score - a.score);
    const boxes: typeof list = [];
    for (const b of list) {
      const rest = boxes.find((c) => this.isRest(b, c));
      if (rest) {
        join(rest, b);
        continue;
      }
      const own = width(b) * height(b);
      if (!boxes.some((c) => overlap(b, c) >= SAME_BOX || ((b.cut || c.cut) && common(b, c) >= CUT_INSIDE * (b.cut ? own : width(c) * height(c))))) boxes.push(b);
    }
    for (const b of boxes) {
      let best: Person | null = null;
      let most = 0;
      for (const p of this.people) {
        if (p.boxed === this.k) continue;
        // A part of somebody whom the other tile showed whole.
        const same = b.cut ? Math.max(overlap(p, b), common(p, b) / (width(b) * height(b)) - 0.3, overlap(within(p, this.tile(b.tile)), b)) : overlap(p, b);
        if ((same >= SAME_PERSON || this.isRest(p, b)) && same > most) {
          best = p;
          most = same;
        }
      }
      if (!best) continue;
      this.takeBox(best, b);
      b.used = true;
    }
    for (const b of boxes) {
      if (b.used) continue;
      const p = this.nearest(b, (q) => q.boxed !== this.k) ?? this.add(b);
      this.takeBox(p, b);
    }
  }

  /** Two boxes cut off by the edges of their tiles are one person when they agree in the strip that both tiles show. */
  private isRest(a: TileBox, b: TileBox): boolean {
    return a.cut && b.cut && a.tile !== b.tile && overlap(within(a, this.tile(b.tile)), within(b, this.tile(a.tile))) >= SAME_BOX;
  }

  private takeBox(p: Person, b: TileBox): void {
    // The whole box of before is better than a part.
    p.old = false;
    if (p.seen > 0 && this.isRest(p, b)) {
      join(p, b);
    } else if (!b.cut || p.cut || p.seen === 0) {
      setBox(p, b);
      p.cut = b.cut;
    } else if (overlap(within(p, this.tile(b.tile)), b) >= SAME_BOX) {
      this.follow(p, b);
    } else {
      p.old = true;
    }
    p.tile = b.tile;
    p.boxed = this.k;
    p.seen = this.k;
    p.boxes++;
  }

  /** Moves the whole box of before along with the part that one tile shows: by the side that is not cut off, and by the middle across. */
  private follow(p: Person, b: TileBox): void {
    const wide = this.W >= this.H;
    const first = b.tile === 0;
    const dx = wide ? (first ? b.x0 - p.x0 : b.x1 - p.x1) : (b.x0 + b.x1 - p.x0 - p.x1) / 2;
    const dy = wide ? (b.y0 + b.y1 - p.y0 - p.y1) / 2 : first ? b.y0 - p.y0 : b.y1 - p.y1;
    p.x0 += dx;
    p.x1 += dx;
    p.y0 += dy;
    p.y1 += dy;
  }

  private ownerOf(s: readonly Landmark[], round: number): Person | null {
    let best: Person | null = null;
    if (round === 0) {
      let bestD = Infinity;
      for (const p of this.people) {
        if (p.fresh || !this.covers(s, p)) continue;
        const d = Math.abs(this.middle(s).x - (p.x0 + p.x1) / 2);
        if (d >= bestD) continue;
        best = p;
        bestD = d;
      }
      return best;
    }
    const b = this.boxOf(s);
    if (round === 2) return this.nearest(b, (p) => !p.fresh && p.boxed !== this.k);
    let most = 0;
    for (const p of this.people) {
      if (p.fresh) continue;
      const same = overlap(p, b);
      if (same < SAME_PERSON || same <= most) continue;
      best = p;
      most = same;
    }
    return best;
  }

  /** Somebody of about this size near by: the phone or the person moved. */
  private nearest(b: Box, free: (p: Person) => boolean): Person | null {
    let best: Person | null = null;
    let bestD = Infinity;
    for (const p of this.people) {
      if (!free(p)) continue;
      const big = Math.max(height(p), height(b));
      const d = Math.hypot(p.x0 + p.x1 - b.x0 - b.x1, p.y0 + p.y1 - b.y0 - b.y1) / 2;
      if (d > NEAR * big || big > NEAR_RATIO * Math.min(height(p), height(b)) || d >= bestD) continue;
      best = p;
      bestD = d;
    }
    return best;
  }

  private add(b: Box): Person {
    const p: Person = {
      x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1,
      seen: 0, boxed: 0, posed: 0, boxes: 0, cut: false, tile: 0, old: false, fresh: null, by: 'box', body: new Float64Array(2 * JOINTS), side: 1, tried: 0, fails: 0,
    };
    this.people.push(p);
    return p;
  }

  private takeSkeleton(p: Person, s: Landmark[], by: FoundBy): void {
    const { W, H, k } = this;
    // A whole skeleton knows more than a part of the box.
    if (p.boxed !== k || p.cut || p.old) {
      const b = this.boxOf(s);
      if (by === 'skeleton' || overlap(b, p) > SAME_PERSON) {
        setBox(p, b);
        p.cut = false;
      }
    }
    p.fresh = s;
    p.by = by;
    p.seen = k;
    p.posed = k;
    p.fails = 0;
    p.side = s[LS].x >= s[RS].x ? 1 : -1;
    const w = Math.max(1, width(p));
    const h = Math.max(1, height(p));
    for (let i = 0; i < JOINTS; i++) {
      p.body[2 * i] = (s[i].x * W - p.x0) / w;
      p.body[2 * i + 1] = (s[i].y * H - p.y0) / h;
    }
  }

  // ---- The closer look ----------------------------------------------------------------------------------------

  /** The square that the pose model should look at closely, for one person without a skeleton in this picture. It may reach over the edge. */
  nextCrop(): Square | null {
    let best: Person | null = null;
    let most = -1;
    for (const p of this.people) {
      if (p.fresh || (p.fails >= FAILS && this.k - p.tried < FAIL_WAIT)) continue;
      const last = Math.max(p.tried, p.posed);
      const waited = last === 0 ? MAX_WAIT : Math.min(MAX_WAIT, this.k - last);
      const side = Math.min(1, Math.abs(p.x0 + p.x1 - this.W) / this.W);
      const rank = waited + AIM_BONUS * (1 - side);
      if (rank <= most) continue;
      best = p;
      most = rank;
    }
    if (!best) return null;
    const size = Math.round(Math.max(CROP_MIN, CROP_GROW * Math.max(width(best), height(best))));
    const at = { x: Math.round((best.x0 + best.x1 - size) / 2), y: Math.round((best.y0 + best.y1 - size) / 2), size };
    best.tried = this.k;
    this.crop = { person: best, at };
    return at;
  }

  /** The skeletons found in that square, 0..1 of it; changed to the whole picture in place. True when one is the person. */
  takeCrop(skeletons: ReadonlyArray<Landmark[]>): boolean {
    const { crop, W, H } = this;
    this.crop = null;
    if (!crop) return false;
    const { person: p, at } = crop;
    const w = width(p);
    const h = height(p);
    let best: Landmark[] | null = null;
    let most = -1;
    for (const s of skeletons) {
      for (const l of s) {
        l.x = (l.x * at.size + at.x) / W;
        l.y = (l.y * at.size + at.y) / H;
        l.z = (l.z * at.size) / W;
      }
      const m = this.middle(s);
      if (m.x < p.x0 - 0.05 * w || m.x > p.x1 + 0.05 * w || m.y < p.y0 - 0.05 * h || m.y > p.y1 + 0.05 * h) continue;
      // Somebody in front of them who was found already.
      if (this.people.some((q) => q.fresh && this.isSame(q.fresh, s))) continue;
      const fit = overlap(this.extent(s, 0.5, 5), p);
      if (fit <= most) continue;
      best = s;
      most = fit;
    }
    if (!best) {
      p.fails++;
      return false;
    }
    this.takeSkeleton(p, best, 'crop');
    return true;
  }

  // ---- The result ---------------------------------------------------------------------------------------------

  /** Everybody in this picture, skeletons first. */
  finish(): FoundPerson[] {
    const { k } = this;
    const sorted = this.people.filter((p) => k - p.seen <= this.keep);
    sorted.sort((a, b) => b.posed - a.posed || byPose(b) - byPose(a) || b.seen - a.seen || height(b) - height(a));
    const kept: Person[] = [];
    for (const p of sorted) {
      if (!p.fresh && kept.some((q) => overlap(p, q) > DOUBLE || (p.seen < k && q.fresh !== null && this.covers(q.fresh, p)))) continue;
      if (!byPose(p) && kept.some((q) => this.isPart(p, q))) continue;
      kept.push(p);
    }
    this.people = kept;
    const out: FoundPerson[] = [];
    for (const p of kept) {
      if (out.length >= MAX_PEOPLE) break;
      if (!p.fresh && (p.seen < k || (p.posed === 0 && p.boxes < BOXES_NEEDED))) continue;
      const box = { x0: p.x0, y0: p.y0, x1: p.x1, y1: p.y1 };
      if (p.fresh) out.push({ landmarks: p.fresh, by: p.by, box, readable: true });
      else out.push({ landmarks: this.guess(p), by: 'box', box, readable: !p.cut && !p.old && !this.isHidden(p) });
    }
    return out;
  }

  /** p is what one tile showed of q. */
  private isPart(p: Person, q: Person): boolean {
    return p.cut && overlap(within(q, this.tile(p.tile)), p) >= SAME_BOX;
  }

  /** A body for somebody known by a box: the last skeleton moved along with the box, or else an upright figure. */
  private guess(p: Person): Landmark[] {
    const { W, H } = this;
    const w = width(p);
    const h = height(p);
    const moved = p.posed > 0 && this.k - p.posed <= BODY_PICTURES;
    const tall = p.y1 > H - 4 ? Math.max(h, HEIGHT_PER_WIDTH * w) : h;
    const wide = Math.min(w, WIDTH_PER_HEIGHT * tall) * p.side;
    const out: Landmark[] = [];
    for (let i = 0; i < JOINTS; i++) {
      const x = moved ? p.x0 + p.body[2 * i] * w : (p.x0 + p.x1) / 2 + FIGURE[i][0] * wide;
      const y = p.y0 + (moved ? p.body[2 * i + 1] * h : FIGURE[i][1] * tall);
      out.push({ x: x / W, y: y / H, z: 0, v: i === LS || i === RS || i === LH || i === RH ? GUESSED_V : 0 });
    }
    return out;
  }

  /** Somebody nearer (their feet are lower) stands in front of the shirt. */
  private isHidden(p: Person): boolean {
    const w = width(p);
    const h = height(p);
    const shirt = { x0: p.x0 + 0.25 * w, x1: p.x1 - 0.25 * w, y0: p.y0 + SHOULDER_Y * h, y1: p.y0 + HIP_Y * h };
    const area = width(shirt) * height(shirt);
    return this.people.some((q) => q !== p && q.y1 > p.y1 + 0.02 * h && common(shirt, q) > 0.3 * area);
  }

  // ---- Measures of a skeleton, in pixels ------------------------------------------------------------------------

  /** Middle of shoulders and hips. */
  private middle(s: readonly Landmark[]): { x: number; y: number } {
    return { x: ((s[LS].x + s[RS].x + s[LH].x + s[RH].x) / 4) * this.W, y: ((s[LS].y + s[RS].y + s[LH].y + s[RH].y) / 4) * this.H };
  }

  private torso(s: readonly Landmark[]): number {
    const { W, H } = this;
    const long = Math.hypot(((s[LS].x + s[RS].x - s[LH].x - s[RH].x) / 2) * W, ((s[LS].y + s[RS].y - s[LH].y - s[RH].y) / 2) * H);
    return Math.max(1, long, 1.3 * Math.hypot((s[LS].x - s[RS].x) * W, (s[LS].y - s[RS].y) * H));
  }

  private isSame(a: readonly Landmark[], b: readonly Landmark[]): boolean {
    let sum = 0;
    for (const i of [LS, RS, LH, RH]) sum += Math.hypot((a[i].x - b[i].x) * this.W, (a[i].y - b[i].y) * this.H);
    return sum / 4 < SAME_SKELETON * Math.max(this.torso(a), this.torso(b));
  }

  /** The skeleton can be the person in this box. */
  private covers(s: readonly Landmark[], b: Box): boolean {
    const m = this.middle(s);
    const part = this.torso(s) / height(b);
    return m.x >= b.x0 && m.x <= b.x1 && m.y >= b.y0 && m.y <= b.y1 && Math.abs(m.x - (b.x0 + b.x1) / 2) < 0.3 * width(b) + 2 && part > 0.12 && part < 0.8;
  }

  /** Around the joints that are seen; around all of them when `few` or fewer are. */
  private extent(s: readonly Landmark[], minV: number, few: number): Box {
    let seen = 0;
    for (const l of s) if (l.v > minV) seen++;
    const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const l of s) {
      if (seen > few && !(l.v > minV)) continue;
      b.x0 = Math.min(b.x0, l.x * this.W);
      b.x1 = Math.max(b.x1, l.x * this.W);
      b.y0 = Math.min(b.y0, l.y * this.H);
      b.y1 = Math.max(b.y1, l.y * this.H);
    }
    return b;
  }

  /** About the box that the detector would give this skeleton. */
  private boxOf(s: readonly Landmark[]): Box {
    const b = this.extent(s, 0.3, 6);
    const h = height(b);
    return { x0: b.x0 - 0.05 * h, y0: b.y0 - 0.1 * h, x1: b.x1 + 0.05 * h, y1: b.y1 + 0.05 * h };
  }
}

// ---- How often ----------------------------------------------------------------------------------------------

/**
 * Milliseconds of work per picture, pose model and everything else included, that are allowed with the detector:
 * - every picture while that leaves 20 pictures a second: more would not be seen, and the phone gets warm;
 * - every second one while that leaves 8 a second. At 8 instead of 15 a second names are right 77 instead of 82 % of the time (simulated),
 *   and below that the tracker loses people who walk past;
 * - every third one while that leaves 6 a second. Below 6 a second the picture of a shot is too old, so the detector stops.
 */
export const STRONG_MS = 50;
export const GOOD_MS = 125;
export const SLOWEST_MS = 167;
/** To run more often again, the work has to fit this much better: no going back and forth. */
const ROOM = 0.85;
/** Runs of the detector before its time is judged, and the shortest time between two steps up (ms). */
const RUNS = 3;
const UP_AFTER_MS = 3000;
/** Off for this long, then a new try; twice as long after every failed one. */
const OFF_MS = 20_000;
const OFF_MAX_MS = 160_000;
/** On for this long: the phone has cooled down, the next pause is a short one again. */
const COOL_MS = 60_000;

/** 1, 2, 3 = the detector runs in every such picture, 0 = it does not run, and there are no crops either. */
export type Every = 0 | 1 | 2 | 3;

export class FinderPace {
  private rate: Every = 2;
  private count = 0;
  private runs = 0;
  private since = -Infinity;
  private offMs = OFF_MS;
  /** Smoothed: work without the finder per picture, one tile of the detector, crops per picture. */
  private base = 0;
  private detector = 0;
  private crop = 0;

  get every(): Every {
    return this.rate;
  }

  /** Once per picture, before it: does the detector run? `now` in ms. */
  next(now: number): boolean {
    if (this.since === -Infinity) this.since = now;
    if (this.rate === 0) {
      // A new try, when the pose model alone leaves room for it.
      if (now - this.since < this.offMs || this.base > ROOM * SLOWEST_MS) return false;
      this.offMs = Math.min(OFF_MAX_MS, 2 * this.offMs);
      this.detector = 0;
      this.crop = 0;
      this.change(3, now);
    }
    return this.count++ % this.rate === 0;
  }

  /** After the picture: milliseconds without the finder, of the detector for `tiles` tiles, and of the crop. */
  add(now: number, baseMs: number, detectorMs: number, tiles: number, cropMs: number): void {
    this.base = this.base > 0 ? this.base + 0.2 * (baseMs - this.base) : baseMs;
    if (this.rate === 0) return;
    this.crop += 0.2 * (cropMs - this.crop);
    if (tiles > 0) {
      const ms = detectorMs / tiles;
      this.detector = this.detector > 0 ? this.detector + 0.4 * (ms - this.detector) : ms;
      this.runs++;
    }
    if (this.runs < RUNS && this.cost(3) <= 2 * SLOWEST_MS) return;
    if (now - this.since >= COOL_MS) this.offMs = OFF_MS;
    const fits = this.best(1);
    if (slower(fits, this.rate)) this.change(fits, now);
    else if (now - this.since >= UP_AFTER_MS) {
      const faster = this.best(ROOM);
      if (slower(this.rate, faster)) this.change((this.rate - 1) as Every, now);
    }
  }

  /** Work per picture when the detector runs every n-th time. */
  private cost(n: number): number {
    return this.base + this.detector / n + this.crop;
  }

  private best(room: number): Every {
    if (this.cost(1) <= room * STRONG_MS) return 1;
    if (this.cost(2) <= room * GOOD_MS) return 2;
    return this.cost(3) <= room * SLOWEST_MS ? 3 : 0;
  }

  private change(to: Every, now: number): void {
    this.rate = to;
    this.since = now;
    this.runs = 0;
    this.count = 0;
  }
}

/** a runs less often than b. */
function slower(a: Every, b: Every): boolean {
  return (a === 0 ? 4 : a) > (b === 0 ? 4 : b);
}
