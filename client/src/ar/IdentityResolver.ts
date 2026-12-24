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
//
// That is all in a PRIVATE place. In a PUBLIC place (docs/design/player-identity.md) strangers are around, and a lock only makes
// a CANDIDATE. The name is published after a confirmation: the person moves like that player's phone (MovementSource), or the
// user tapped. Nobody is assumed to be the opponent for being alone in view: that person can only be suggested for a tap, or be
// confirmed by clearer movement. Without movement data everything else keeps working.

import type { Place as RoomPlace } from '../../../shared/constants';
import type { IdentityCandidate, IdentityResolverApi, Landmark, Track } from '../types';
import { LM } from '../types';
import { descriptorDistance, isDescriptor } from './descriptor';
import type { MovementSource } from './movement';
import { measurePose } from './poseGeometry';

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
  /** Public place: the name may be wrong, so learn only from one that lasted this long (ms), and forget soon after it is gone. */
  learnPublicMs: number;
  forgetPublicMs: number;
  carriedConfidence: number;
  assumedConfidence: number;
  minConfidence: number;
  /** Public place, movement evidence (log likelihood ratio): enough to confirm a candidate; and one without outfit evidence. */
  confirmAt: number;
  confirmLooseAt: number;
  /** The first limit holds for this outfit distance and rises / falls by this much per unit of distance, down to the best one. */
  usualDistance: number;
  bestDistance: number;
  outfitWeight: number;
  /** Required lead over the same player's evidence on other people and over other players' evidence on this person. */
  confirmLead: number;
  /**
   * A name confirmed by movement goes when the evidence falls to this. The person stays a candidate (the movement data may be
   * useless), but no longer keeps the player from somebody else.
   */
  contradictAt: number;
  /** Somebody else in view who fits this much better takes the name away. */
  elsewhereLead: number;
  /**
   * Two people nearer than this side by side (in body sizes of the larger one) may have been mixed up: when one of them is not
   * detected / when both are. "Not detected" = for longer than hiddenMs and in this many pictures in a row: the detector misses
   * single pictures all the time. When nobody at all is detected there are no pictures to count: hiddenBothMs.
   */
  crossDistance: number;
  hiddenMs: number;
  hiddenPictures: number;
  hiddenBothMs: number;
  overlapDistance: number;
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
  learnPublicMs: 5000,
  forgetPublicMs: 2000,
  carriedConfidence: 0.5,
  assumedConfidence: 0.4,
  minConfidence: 0.3,
  confirmAt: 5,
  confirmLooseAt: 6.5,
  usualDistance: 0.35,
  bestDistance: 0.2,
  outfitWeight: 6,
  confirmLead: 1,
  contradictAt: -0.5,
  elsewhereLead: 2,
  crossDistance: 0.8,
  hiddenMs: 150,
  hiddenPictures: 2,
  hiddenBothMs: 400,
  overlapDistance: 0.35,
});

/** The app is landscape-only (ADR-0033): normalized y × this is in the same unit as normalized x. */
const Y_TO_X = 9 / 16;
const MIN_BODY_WIDTH = 0.03;
/** Two tracks closer than this (in body widths) are duplicate poses of one person. */
const DUPLICATE_DISTANCE = 0.5;

/** How a lock came about: matched by outfit, handed over from a lost track, or assumed without any comparison. */
type LockKind = 'outfit' | 'carried' | 'assumed';
/** Public place: what turned a candidate into a name. */
export type Confirmation = 'movement' | 'tap';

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
  /** Public place: the confirmation of the lost holder, for the track on which they come back. */
  lostConfirmed: Confirmation | null;
  lostTrack: number;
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
  /** Public place only, all of these. A lock without a confirmation is a candidate. */
  confirmed: Confirmation | null;
  confirmedAt: number;
  /** Pictures in a row without this person, while others were seen. */
  missed: number;
  /** The player without a scan who is suggested for this person, so that the question does not jump between names. */
  suggested: Player | null;
  /** The player whose name somebody else got by tap, although this person fits the scan at least as well; for how many readings. */
  rivalOf: Player | null;
  rivalFor: number;
  /** The user said that this is not them. */
  dismissed: Set<Player>;
  /** The movement says so. */
  contradicted: Set<Player>;
  /** For people with a lower track number: how far they were (body sizes) when both were last seen, and who was met and not left yet. */
  gaps: Map<Person, number>;
  met: Set<Person>;
  /** Middle of the shoulders and body size, which stays the same when the person turns sideways. */
  midX: number;
  size: number;
}

export class IdentityResolver implements IdentityResolverApi {
  private readonly opts: IdentityOptions;
  private players: Player[] = [];
  /** People in view, in track order. */
  private people: Person[] = [];
  private readonly byTrack = new Map<number, Person>();
  private crowdedUntil = Number.NEGATIVE_INFINITY;
  private isPublic = false;
  private movement: MovementSource | null = null;
  private accept = 0;
  private now = 0;

  constructor(opts: Partial<IdentityOptions> = {}) {
    this.opts = { ...DEFAULT_IDENTITY_OPTIONS, ...opts };
  }

  /** Assigns `track.identity` for every track (mutates the tracks). `now` is on the clock of track.lastSeen. */
  update(tracks: Track[], candidates: IdentityCandidate[], now: number): void {
    this.now = now;
    this.syncPlayers(candidates, now);
    this.syncPeople(tracks);
    const { players, people } = this;
    if (this.countPeople() > players.length) this.crowdedUntil = now + this.opts.crowdedMs;
    const crowded = now < this.crowdedUntil;
    const accept = crowded || players.length > 1 ? this.opts.accept : this.opts.acceptAlone;
    this.accept = accept;

    this.forgetLearned(now);
    for (const p of people) if (p.newOutfit) this.measure(p);
    for (const p of people) if (p.newOutfit) this.checkLock(p, accept);
    if (this.isPublic) this.checkMovement(now);
    if (crowded) this.dropAssumptions();
    for (const p of people) if (p.newOutfit) this.compete(p, accept);
    for (const pl of players) this.carryOver(pl, now);
    if (this.isPublic) {
      for (const p of people) if (p.newOutfit) this.checkRival(p);
      this.confirmByMovement();
    }
    else this.assume(crowded);
    for (const p of people) if (p.newOutfit) this.learn(p);
    for (const p of people) this.publish(p);
  }

  reset(): void {
    if (this.movement) for (const p of this.people) this.movement.known(p.track.id, null);
    this.players = [];
    this.people = [];
    this.byTrack.clear();
    this.crowdedUntil = Number.NEGATIVE_INFINITY;
  }

  // ---- Public place: candidate -> name ------------------------------------------------------------------------

  setPlace(place: RoomPlace): void {
    if (this.isPublic === (place === 'public')) return;
    this.reset();
    this.isPublic = place === 'public';
  }

  /** Where the movement evidence comes from; null = names are confirmed by tap only. */
  setMovement(source: MovementSource | null): void {
    this.movement = source;
  }

  /** Who this person might be: what a tap would confirm ("Anna?"). Null when nothing is known, and once there is a name. */
  candidate(trackId: number): string | null {
    const p = this.isPublic ? this.byTrack.get(trackId) : undefined;
    if (!p || p.confirmed) return null;
    return this.candidateOf(p)?.id ?? null;
  }

  /** The user says that this is `playerId`. False when that is not the candidate (any more). */
  confirmByTap(trackId: number, playerId: string): boolean {
    if (this.candidate(trackId) !== playerId) return false;
    const p = this.byTrack.get(trackId) as Person;
    const pl = this.candidateOf(p);
    if (!pl) return false;
    const before = pl.holder;
    if (before && before !== p && before.confirmed) {
      // The name moves: the clothes learned from the other person were the wrong ones.
      this.unlearn(pl);
      if (before.lock) this.unlock(before);
      this.publish(before);
    }
    if (!p.lock) this.lock(p, pl, 'assumed');
    this.confirm(p, 'tap');
    this.publish(p);
    return true;
  }

  private candidateOf(p: Person): Player | null {
    return p.lock ?? this.looseCandidate(p) ?? this.rival(p);
  }

  /**
   * The user says that this is not `playerId` (a suggestion or a name): neither of them comes back until this person is lost or
   * meets somebody.
   */
  dismiss(trackId: number, playerId: string): void {
    const p = this.isPublic ? this.byTrack.get(trackId) : undefined;
    const pl = this.players.find((x) => x.id === playerId);
    if (!p || !pl) return;
    p.dismissed.add(pl);
    if (p.lock === pl) {
      this.unlock(p);
      this.unlearn(pl);
    }
    this.publish(p);
  }

  /** The name was wrong, so the outfit learned from it is too: otherwise it would keep the real player from being recognised. */
  private unlearn(pl: Player): void {
    if (!pl.learned) return;
    this.forgetOutfit(pl);
    pl.learned = null;
  }

  private confirm(p: Person, by: Confirmation): void {
    if (!p.lock) return;
    p.confirmed = by;
    p.confirmedAt = this.now;
    p.contradicted.delete(p.lock);
    this.movement?.known(p.track.id, p.lock.id);
  }

  /** The name goes, the candidate stays. */
  private unconfirm(p: Person): void {
    p.confirmed = null;
    this.movement?.known(p.track.id, null);
  }

  /** The movement speaks against `q` being this player, and not against `p`. */
  private lessLikely(q: Person, p: Person, pl: Player): boolean {
    return q.contradicted.has(pl) && !p.contradicted.has(pl);
  }

  /**
   * Without outfit evidence: one of the opponents whose outfit nobody knows, for a person who is clearly none of the others (or the
   * only opponent, as long as no outfit was seen that could be compared). With several of them the movement decides who is
   * suggested, else their order; ✕ goes on to the next one.
   */
  private looseCandidate(p: Person): Player | null {
    if (p.lock || p.track.stale) return null;
    const { players } = this;
    if (players.length === 1 && (players[0].scan || players[0].learned)) return !p.track.descriptor && this.isFree(players[0], p) ? players[0] : null;
    let best: Player | null = null;
    let bestScore = 0;
    let known = false;
    for (const pl of players) {
      if (pl.scan || pl.learned) known = true;
      else if (this.isFree(pl, p)) {
        const score = (this.movement?.evidence(p.track.id, pl.id)?.score ?? 0) + (p.suggested === pl ? this.opts.elsewhereLead : 0);
        if (best && score <= bestScore) continue;
        best = pl;
        bestScore = score;
      }
    }
    if (known && (!p.track.descriptor || p.track.descriptorPartial || !this.matchesNobody(p, best))) best = null;
    p.suggested = best;
    return best;
  }

  /** Nobody has this player's name, and nothing said that it is not this person. */
  private isFree(pl: Player, p: Person): boolean {
    return !pl.holder?.confirmed && !p.rejected.has(pl) && !p.dismissed.has(pl);
  }

  /** Counts how long this person has fitted a scan at least as well as the one who got that name by tap. */
  private checkRival(p: Person): void {
    let best: Player | null = null;
    let bestD = this.accept;
    if (!p.lock && !p.track.stale) {
      for (const [pl, d] of p.distances) {
        if (d > bestD) continue;
        best = pl;
        bestD = d;
      }
    }
    const holder = best?.holder;
    const fits = best?.scan && holder && holder !== p && holder.confirmed === 'tap' && !samePlace(holder, p) && bestD <= (holder.distances.get(best) ?? 1);
    p.rivalFor = !fits ? 0 : p.rivalOf === best ? p.rivalFor + 1 : 1;
    p.rivalOf = fits ? best : null;
  }

  /**
   * A tap can be a mistake. Nothing takes the name away by itself, but somebody who fits that player at least as well by outfit, or
   * clearly better by movement, can be suggested too: another tap moves the name.
   */
  private rival(p: Person): Player | null {
    if (p.lock || p.track.stale) return null;
    const { movement, opts } = this;
    for (const pl of this.players) {
      const { holder } = pl;
      if (holder?.confirmed !== 'tap' || holder === p || p.dismissed.has(pl) || p.rejected.has(pl) || p.contradicted.has(pl)) continue;
      if (p.rivalOf === pl && p.rivalFor >= opts.acquireAfter) return pl;
      const e = movement?.evidence(p.track.id, pl.id);
      if (!e?.fresh || e.score < opts.confirmAt) continue;
      const { score } = e; // the object is reused
      if (score >= (movement?.evidence(holder.track.id, pl.id)?.score ?? 0) + opts.elsewhereLead) return pl;
    }
    return null;
  }

  /** Meetings and movement that speaks against a name or a candidate. */
  private checkMovement(now: number): void {
    const { people, movement, opts } = this;
    for (let i = 0; i < people.length; i++) for (let j = 0; j < i; j++) this.checkMeeting(...inOrder(people[i], people[j]), now);
    if (!movement) return;
    for (const p of people) {
      for (const pl of this.players) {
        if (p.lock !== pl && (p.distances.get(pl) ?? 1) > this.accept) continue;
        const e = movement.evidence(p.track.id, pl.id);
        if (!e?.fresh) continue;
        const { score } = e;
        const limit = p.contradicted.has(pl) ? 0 : opts.contradictAt;
        if (score > limit && !this.fitsElsewhere(p, pl, score + opts.elsewhereLead)) {
          p.contradicted.delete(pl);
          continue;
        }
        p.contradicted.add(pl);
        if (p.lock === pl && p.confirmed === 'movement') {
          this.unconfirm(p);
          this.unlearn(pl);
        }
      }
    }
  }

  private fitsElsewhere(p: Person, pl: Player, atLeast: number): boolean {
    const limit = Math.max(atLeast, this.opts.confirmAt);
    for (const q of this.people) {
      if (q === p || q.confirmed || q.track.stale || q.dismissed.has(pl) || (q.distances.get(pl) ?? 0) > this.accept) continue;
      if ((this.movement?.evidence(q.track.id, pl.id)?.score ?? 0) >= limit) return true;
    }
    return false;
  }

  /**
   * Two people so close together in the picture that the detector finds only one of them, or practically at the same place:
   * afterwards nobody knows for sure who is who. Side by side with both in view is no problem. Distances are only taken between
   * people seen in the same picture: a track that waits for its person does not move with the camera.
   */
  private checkMeeting(p: Person, q: Person, now: number): void {
    const { crossDistance, overlapDistance } = this.opts;
    const both = !p.track.stale && !q.track.stale;
    if (both) p.gaps.set(q, Math.abs(p.midX - q.midX) / Math.max(p.size, q.size));
    const gap = p.gaps.get(q) ?? Number.POSITIVE_INFINITY;
    const met = both ? gap <= overlapDistance : gap <= crossDistance && this.oneHidden(p, q, now);
    if (p.met.has(q)) {
      if (both && gap > 1.3 * crossDistance) p.met.delete(q);
      return;
    }
    if (!met) return;
    p.met.add(q);
    const { track: a } = p, { track: b } = q;
    const apart = !a.descriptorPartial && !b.descriptorPartial && (descriptorDistance(a.descriptor, b.descriptor) ?? 0) > this.opts.keepDistance;
    this.afterMeeting(p, apart);
    this.afterMeeting(q, apart);
  }

  private oneHidden(p: Person, q: Person, now: number): boolean {
    const { hiddenMs, hiddenPictures, hiddenBothMs } = this.opts;
    const a = p.track.lastSeen;
    const b = q.track.lastSeen;
    // Between pictures, not up to `now`: that would count the time a picture takes to arrive.
    return (Math.abs(a - b) > hiddenMs && Math.max(p.missed, q.missed) >= hiddenPictures) || now - Math.max(a, b) > hiddenBothMs;
  }

  /** `apart`: the two wear clearly different outfits, so a mix-up will show soon. */
  private afterMeeting(p: Person, apart: boolean): void {
    this.movement?.crossed(p.track.id, apart);
    p.dismissed.clear();
    p.contradicted.clear();
    if (!p.confirmed || !p.lock) return;
    const score = this.movement?.evidence(p.track.id, p.lock.id)?.score ?? 0;
    if (score >= this.opts.confirmAt) this.confirm(p, 'movement');
    else this.unconfirm(p);
  }

  private confirmByMovement(): void {
    const { movement, opts } = this;
    if (!movement) return;
    for (const p of this.people) {
      if (p.confirmed || p.track.stale) continue;
      const pl = p.lock ?? this.looseCandidate(p);
      const e = pl && movement.evidence(p.track.id, pl.id);
      if (!pl || !e?.fresh) continue;
      // The better the outfit fits, the less the movement has to prove, and the other way round.
      const outfit = p.lock && p.kind !== 'assumed' ? p.distances.get(pl) : undefined;
      const limit = outfit === undefined ? opts.confirmLooseAt : opts.confirmAt + opts.outfitWeight * (Math.max(outfit, opts.bestDistance) - opts.usualDistance);
      if (e.score < limit) continue;
      if (!this.leads(p, pl, e.score - opts.confirmLead)) continue;
      if (!p.lock) this.lock(p, pl, 'assumed');
      this.confirm(p, 'movement');
    }
  }

  /** No other person fits this phone, and no other phone fits this person, by more than `limit`. */
  private leads(p: Person, pl: Player, limit: number): boolean {
    const { movement } = this;
    for (const q of this.people) if (q !== p && !q.confirmed && (movement?.evidence(q.track.id, pl.id)?.score ?? 0) > limit) return false;
    for (const other of this.players) if (other !== pl && !other.holder?.confirmed && (movement?.evidence(p.track.id, other.id)?.score ?? 0) > limit) return false;
    return true;
  }

  /** The confirmed holder was lost for a moment: does this new track at the same place take the confirmation along? */
  private confirmationOnReturn(p: Person, pl: Player): Confirmation | null {
    const { holder } = pl;
    if (holder && !holder.track.stale) return null;
    const by = holder ? holder.confirmed : pl.lostConfirmed;
    const at = holder ? holder.track.lastSeen : pl.lostAt;
    const old = holder ? holder.track.id : pl.lostTrack;
    if (!by || !this.sameSpot(p, holder ?? pl.lost, at)) return null;
    for (const q of this.people) if (q !== p && !q.confirmed && this.sameSpot(q, holder ?? pl.lost, at)) return null;
    if (by === 'movement' && !this.movement?.evidence(old, pl.id)?.fresh) return null;
    this.movement?.moved(old, p.track.id);
    return by;
  }

  private sameSpot(p: Person, from: Place, at: number): boolean {
    const { carryMs, carryDistance, carrySizeRatio } = this.opts;
    const { firstSeen } = p.track;
    if (!(firstSeen > at && firstSeen - at <= carryMs)) return false;
    const big = Math.max(p.w, from.w);
    return big <= carrySizeRatio * Math.min(p.w, from.w) && Math.hypot(p.x - from.x, p.y - from.y) <= carryDistance * big;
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
        pl = { id: c.playerId, scan, learned: null, holder: null, heldAt: now, lost: { x: 0, y: 0, w: 0 }, lostAt: Number.NEGATIVE_INFINITY, lostConfirmed: null, lostTrack: 0 };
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
    this.forgetOutfit(pl);
    for (const p of this.people) {
      p.dismissed.delete(pl);
      p.contradicted.delete(pl);
      if (p.suggested === pl) p.suggested = null;
    }
  }

  /** Everything concluded from the outfit of this player. What the user and the movement said stays. */
  private forgetOutfit(pl: Player): void {
    if (pl.holder) this.unlock(pl.holder);
    pl.lostAt = Number.NEGATIVE_INFINITY;
    for (const p of this.people) {
      p.distances.delete(pl);
      if (p.rivalOf === pl) p.rivalOf = null;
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
    let picture = false;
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
      if (p.newFrame) {
        picture = true;
        p.missed = 0;
        measurePlace(t.landmarks, p);
        const m = this.isPublic ? measurePose(t.landmarks, 1, Y_TO_X, 1) : null;
        if (m) {
          p.midX = m.cx;
          p.size = Math.max(MIN_BODY_WIDTH, m.size);
        }
      }
      if (p.newOutfit) p.outfitAge = 0;
      else if (p.newFrame) p.outfitAge++;
    }
    if (this.byTrack.size > tracks.length) {
      for (const [id, p] of this.byTrack) {
        if (p.present) continue;
        this.byTrack.delete(id);
        for (const q of this.byTrack.values()) {
          q.gaps.delete(p);
          q.met.delete(p);
        }
        const pl = p.lock;
        if (!pl) continue;
        if (p.kind !== 'assumed' || p.confirmed) {
          pl.lostConfirmed = p.confirmed;
          pl.lostTrack = id;
          pl.lost.x = p.x;
          pl.lost.y = p.y;
          pl.lost.w = p.w;
          pl.lostAt = p.track.lastSeen;
        }
        this.unlock(p);
      }
    }
    for (const t of tracks) this.people[write++] = this.byTrack.get(t.id) as Person;
    if (write < old) this.people.length = write;
    if (picture) for (const p of this.people) if (!p.newFrame) p.missed++;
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
      if (this.isPublic ? pl.holder?.confirmed : pl.holder) pl.heldAt = now;
      else if (pl.learned && now - pl.heldAt > (this.isPublic ? this.opts.forgetPublicMs : this.opts.forgetMs)) {
        this.forgetOutfit(pl);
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
    if (p.contradictions >= (p.kind === 'outfit' || p.confirmed ? this.opts.releaseAfter : this.opts.releaseWeakAfter)) {
      p.rejected.add(p.lock);
      this.unlock(p);
    }
  }

  /** With bystanders around, a face without an outfit is no longer good enough for a scanned opponent. */
  private dropAssumptions(): void {
    for (const p of this.people) if (p.lock?.scan && p.kind === 'assumed' && !p.confirmed) this.unlock(p);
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
    if (p.wins >= (contested ? this.opts.takeOverAfter : this.opts.acquireAfter)) this.lock(p, winner, 'outfit');
  }

  /** The player this person matches, if there is no doubt about it (and it is not already their name). */
  private clearWinner(p: Person, accept: number): Player | null {
    const { lead } = this.opts;
    let best: Player | null = null;
    let bestD = accept;
    for (const pl of this.players) {
      const d = p.distances.get(pl);
      if (d === undefined || d > bestD || p.dismissed.has(pl)) continue;
      // Already identified on somebody who fits clearly better.
      const { holder } = pl;
      if (holder && heldByOther(pl, p) && !this.lessLikely(holder, p, pl)) {
        const tolerance = holder.outfitAge >= this.opts.outdatedAfter ? this.opts.outdatedTolerance : lead;
        if ((holder.distances.get(pl) ?? 0) + tolerance < d) continue;
      }
      best = pl;
      bestD = d;
    }
    if (!best || best === p.lock) return null;
    // A holder who is briefly out of view keeps the name (they may be back in the next frame).
    if (heldByOther(best, p) && best.holder?.track.stale) return null;
    // Colours alone never take a confirmed name away from somebody.
    if (best.holder?.confirmed) return null;
    for (const pl of this.players) {
      if (pl === best || heldByOther(pl, p)) continue;
      if ((p.distances.get(pl) ?? 1) < bestD + lead) return null;
    }
    for (const q of this.people) {
      if (q === p || q.track.stale || q.dismissed.has(best) || this.lessLikely(q, p, best) || q.outfitAge >= this.opts.outdatedAfter || samePlace(p, q)) continue;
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
    this.lock(heir, pl, 'carried');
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
    if (now - at > carryMs + 500 || p === old || p.lock || track.stale || p.rejected.has(pl) || p.dismissed.has(pl)) return none;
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
    if (target && eligible?.newFrame && ++eligible.alone >= this.opts.acquireAfter) this.lock(eligible, target, 'assumed');
  }

  private matchesNobody(p: Person, except: Player | null): boolean {
    for (const pl of this.players) {
      if (pl !== except && (pl.scan || pl.learned) && (p.distances.get(pl) ?? 0) <= this.opts.mismatchDistance) return false;
    }
    return true;
  }

  /** Remembers the outfit of an unscanned player, so that they are recognised again among other people. */
  private learn(p: Person): void {
    const pl = p.lock;
    if (!pl || (this.isPublic && !this.isProven(p, pl)) || pl.scan || pl.learned || !p.track.descriptor || p.track.descriptorPartial) return;
    if (++p.lockedViews < this.opts.learnAfter) return;
    pl.learned = p.track.descriptor.slice();
    p.kind = 'outfit';
    p.distances.set(pl, 0);
    for (const q of this.people) if (q !== p) q.seenOutfits = -1;
  }

  /** Public place: the name has lasted, and where movement gave it, the movement still says so. */
  private isProven(p: Person, pl: Player): boolean {
    if (!p.confirmed || this.now - p.confirmedAt < this.opts.learnPublicMs) return false;
    return p.confirmed === 'tap' || (this.movement?.evidence(p.track.id, pl.id)?.score ?? 0) >= this.opts.confirmAt;
  }

  private publish(p: Person): void {
    const { track } = p;
    const pl = this.isPublic && !p.confirmed ? null : p.lock;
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

  private lock(p: Person, pl: Player, kind: LockKind): void {
    const { holder } = pl;
    const back = this.isPublic ? this.confirmationOnReturn(p, pl) : null;
    if (holder) this.unlock(holder);
    this.unlock(p);
    p.lock = pl;
    p.kind = kind;
    pl.holder = p;
    pl.lostAt = Number.NEGATIVE_INFINITY;
    if (back) this.confirm(p, back);
  }

  private unlock(p: Person): void {
    if (p.lock) p.lock.holder = null;
    if (p.confirmed) this.movement?.known(p.track.id, null);
    p.lock = null;
    p.confirmed = null;
    p.contradictions = 0;
    p.winning = null;
    p.wins = 0;
    p.alone = 0;
    p.lockedViews = 0;
  }
}

/** The one with the higher track number first. */
function inOrder(a: Person, b: Person): [Person, Person] {
  return a.track.id > b.track.id ? [a, b] : [b, a];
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
    confirmed: null,
    confirmedAt: 0,
    missed: 0,
    suggested: null,
    rivalOf: null,
    rivalFor: 0,
    dismissed: new Set(),
    contradicted: new Set(),
    gaps: new Map(),
    met: new Set(),
    midX: 0,
    size: MIN_BODY_WIDTH,
  };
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
