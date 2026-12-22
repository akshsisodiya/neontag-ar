// Decides which player each visible person (track) is, from outfit colour descriptors (SPEC §5.5, ADR-0036).
//
// - A name is a LOCK between one player and one track: a player labels at most one person and vice versa.
// - A lock needs evidence: several consecutive outfit readings that match the player clearly better than any other
//   player, on a person who matches clearly better than anybody else in view. When in doubt, nobody is named.
// - Seeing no outfit (the camera shows the face) is not evidence against a lock. A full view of a different outfit is.
// - A person lost for a moment hands the lock to a new track at the same place (carried).
// - Without anything to compare, only a person who is alone in view is assumed to be the opponent (assumed).
//
// State advances once per NEW detection of a track, so the behaviour does not depend on the render rate.

import type { IdentityCandidate, IdentityResolverApi, Landmark, Track } from '../types';
import { LM } from '../types';
import { descriptorDistance, isDescriptor } from './descriptor';

export interface IdentityOptions {
  /** Largest outfit distance that can name a person; and with one opponent and no bystanders around. */
  accept: number;
  acceptAlone: number;
  /** A named person keeps the name up to this distance (full outfit views only). */
  keepDistance: number;
  /** Required lead over the next best player and over the next best person. */
  lead: number;
  /** An outfit not seen for this many detections is outdated: it no longer blocks somebody who fits (nearly) as well. */
  outdatedAfter: number;
  /** How much worse than that outdated reading the other person may fit (the same person varies by about this much). */
  outdatedTolerance: number;
  /** Consecutive winning readings to name a person / to take a name from a person identified by outfit. */
  acquireAfter: number;
  takeOverAfter: number;
  /** Consecutive contradicting full views that drop a name: identified by outfit / carried or assumed. */
  releaseAfter: number;
  releaseWeakAfter: number;
  /** Carry-over: max time without the person (ms), distance in body widths and size ratio. */
  carryMs: number;
  carryDistance: number;
  carrySizeRatio: number;
  /** "Bystanders around" lasts this long after more people than opponents were in view (ms). */
  crowdedMs: number;
  /** Several opponents: the only unscanned one can be assumed only for a person farther than this from all others. */
  mismatchDistance: number;
  /** Full outfit views under a lock before the outfit of an unscanned player is learned; forgotten after (ms) unseen. */
  learnAfter: number;
  forgetMs: number;
  carriedConfidence: number;
  assumedConfidence: number;
  minConfidence: number;
}

export const DEFAULT_IDENTITY_OPTIONS: Readonly<IdentityOptions> = Object.freeze({
  accept: 0.5,
  acceptAlone: 0.6,
  keepDistance: 0.7,
  lead: 0.05,
  outdatedAfter: 10,
  outdatedTolerance: 0.15,
  acquireAfter: 3,
  takeOverAfter: 6,
  releaseAfter: 4,
  releaseWeakAfter: 2,
  carryMs: 1500,
  carryDistance: 1.5,
  carrySizeRatio: 1.6,
  crowdedMs: 10_000,
  mismatchDistance: 0.65,
  learnAfter: 10,
  forgetMs: 10_000,
  carriedConfidence: 0.5,
  assumedConfidence: 0.4,
  minConfidence: 0.3,
});

/** The app is landscape-only (ADR-0033): normalized y × this is in the same unit as normalized x. */
const Y_TO_X = 9 / 16;
const MIN_BODY_WIDTH = 0.03;
/** Two tracks closer than this (in body widths) are duplicate poses of one person. */
const DUPLICATE_DISTANCE = 0.5;

/** How a lock came about: matched by outfit, handed over from a lost track, or assumed without any comparison. */
type LockKind = 'outfit' | 'carried' | 'assumed';

interface Place {
  x: number;
  y: number;
  /** Body (shoulder) width. */
  w: number;
}

interface Player {
  id: string;
  /** The outfit scan, or null. */
  scan: number[] | null;
  /** Outfit of an unscanned player, learned from the person assumed to be them (never leaves this phone). */
  learned: number[] | null;
  holder: Person | null;
  /** Last time (ms) somebody held the name. */
  heldAt: number;
  /** Where the last holder was when their track disappeared; valid while lostAt is finite. */
  lost: Place;
  lostAt: number;
}

interface Person extends Place {
  track: Track;
  lock: Player | null;
  kind: LockKind;
  /** track.matchedFrames / track.descriptorSeq already processed. */
  seenFrames: number;
  seenOutfits: number;
  newFrame: boolean;
  newOutfit: boolean;
  /** Detections since the last outfit reading. */
  outfitAge: number;
  /** Outfit distance to each player (only players with a known outfit). */
  distances: Map<Player, number>;
  /** Players this person was shown not to be: only an outfit match can name them so again. */
  rejected: Set<Player>;
  /** Consecutive full outfit views that contradict the lock. */
  contradictions: number;
  /** The player this person is winning, and for how many consecutive readings. */
  winning: Player | null;
  wins: number;
  /** Consecutive detections in which this person could be assumed to be the opponent. */
  alone: number;
  /** Full outfit views since the lock was made. */
  lockedViews: number;
  present: boolean;
}

export class IdentityResolver implements IdentityResolverApi {
  private readonly opts: IdentityOptions;
  private players: Player[] = [];
  /** People in view, in track order. */
  private people: Person[] = [];
  private readonly byTrack = new Map<number, Person>();
  private crowdedUntil = Number.NEGATIVE_INFINITY;

  constructor(opts: Partial<IdentityOptions> = {}) {
    this.opts = { ...DEFAULT_IDENTITY_OPTIONS, ...opts };
  }

  /** Assigns `track.identity` for every track (mutates the tracks). `now` is on the clock of track.lastSeen. */
  update(tracks: Track[], candidates: IdentityCandidate[], now: number): void {
    this.syncPlayers(candidates, now);
    this.syncPeople(tracks);
    const { players, people } = this;
    if (this.countPeople() > players.length) this.crowdedUntil = now + this.opts.crowdedMs;
    const crowded = now < this.crowdedUntil;
    const accept = crowded || players.length > 1 ? this.opts.accept : this.opts.acceptAlone;

    this.forgetLearned(now);
    for (const p of people) if (p.newOutfit) this.measure(p);
    for (const p of people) if (p.newOutfit) this.checkLock(p, accept);
    if (crowded) this.dropAssumptions();
    for (const p of people) if (p.newOutfit) this.compete(p, accept);
    for (const pl of players) this.carryOver(pl, now);
    this.assume(crowded);
    for (const p of people) if (p.newOutfit) this.learn(p);
    for (const p of people) this.publish(p);
  }

  reset(): void {
    this.players = [];
    this.people = [];
    this.byTrack.clear();
    this.crowdedUntil = Number.NEGATIVE_INFINITY;
  }

  // ---- Bookkeeping ------------------------------------------------------------------------------------------

  /** Players join, leave, or re-scan (which voids everything concluded from the old outfit). */
  private syncPlayers(candidates: readonly IdentityCandidate[], now: number): void {
    let same = candidates.length === this.players.length;
    for (let i = 0; same && i < candidates.length; i++) {
      same = candidates[i].playerId === this.players[i].id && candidates[i].signature === this.players[i].scan;
    }
    if (same) return;
    const next: Player[] = [];
    for (const c of candidates) {
      if (!c || typeof c.playerId !== 'string' || next.some((pl) => pl.id === c.playerId)) continue;
      const scan = isDescriptor(c.signature) ? c.signature : null;
      let pl = this.players.find((p) => p.id === c.playerId);
      if (!pl) {
        pl = { id: c.playerId, scan, learned: null, holder: null, heldAt: now, lost: { x: 0, y: 0, w: 0 }, lostAt: Number.NEGATIVE_INFINITY };
      } else if (!sameOutfit(pl.scan, scan)) {
        this.forgetPlayer(pl);
        pl.learned = null;
      }
      // Every room snapshot brings a new, equal array: keep the latest so the check above stays cheap.
      pl.scan = scan;
      next.push(pl);
    }
    for (const pl of this.players) if (!next.includes(pl)) this.forgetPlayer(pl);
    this.players = next;
  }

  private forgetPlayer(pl: Player): void {
    if (pl.holder) unlock(pl.holder);
    pl.lostAt = Number.NEGATIVE_INFINITY;
    for (const p of this.people) {
      p.distances.delete(pl);
      p.rejected.delete(pl);
      if (p.winning === pl) {
        p.winning = null;
        p.wins = 0;
      }
      // Compare the outfit already seen with the new scan at once.
      p.seenOutfits = -1;
    }
  }

  private syncPeople(tracks: readonly Track[]): void {
    for (const p of this.people) p.present = false;
    let write = 0;
    const old = this.people.length;
    for (const t of tracks) {
      let p = this.byTrack.get(t.id);
      if (!p) {
        p = newPerson(t);
        this.byTrack.set(t.id, p);
      }
      p.present = true;
      p.track = t;
      p.newFrame = p.seenFrames !== t.matchedFrames;
      p.newOutfit = t.descriptor !== null && p.seenOutfits !== t.descriptorSeq;
      p.seenFrames = t.matchedFrames;
      p.seenOutfits = t.descriptorSeq;
      if (p.newFrame) measurePlace(t.landmarks, p);
      if (p.newOutfit) p.outfitAge = 0;
      else if (p.newFrame) p.outfitAge++;
    }
    if (this.byTrack.size > tracks.length) {
      for (const [id, p] of this.byTrack) {
        if (p.present) continue;
        this.byTrack.delete(id);
        const pl = p.lock;
        if (!pl) continue;
        if (p.kind !== 'assumed') {
          pl.lost.x = p.x;
          pl.lost.y = p.y;
          pl.lost.w = p.w;
          pl.lostAt = p.track.lastSeen;
        }
        unlock(p);
      }
    }
    for (const t of tracks) this.people[write++] = this.byTrack.get(t.id) as Person;
    if (write < old) this.people.length = write;
  }

  /** People in view right now, counting duplicate poses of one person once. */
  private countPeople(): number {
    const { people } = this;
    let n = 0;
    for (let i = 0; i < people.length; i++) {
      if (people[i].track.stale) continue;
      let duplicate = false;
      for (let j = 0; j < i && !duplicate; j++) duplicate = !people[j].track.stale && samePlace(people[i], people[j]);
      if (!duplicate) n++;
    }
    return n;
  }

  private forgetLearned(now: number): void {
    for (const pl of this.players) {
      if (pl.holder) pl.heldAt = now;
      else if (pl.learned && now - pl.heldAt > this.opts.forgetMs) {
        this.forgetPlayer(pl);
        pl.learned = null;
      }
    }
  }

  // ---- Rules ------------------------------------------------------------------------------------------------

  private measure(p: Person): void {
    for (const pl of this.players) {
      const d = descriptorDistance(pl.scan ?? pl.learned, p.track.descriptor);
      if (d === null) p.distances.delete(pl);
      else p.distances.set(pl, d);
    }
  }

  /** Only a full view of a clearly different outfit speaks against a name; one that fits confirms it. */
  private checkLock(p: Person, accept: number): void {
    const d = p.lock ? p.distances.get(p.lock) : undefined;
    if (!p.lock || d === undefined) return;
    if (d <= this.opts.keepDistance) {
      p.contradictions = 0;
      if (d <= accept) p.kind = 'outfit';
      return;
    }
    if (p.track.descriptorPartial) return;
    p.contradictions++;
    if (p.contradictions >= (p.kind === 'outfit' ? this.opts.releaseAfter : this.opts.releaseWeakAfter)) {
      p.rejected.add(p.lock);
      unlock(p);
    }
  }

  /** With bystanders around, a face without an outfit is no longer good enough for a scanned opponent. */
  private dropAssumptions(): void {
    for (const p of this.people) if (p.lock?.scan && p.kind === 'assumed') unlock(p);
  }

  private compete(p: Person, accept: number): void {
    const winner = p.track.stale ? null : this.clearWinner(p, accept);
    if (!winner) {
      p.winning = null;
      p.wins = 0;
      return;
    }
    if (p.winning === winner) p.wins++;
    else {
      p.winning = winner;
      p.wins = 1;
    }
    const contested = p.lock !== null || winner.holder?.kind === 'outfit';
    if (p.wins >= (contested ? this.opts.takeOverAfter : this.opts.acquireAfter)) lock(p, winner, 'outfit');
  }

  /** The player this person matches, if there is no doubt about it (and it is not already their name). */
  private clearWinner(p: Person, accept: number): Player | null {
    const { lead } = this.opts;
    let best: Player | null = null;
    let bestD = accept;
    for (const pl of this.players) {
      const d = p.distances.get(pl);
      if (d === undefined || d > bestD) continue;
      // Already identified on somebody who fits clearly better.
      const { holder } = pl;
      if (holder && heldByOther(pl, p)) {
        const tolerance = holder.outfitAge >= this.opts.outdatedAfter ? this.opts.outdatedTolerance : lead;
        if ((holder.distances.get(pl) ?? 0) + tolerance < d) continue;
      }
      best = pl;
      bestD = d;
    }
    if (!best || best === p.lock) return null;
    // A holder who is briefly out of view keeps the name (they may be back in the next frame).
    if (heldByOther(best, p) && best.holder?.track.stale) return null;
    for (const pl of this.players) {
      if (pl === best || heldByOther(pl, p)) continue;
      if ((p.distances.get(pl) ?? 1) < bestD + lead) return null;
    }
    for (const q of this.people) {
      if (q === p || q.track.stale || q.outfitAge >= this.opts.outdatedAfter || samePlace(p, q)) continue;
      if (q.lock && q.lock !== best && q.kind === 'outfit') continue;
      if ((q.distances.get(best) ?? 1) < bestD + lead) return null;
    }
    return best;
  }

  /**
   * The detector sometimes drops a person for a moment (fast pans, close-ups) and the tracker starts a new track.
   * If it shows no full outfit, it takes the name of the person lost at that place, unless it is unclear who it is:
   * the track must be by far the nearest for this player, and this player by far the nearest for the track.
   */
  private carryOver(pl: Player, now: number): void {
    let heir: Person | null = null;
    let best = Number.POSITIVE_INFINITY;
    let second = Number.POSITIVE_INFINITY;
    for (const p of this.people) {
      const d = this.heirDistance(pl, p, now);
      if (d < best) {
        second = best;
        best = d;
        heir = p;
      } else if (d < second) second = d;
    }
    if (!heir || !clearlyNearer(best, second)) return;
    for (const other of this.players) {
      if (other !== pl && !clearlyNearer(best, this.heirDistance(other, heir, now))) return;
    }
    lock(heir, pl, 'carried');
  }

  /** How far (body widths) this new track is from where the player was lost; Infinity when it cannot be them. */
  private heirDistance(pl: Player, p: Person, now: number): number {
    const { carryMs, carryDistance, carrySizeRatio } = this.opts;
    const none = Number.POSITIVE_INFINITY;
    const old = pl.holder;
    if (old && (!old.track.stale || old.kind === 'assumed')) return none;
    const from: Place = old ?? pl.lost;
    const at = old ? old.track.lastSeen : pl.lostAt;
    const { track } = p;
    // A new track shows up a little after it was born (Tracker confirmation), hence the margin.
    if (now - at > carryMs + 500 || p === old || p.lock || track.stale || p.rejected.has(pl)) return none;
    if (track.descriptor && !track.descriptorPartial) return none;
    if (track.firstSeen <= at || track.firstSeen - at > carryMs) return none;
    const big = Math.max(p.w, from.w);
    if (big > carrySizeRatio * Math.min(p.w, from.w)) return none;
    const d = Math.hypot(p.x - from.x, p.y - from.y) / big;
    return d <= carryDistance ? d : none;
  }

  /** Nothing to compare with: only a person alone in view can be the opponent. */
  private assume(crowded: boolean): void {
    const single = this.players.length === 1;
    let target: Player | null = null;
    let unknown = 0;
    for (const pl of this.players) {
      if (pl.scan || pl.learned) continue;
      target = pl;
      unknown++;
    }
    if (single) target = this.players[0];
    else if (unknown !== 1) target = null;

    let free: Person | null = null;
    let freeCount = 0;
    for (const p of this.people) {
      if (p.lock) continue;
      free = p;
      freeCount++;
    }
    let eligible: Person | null = null;
    if (target && !target.holder && free && freeCount === 1 && !free.track.stale && !free.rejected.has(target)) {
      const { descriptor, descriptorPartial } = free.track;
      let ok: boolean;
      // One opponent, outfit known: only while no outfit has been seen (it would decide), and nobody else is around.
      if (single && (target.scan || target.learned)) ok = !crowded && !descriptor;
      else if (single) ok = true;
      // Several opponents, one of them not scanned: this person must clearly be none of the others.
      else ok = !crowded && !!descriptor && !descriptorPartial && this.matchesNobody(free, target);
      if (ok) eligible = free;
    }
    for (const p of this.people) if (p !== eligible) p.alone = 0;
    if (target && eligible?.newFrame && ++eligible.alone >= this.opts.acquireAfter) lock(eligible, target, 'assumed');
  }

  private matchesNobody(p: Person, except: Player): boolean {
    for (const pl of this.players) {
      if (pl !== except && (p.distances.get(pl) ?? 0) <= this.opts.mismatchDistance) return false;
    }
    return true;
  }

  /** Remembers the outfit of an unscanned player, so that they are recognised again among other people. */
  private learn(p: Person): void {
    const pl = p.lock;
    if (!pl || pl.scan || pl.learned || !p.track.descriptor || p.track.descriptorPartial) return;
    if (++p.lockedViews < this.opts.learnAfter) return;
    pl.learned = p.track.descriptor.slice();
    p.kind = 'outfit';
    p.distances.set(pl, 0);
    for (const q of this.people) if (q !== p) q.seenOutfits = -1;
  }

  private publish(p: Person): void {
    const { track, lock: pl } = p;
    let confidence = 0;
    if (pl) {
      const d = p.distances.get(pl);
      if (p.kind === 'assumed') confidence = this.opts.assumedConfidence;
      else if (p.kind === 'carried' || d === undefined) confidence = this.opts.carriedConfidence;
      else confidence = Math.max(this.opts.minConfidence, 1 - d);
    }
    const playerId = pl ? pl.id : null;
    if (track.identity.playerId !== playerId || track.identity.confidence !== confidence) track.identity = { playerId, confidence };
  }
}

function newPerson(track: Track): Person {
  return {
    track,
    x: 0,
    y: 0,
    w: MIN_BODY_WIDTH,
    lock: null,
    kind: 'outfit',
    seenFrames: -1,
    seenOutfits: -1,
    newFrame: false,
    newOutfit: false,
    outfitAge: 0,
    distances: new Map(),
    rejected: new Set(),
    contradictions: 0,
    winning: null,
    wins: 0,
    alone: 0,
    lockedViews: 0,
    present: true,
  };
}

function lock(p: Person, pl: Player, kind: LockKind): void {
  if (pl.holder) unlock(pl.holder);
  unlock(p);
  p.lock = pl;
  p.kind = kind;
  pl.holder = p;
  pl.lostAt = Number.NEGATIVE_INFINITY;
}

function unlock(p: Person): void {
  if (p.lock) p.lock.holder = null;
  p.lock = null;
  p.contradictions = 0;
  p.winning = null;
  p.wins = 0;
  p.alone = 0;
  p.lockedViews = 0;
}

/** At most half as far; false when both are practically the same distance away. */
function clearlyNearer(d: number, other: number): boolean {
  return other === Number.POSITIVE_INFINITY || (d < 0.5 * other && other - d > 0.25);
}

/** Identified by outfit on somebody else. */
function heldByOther(pl: Player, p: Person): boolean {
  return pl.holder !== null && pl.holder !== p && pl.holder.kind === 'outfit';
}

function samePlace(a: Place, b: Place): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= DUPLICATE_DISTANCE * Math.max(a.w, b.w);
}

function measurePlace(lms: readonly Landmark[], out: Place): void {
  const ls = lms[LM.LEFT_SHOULDER];
  const rs = lms[LM.RIGHT_SHOULDER];
  if (!ls || !rs) return;
  out.x = (ls.x + rs.x) / 2;
  out.y = ((ls.y + rs.y) / 2) * Y_TO_X;
  out.w = Math.max(MIN_BODY_WIDTH, Math.hypot(ls.x - rs.x, (ls.y - rs.y) * Y_TO_X));
}

function sameOutfit(a: readonly number[] | null, b: readonly number[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
