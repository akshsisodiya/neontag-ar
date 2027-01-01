// The naming rules of a PRIVATE place, the default (SPEC §5.5, docs/design/recognition.md): every opponent goes to the best fitting
// person in view. A player without a name cannot be hit, which is worse than a stranger who is named now and then. So nobody waits
// for a question or for movement, and the limits are low.
//
// - Fit = how much more likely this outfit distance is for the same person than for somebody else (log likelihood ratio).
// - The best pairs first: one name per person, one person per name. Two pictures in a row give or move a name.
// - What the user says counts more than any fit: pick() holds on this person, dismiss() keeps the name away from them.
//
// State advances once per new picture, so the behaviour does not depend on the render rate.

import type { IdentityCandidate, NameReason, PersonIdentity, Track, TrackFit } from '../types';
import { Clothes, OLD_SCALE, SeenClothes, nearest } from './clothes';
import { Spread } from './spread';
import { MIN_BODY_WIDTH, measurePlace, nearPlace, samePlace, sameScan, scanData, scannedClothes, wronglyTaught, type Place, type ScanData } from './trackPlace';

export interface BestFitOptions {
  /** fit = slope * (neutral - outfit distance), within minFit .. maxFit. Distances by the newer description are converted (clothes.ts). */
  neutral: number;
  slope: number;
  minFit: number;
  maxFit: number;
  /** Nobody gets a name below this fit. */
  floor: number;
  /** The same for the only opponent while nobody else has been in view for aloneMs: there is no stranger who could get the name. */
  aloneFloor: number;
  aloneMs: number;
  /** One opponent: the fit of a person who cannot be compared (no outfit seen yet, or no scan). */
  unread: number;
  /** Pictures in a row that give or move a name, and how much better somebody else has to fit to take it. */
  acquireAfter: number;
  switchLead: number;
  /** A name goes after this many pictures with a fit more than releaseMargin below the floor. */
  releaseAfter: number;
  releaseMargin: number;
  /** A new track where the name was lost (up to hereMs ago; distance in body widths, ratio of the sizes) fits better by `here`. */
  here: number;
  hereMs: number;
  hereDistance: number;
  hereSizeRatio: number;
  /** A new track gets this lead while the person who had the name is not detected: probably the same person. */
  back: number;
  /** A teammate needs this fit: a wrong one would swallow the shots at an enemy. */
  allyFloor: number;
  /** Two people at the same place are one person found twice, unless their outfits are farther apart than this. */
  apart: number;
  /** A name is sure with a full view of an outfit that fits at least this well, and better than any other player by sureLead. */
  sureAt: number;
  sureLead: number;
  /** Once sure, the fit may fall by this much, so that the nameplate does not flicker. */
  sureSlack: number;
}

/** Chosen on real pictures and in simulated matches (docs/design/recognition.md). */
export const DEFAULT_BEST_FIT: Readonly<BestFitOptions> = Object.freeze({
  ...OLD_SCALE,
  minFit: -6,
  maxFit: 9,
  floor: -1,
  aloneFloor: -3,
  aloneMs: 10_000,
  unread: -0.9,
  acquireAfter: 2,
  switchLead: 0.5,
  releaseAfter: 4,
  // Not the 1 of the design: distances of the histograms end at 1 = a fit of -1.7, so a name would never go.
  releaseMargin: 0.5,
  here: 1.5,
  hereMs: 2500,
  hereDistance: 1.5,
  hereSizeRatio: 1.7,
  back: 2,
  allyFloor: 0.8,
  apart: 0.5,
  sureAt: 0.8,
  sureLead: 0.5,
  sureSlack: 0.4,
});

/** Ranks above every fit. */
const PICKED = 100;
/** Ranks below every fit. */
const AWAY = -20;
const NEVER = Number.NEGATIVE_INFINITY;
const CONFIDENCE = { picked: 1, sure: 0.8, unsure: 0.4 };

interface Player {
  id: string;
  /** The scan as it came from the server, and made ready for comparing. */
  data: ScanData;
  scan: Clothes | null;
  ally: boolean;
  /** Without a connection right now: nobody can hit them, so they come after everybody else for new names. */
  away: boolean;
  /** Their outfit as this camera saw it in this light when the user picked them. Never leaves this phone. */
  look: Clothes | null;
  holder: Person | null;
  /** Where and when the last holder went out of sight. */
  lost: Place;
  lostAt: number;
}

interface Person extends Place {
  track: Track;
  clothes: SeenClothes;
  seenFrames: number;
  seenOutfits: number;
  newFrame: boolean;
  present: boolean;
  /** Outfit distance to each player who can be compared. */
  distances: Map<Player, number>;
  waiting: Player[];
  /** The outfit of these distances was a partial view. */
  partial: boolean;
  lock: Player | null;
  /** The fit of a name that was given without an outfit to compare. */
  blind: number;
  sure: boolean;
  /** Pictures in a row in which the lock fitted too badly. */
  bad: number;
  /** Found at the place of somebody who has a name. */
  double: boolean;
  /** The player this person is getting, and for how many pictures in a row. */
  winning: Player | null;
  wins: number;
  /** What the user said. */
  pick: Player | null;
  dismissed: Set<Player>;
}

interface Claim {
  p: Person;
  pl: Player;
  rank: number;
  here: boolean;
}

export class BestFit {
  private readonly opts: BestFitOptions;
  private players: Player[] = [];
  /** The only opponent who can be meant, if there is just one. */
  private only: Player | null = null;
  private people: Person[] = [];
  private readonly byTrack = new Map<number, Person>();
  private now = 0;
  /** When two different people were last in view together. */
  private crowdAt = NEVER;
  private readonly compare = new Spread<Person, Player>((p, pl) => nearest(pl.scan?.distance(p.clothes) ?? null, pl.look?.distance(p.clothes) ?? null));

  constructor(opts: Partial<BestFitOptions> = {}) {
    this.opts = { ...DEFAULT_BEST_FIT, ...opts };
  }

  update(tracks: readonly Track[], candidates: readonly IdentityCandidate[], now: number): void {
    this.now = now;
    this.compare.begin();
    this.syncPlayers(candidates);
    const picture = this.syncPeople(tracks);
    this.compare.drain(this.people);
    if (picture) this.assign();
    for (const p of this.people) this.publish(p);
  }

  reset(): void {
    this.forgetPeople();
    this.crowdAt = NEVER;
    this.players = [];
    this.only = null;
  }

  /** The people in view are new ones. What the user taught about the players stays. */
  forgetPeople(): void {
    this.people = [];
    this.byTrack.clear();
    for (const pl of this.players) {
      pl.holder = null;
      pl.lostAt = NEVER;
    }
  }

  // ---- What the user says -----------------------------------------------------------------------------------

  /** This person is `playerId`, whoever had the name before. Holds until the person is lost; their outfit is kept as a second reference. */
  pick(trackId: number, playerId: string): boolean {
    const p = this.byTrack.get(trackId);
    const pl = this.players.find((x) => x.id === playerId);
    if (!p || !pl) return false;
    const before = pl.holder;
    p.dismissed.delete(pl);
    if (p.lock && p.lock !== pl) {
      // What was known about that player's outfit made this person look like them: it would bring the wrong name back.
      p.lock.lostAt = NEVER;
      this.setLook(p.lock, null);
    }
    for (const other of this.players) if (other !== pl && !other.holder?.pick && wronglyTaught(other, p.clothes)) this.setLook(other, null);
    this.lock(p, pl, 0);
    p.pick = pl;
    p.sure = true;
    this.setLook(pl, null);
    this.keepLook(p);
    if (before && before !== p) this.publish(before);
    this.publish(p);
    return true;
  }

  /** This person is not `playerId`: the name does not come back to them until they are lost, or picked. */
  dismiss(trackId: number, playerId: string): void {
    const p = this.byTrack.get(trackId);
    const pl = this.players.find((x) => x.id === playerId);
    if (!p || !pl) return;
    p.dismissed.add(pl);
    if (p.lock !== pl) return;
    this.release(p);
    // It came from this person, or made them look like the player.
    this.setLook(pl, null);
    this.publish(p);
  }

  private keepLook(p: Person): void {
    const { descriptor, descriptorPartial, outfit } = p.track;
    if (!p.pick || p.pick.look || !descriptor || descriptorPartial) return;
    this.setLook(p.pick, new Clothes(descriptor.slice(), outfit));
  }

  private setLook(pl: Player, look: Clothes | null): void {
    if (look === pl.look) return;
    pl.look = look;
    this.measureTo(pl);
  }

  // ---- What the screens and the report ask --------------------------------------------------------------------

  /** The player this person has the name of, or else fits best. Null without players. */
  fit(trackId: number): TrackFit | null {
    const p = this.byTrack.get(trackId);
    if (!p) return null;
    const { lock } = p;
    if (lock) return { playerId: lock.id, fit: this.held(p, lock), sure: p.sure, reason: p.pick ? 'picked' : 'named' };
    let best: Player | null = null;
    let bestFit = NEVER;
    for (const pl of this.players) {
      const f = this.evidence(p, pl) ?? this.opts.minFit;
      // Somebody the user ruled out only when nobody else comes into question.
      const score = p.dismissed.has(pl) ? f - PICKED : f;
      if (best && score <= bestFit) continue;
      best = pl;
      bestFit = score;
    }
    if (!best) return null;
    return { playerId: best.id, fit: this.evidence(p, best) ?? this.opts.minFit, sure: false, reason: this.whyNot(p, best) };
  }

  private whyNot(p: Person, best: Player): NameReason {
    if (p.winning) return 'second_reading';
    if (p.dismissed.has(best)) return 'dismissed';
    if (p.double) return 'same_place';
    const f = this.evidence(p, best);
    if (f === null) return p.track.descriptor ? 'no_scan' : 'not_read';
    if (f < this.floorOf(best)) {
      // The one who would fit was ruled out.
      for (const pl of p.dismissed) if ((this.evidence(p, pl) ?? NEVER) >= this.floorOf(pl)) return 'dismissed';
      return 'too_far';
    }
    return best.holder ? 'better_elsewhere' : 'second_reading';
  }

  describe(trackId: number): PersonIdentity | null {
    const p = this.byTrack.get(trackId);
    if (!p) return null;
    const { neutral, slope, floor } = this.opts;
    const limit = this.only ? this.floorOf(this.only) : floor;
    return {
      playerId: p.lock?.id ?? null,
      sure: p.sure,
      reason: this.fit(trackId)?.reason ?? 'no_players',
      limit: neutral - limit / slope,
      distances: this.players.map((pl) => ({ playerId: pl.id, distance: p.distances.get(pl) ?? null })),
    };
  }

  // ---- Fit --------------------------------------------------------------------------------------------------

  /** By outfit alone; null = nothing to compare. */
  private outfitFit(p: Person, pl: Player): number | null {
    const d = p.distances.get(pl);
    if (d === undefined) return null;
    const { neutral, slope, minFit, maxFit } = this.opts;
    const f = Math.min(maxFit, Math.max(minFit, slope * (neutral - d)));
    // A part of the shirt says less.
    return p.track.descriptorPartial && f > 0 ? f / 2 : f;
  }

  /** The fit of a person without a name. A single opponent can be anybody who was not shown to be somebody else. */
  private evidence(p: Person, pl: Player): number | null {
    const f = this.outfitFit(p, pl);
    if (pl !== this.only) return f;
    return f === null ? this.opts.unread : p.track.descriptorPartial ? Math.max(f, this.opts.unread) : f;
  }

  private floorOf(pl: Player): number {
    const { allyFloor, floor, aloneFloor, aloneMs } = this.opts;
    if (pl.ally) return allyFloor;
    return pl === this.only && this.now - this.crowdAt >= aloneMs ? aloneFloor : floor;
  }

  /** Two poses found on one person are no company. */
  private isCrowd(): boolean {
    const { people } = this;
    for (let i = 1; i < people.length; i++) {
      if (people[i].track.stale) continue;
      for (let j = 0; j < i; j++) if (!people[j].track.stale && !this.isSamePerson(people[i], people[j])) return true;
    }
    return false;
  }

  /** The fit of a person who has the name. Only a full view of another outfit speaks against it. */
  private held(p: Person, pl: Player): number {
    const f = this.outfitFit(p, pl);
    if (f === null) return p.blind;
    return p.track.descriptorPartial ? Math.max(f, p.blind) : f;
  }

  /** Whether nothing seen speaks against the name. */
  private keeps(p: Person, pl: Player): boolean {
    const f = this.outfitFit(p, pl);
    return f === null || p.track.descriptorPartial || f >= this.floorOf(pl) - this.opts.releaseMargin;
  }

  /** Clearly more like a free teammate than an enemy with this fit, though not enough for the teammate's name: nobody's until the user says who. */
  private ratherAlly(p: Person, fit: number): boolean {
    for (const pl of this.players) {
      if (!pl.ally || p.dismissed.has(pl) || (pl.holder && pl.holder !== p)) continue;
      const f = this.outfitFit(p, pl) ?? NEVER;
      if (f >= this.opts.floor && f >= fit + this.opts.switchLead) return true;
    }
    return false;
  }

  /** There is a new outfit of this person. */
  private measure(p: Person): void {
    const { descriptor, descriptorPartial } = p.track;
    if (descriptor) {
      // A part of the shirt and the whole outfit are too different to go on with the earlier distances.
      this.compare.renew(p, this.players, p.lock, p.partial !== descriptorPartial);
      p.partial = descriptorPartial;
      return;
    }
    p.distances.clear();
    p.waiting.length = 0;
  }

  /** What this player is compared by has changed. */
  private measureTo(pl: Player): void {
    for (const p of this.people) if (p.track.descriptor) this.compare.measure(p, pl);
  }

  // ---- Who is who -------------------------------------------------------------------------------------------

  private assign(): void {
    const { opts } = this;
    if (this.only && this.isCrowd()) this.crowdAt = this.now;
    const claims = this.claims();
    const people = new Set<Person>();
    const taken = new Set<Player>();
    const winners: Claim[] = [];
    for (const p of this.people) p.double = false;
    for (const c of claims) {
      const { p, pl } = c;
      if (people.has(p) || taken.has(pl)) continue;
      if (p.lock !== pl && !c.here && this.isDuplicate(p, people)) {
        p.double = true;
        continue;
      }
      people.add(p);
      taken.add(pl);
      if (p.lock === pl) {
        p.winning = null;
        continue;
      }
      if (!p.newFrame) continue;
      p.wins = p.winning === pl ? p.wins + 1 : 1;
      p.winning = pl;
      if (p.wins >= (c.here ? 1 : opts.acquireAfter)) winners.push(c);
    }
    for (const p of this.people) {
      if (!p.newFrame) continue;
      if (!people.has(p)) p.winning = null;
      if (!p.lock || p.pick || this.keeps(p, p.lock)) p.bad = 0;
      else if (++p.bad >= opts.releaseAfter) this.release(p);
    }
    for (const { p, pl, here } of winners) this.lock(p, pl, here || pl !== this.only ? 0 : opts.unread);
    for (const p of this.people) p.sure = this.isSure(p);
  }

  /** Every pair that comes into question, best first. */
  private claims(): Claim[] {
    const { opts, now } = this;
    const out: Claim[] = [];
    for (const p of this.people) {
      const { track } = p;
      for (const pl of this.players) {
        if (p.dismissed.has(pl) || (p.pick && p.pick !== pl)) continue;
        if (p.lock === pl) {
          const held = this.held(p, pl);
          if (p.pick && !track.stale) out.push({ p, pl, rank: PICKED, here: false });
          // A name without evidence has no lead over somebody who fits.
          else if (p.pick || this.keeps(p, pl)) out.push({ p, pl, rank: held + (p.distances.has(pl) ? opts.switchLead : 0), here: false });
          continue;
        }
        if (track.stale) continue;
        const { holder } = pl;
        // The person who had the name is not detected right now and this one is new: probably the same person.
        const back = !!holder?.track.stale && track.firstSeen > holder.track.lastSeen;
        const here = back ? this.near(p, holder) : !holder && track.firstSeen > pl.lostAt && now - pl.lostAt <= opts.hereMs && this.near(p, pl.lost);
        const evidence = this.evidence(p, pl);
        if (evidence === null && !here) continue;
        const fit = (evidence ?? 0) + (here ? opts.here : 0);
        if (fit < this.floorOf(pl) || (!pl.ally && p.pick !== pl && this.ratherAlly(p, fit))) continue;
        out.push({ p, pl, rank: fit + (back ? opts.back : 0) + (pl.away ? AWAY : 0), here });
      }
    }
    return out.sort((a, b) => b.rank - a.rank || Number(b.p.lock === b.pl) - Number(a.p.lock === a.pl));
  }

  private near(p: Person, from: Place): boolean {
    return nearPlace(p, from, this.opts.hereDistance, this.opts.hereSizeRatio);
  }

  /** A second pose found on somebody who has a name already. */
  private isDuplicate(p: Person, named: ReadonlySet<Person>): boolean {
    for (const q of named) if (!q.track.stale && this.isSamePerson(p, q)) return true;
    return false;
  }

  /** Two players who stand in line are at the same place too, but show different outfits. */
  private isSamePerson(p: Person, q: Person): boolean {
    if (!samePlace(p, q)) return false;
    const { track: a } = p;
    const { track: b } = q;
    return a.descriptorPartial || b.descriptorPartial || (p.clothes.distanceTo(q.clothes) ?? 0) <= this.opts.apart;
  }

  private isSure(p: Person): boolean {
    const { lock } = p;
    if (!lock) return false;
    if (p.pick) return true;
    const f = this.outfitFit(p, lock);
    // The outfit of a track is remembered, so this only happens before the first full view.
    if (f === null || p.track.descriptorPartial) return false;
    const slack = p.sure ? this.opts.sureSlack : 0;
    if (f < this.opts.sureAt - slack) return false;
    for (const pl of this.players) if (pl !== lock && (this.outfitFit(p, pl) ?? NEVER) > f - this.opts.sureLead + slack) return false;
    return true;
  }

  private lock(p: Person, pl: Player, blind: number): void {
    if (pl.holder && pl.holder !== p) this.unlock(pl.holder);
    if (p.lock && p.lock !== pl) this.unlock(p);
    p.lock = pl;
    p.blind = blind;
    p.bad = 0;
    p.winning = null;
    p.wins = 0;
    pl.holder = p;
  }

  private unlock(p: Person): void {
    if (p.lock) p.lock.holder = null;
    p.lock = null;
    p.pick = null;
    p.sure = false;
    p.bad = 0;
  }

  /** The name was wrong here: nobody takes it over for standing in this place. */
  private release(p: Person): void {
    if (p.lock) p.lock.lostAt = NEVER;
    this.unlock(p);
  }

  private publish(p: Person): void {
    const { track } = p;
    const playerId = p.lock?.id ?? null;
    const confidence = !p.lock ? 0 : p.pick ? CONFIDENCE.picked : p.sure ? CONFIDENCE.sure : CONFIDENCE.unsure;
    if (track.identity.playerId !== playerId || track.identity.confidence !== confidence) track.identity = { playerId, confidence, sure: !p.lock || p.sure || p.pick !== null };
  }

  // ---- Bookkeeping ------------------------------------------------------------------------------------------

  /** Players join, leave, or scan again (which voids everything known about them). */
  private syncPlayers(candidates: readonly IdentityCandidate[]): void {
    let same = candidates.length === this.players.length;
    for (let i = 0; same && i < candidates.length; i++) {
      const c = candidates[i];
      const pl = this.players[i];
      same = c.playerId === pl.id && c.signature === pl.data.signature && (c.outfit ?? null) === pl.data.outfit && (c.ally === true) === pl.ally && (c.away === true) === pl.away;
    }
    if (same) return;
    const next: Player[] = [];
    const scanned: Player[] = [];
    for (const c of candidates) {
      if (!c || typeof c.playerId !== 'string' || next.some((pl) => pl.id === c.playerId)) continue;
      const data = scanData(c);
      let pl = this.players.find((x) => x.id === c.playerId);
      if (!pl) {
        pl = { id: c.playerId, data, scan: scannedClothes(data), ally: false, away: false, look: null, holder: null, lost: { x: 0, y: 0, w: 0 }, lostAt: NEVER };
        scanned.push(pl);
      } else if (!sameScan(pl.data, data)) {
        this.forgetPlayer(pl);
        pl.look = null;
        pl.scan = scannedClothes(data);
        scanned.push(pl);
      }
      // Every room snapshot brings a new, equal array: keep the latest so the check above stays cheap.
      pl.data = data;
      pl.ally = c.ally === true;
      pl.away = c.away === true;
      next.push(pl);
    }
    for (const pl of this.players) if (!next.includes(pl)) this.forgetPlayer(pl);
    this.players = next;
    const here = next.filter((pl) => !pl.away);
    this.only = here.length === 1 ? here[0] : next.length === 1 ? next[0] : null;
    for (const pl of scanned) this.measureTo(pl);
  }

  private forgetPlayer(pl: Player): void {
    if (pl.holder) this.release(pl.holder);
    pl.lostAt = NEVER;
    for (const p of this.people) {
      this.compare.forget(p, pl);
      p.dismissed.delete(pl);
      if (p.winning === pl) p.winning = null;
    }
  }

  /** True when there is a new picture with somebody in it. */
  private syncPeople(tracks: readonly Track[]): boolean {
    for (const p of this.people) p.present = false;
    let picture = false;
    for (const t of tracks) {
      let p = this.byTrack.get(t.id);
      if (!p) this.byTrack.set(t.id, (p = newPerson(t)));
      p.track = t;
      p.present = true;
      p.newFrame = p.seenFrames !== t.matchedFrames;
      p.seenFrames = t.matchedFrames;
      if (p.newFrame) {
        picture = true;
        measurePlace(t.landmarks, p);
      }
      if (p.seenOutfits === t.descriptorSeq) continue;
      p.seenOutfits = t.descriptorSeq;
      p.clothes.set(t.descriptor, t.outfit);
      this.measure(p);
      this.keepLook(p);
    }
    if (this.byTrack.size > tracks.length) {
      for (const [id, p] of this.byTrack) {
        if (p.present) continue;
        this.byTrack.delete(id);
        const pl = p.lock;
        if (!pl) continue;
        this.unlock(p);
        pl.lost = { x: p.x, y: p.y, w: p.w };
        pl.lostAt = p.track.lastSeen;
      }
    }
    this.people.length = 0;
    for (const t of tracks) this.people.push(this.byTrack.get(t.id) as Person);
    return picture;
  }
}

function newPerson(track: Track): Person {
  return {
    track,
    clothes: new SeenClothes(),
    x: 0,
    y: 0,
    w: MIN_BODY_WIDTH,
    seenFrames: -1,
    seenOutfits: 0,
    newFrame: false,
    present: true,
    distances: new Map(),
    waiting: [],
    partial: false,
    lock: null,
    blind: 0,
    sure: false,
    bad: 0,
    double: false,
    winning: null,
    wins: 0,
    pick: null,
    dismissed: new Set(),
  };
}
