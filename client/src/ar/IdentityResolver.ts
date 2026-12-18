// Decides which player each visible person (track) is, from outfit colour descriptors (SPEC §5.5).
//
// - One candidate: thresholded descriptor distance (several tracks may show the same player).
// - Several candidates: per (track, candidate) evidence EMA + optimal one-to-one assignment (Hungarian),
//   accepted with a minimum evidence and a margin over the runner-up; "elimination" assigns the only
//   player without a scanned outfit to people who clearly match nobody else.
// - Hysteresis: an identity changes only after the new choice wins 3 consecutive observations.
//
// Evidence and hysteresis advance once per NEW observation of a track (track.matchedFrames changed), so
// the behaviour does not depend on whether update() runs per render frame or per detection frame.

import type { IdentityCandidate, IdentityResolverApi, Track, TrackIdentity } from '../types';
import { descriptorDistance, isDescriptor } from './descriptor';
import { maxWeightAssignment } from './Hungarian';

export interface IdentityOptions {
  /** One candidate: assign when distance < this. */
  singleMaxDistance: number;
  /** One candidate: minimum confidence of a distance-based assignment. */
  singleMinConfidence: number;
  /** Confidence when the signature or the track descriptor is missing. */
  missingConfidence: number;
  /** Evidence EMA: e ← (1-w)·e + w·(1-d). */
  evidenceWeight: number;
  /** Evidence contributed by a candidate without a signature. */
  unsignedEvidence: number;
  /** Minimum evidence to accept an assignment. */
  acceptEvidence: number;
  /** Required margin over the runner-up candidate. */
  margin: number;
  /** Elimination: assign the unsigned candidate when every signed candidate is farther than this. */
  eliminationDistance: number;
  eliminationConfidence: number;
  /** Consecutive wins needed to replace an existing identity. */
  switchAfter: number;
}

export const DEFAULT_IDENTITY_OPTIONS: Readonly<IdentityOptions> = Object.freeze({
  singleMaxDistance: 0.6,
  singleMinConfidence: 0.3,
  missingConfidence: 0.6,
  evidenceWeight: 0.2,
  unsignedEvidence: 0.4,
  acceptEvidence: 0.45,
  margin: 0.03,
  eliminationDistance: 0.65,
  eliminationConfidence: 0.4,
  switchAfter: 3,
});

interface Proposal {
  playerId: string | null;
  confidence: number;
}

interface TrackState {
  current: Proposal;
  /** Last proposal computed for this track. */
  proposal: Proposal;
  /** Challenger for the current identity (undefined = none) and its consecutive wins. */
  pendingId: string | null | undefined;
  pendingCount: number;
  /** track.matchedFrames when last observed (-1 = never). */
  lastObs: number;
  /** Evidence per candidate playerId. */
  evidence: Map<string, number>;
}

interface CandidateInfo {
  playerId: string;
  signature: number[] | null;
}

const NONE: Proposal = Object.freeze({ playerId: null, confidence: 0 }) as Proposal;

export class IdentityResolver implements IdentityResolverApi {
  private readonly opts: IdentityOptions;
  private readonly states = new Map<number, TrackState>();
  /** Last seen signature per candidate (copied) to reset evidence when a player re-scans. */
  private readonly signatures = new Map<string, number[] | null>();

  constructor(opts: Partial<IdentityOptions> = {}) {
    this.opts = { ...DEFAULT_IDENTITY_OPTIONS, ...opts };
  }

  /**
   * Assigns `track.identity` for every track (mutates the tracks). `now` is accepted for API compatibility;
   * the resolver is driven by observations (track.matchedFrames), not by wall-clock time.
   */
  update(tracks: Track[], candidates: IdentityCandidate[], _now?: number): void {
    const cands = this.normalizeCandidates(candidates);
    this.syncSignatures(cands);

    // Drop state for tracks that disappeared.
    const present = new Set<number>();
    for (const t of tracks) present.add(t.id);
    for (const id of [...this.states.keys()]) if (!present.has(id)) this.states.delete(id);

    if (cands.length === 0) {
      for (const t of tracks) {
        const st = this.state(t);
        st.current = NONE;
        st.proposal = NONE;
        st.pendingId = undefined;
        st.pendingCount = 0;
        st.lastObs = t.matchedFrames;
        st.evidence.clear();
        setIdentity(t, NONE);
      }
      return;
    }

    const candIds = new Set(cands.map((c) => c.playerId));
    // Forget evidence for players that are no longer candidates.
    for (const st of this.states.values()) for (const id of [...st.evidence.keys()]) if (!candIds.has(id)) st.evidence.delete(id);

    const fresh = new Map<number, boolean>();
    for (const t of tracks) {
      const st = this.state(t);
      fresh.set(t.id, st.lastObs !== t.matchedFrames);
    }

    if (cands.length === 1) {
      const c = cands[0];
      for (const t of tracks) this.state(t).proposal = this.singleProposal(t, c);
    } else {
      for (const t of tracks) if (fresh.get(t.id)) this.updateEvidence(t, cands);
      this.multiProposals(tracks, cands);
    }

    // Hysteresis (advances only on fresh observations; candidate removal is handled immediately).
    for (const t of tracks) {
      const st = this.state(t);
      const p = st.proposal;
      if (p.playerId === st.current.playerId) {
        st.current = { playerId: p.playerId, confidence: p.confidence };
        st.pendingId = undefined;
        st.pendingCount = 0;
      } else if (st.current.playerId === null || !candIds.has(st.current.playerId)) {
        st.current = { playerId: p.playerId, confidence: p.confidence };
        st.pendingId = undefined;
        st.pendingCount = 0;
      } else if (fresh.get(t.id)) {
        if (st.pendingId === p.playerId) st.pendingCount++;
        else {
          st.pendingId = p.playerId;
          st.pendingCount = 1;
        }
        if (st.pendingCount >= this.opts.switchAfter) {
          st.current = { playerId: p.playerId, confidence: p.confidence };
          st.pendingId = undefined;
          st.pendingCount = 0;
        }
      }
      st.lastObs = t.matchedFrames;
    }

    if (cands.length > 1) this.enforceUnique(tracks);
    for (const t of tracks) setIdentity(t, this.state(t).current);
  }

  reset(): void {
    this.states.clear();
    this.signatures.clear();
  }

  /** Evidence (0..1) currently held for a (track, player) pair, or null — for debugging / tests. */
  evidence(trackId: number, playerId: string): number | null {
    return this.states.get(trackId)?.evidence.get(playerId) ?? null;
  }

  private state(t: Track): TrackState {
    let st = this.states.get(t.id);
    if (!st) {
      st = { current: NONE, proposal: NONE, pendingId: undefined, pendingCount: 0, lastObs: -1, evidence: new Map() };
      this.states.set(t.id, st);
    }
    return st;
  }

  /** Dedupes candidates by id and drops malformed signatures (treated as "not scanned"). */
  private normalizeCandidates(candidates: readonly IdentityCandidate[]): CandidateInfo[] {
    const seen = new Set<string>();
    const out: CandidateInfo[] = [];
    for (const c of candidates) {
      if (!c || typeof c.playerId !== 'string' || seen.has(c.playerId)) continue;
      seen.add(c.playerId);
      out.push({ playerId: c.playerId, signature: isDescriptor(c.signature) ? c.signature : null });
    }
    return out;
  }

  /** Resets the evidence of candidates whose signature changed (re-scan) or who left. */
  private syncSignatures(cands: readonly CandidateInfo[]): void {
    const ids = new Set<string>();
    for (const c of cands) {
      ids.add(c.playerId);
      const prev = this.signatures.get(c.playerId);
      if (prev !== undefined && sameSignature(prev, c.signature)) continue;
      if (prev !== undefined) for (const st of this.states.values()) st.evidence.delete(c.playerId);
      this.signatures.set(c.playerId, c.signature ? c.signature.slice() : null);
    }
    for (const id of [...this.signatures.keys()]) if (!ids.has(id)) this.signatures.delete(id);
  }

  private singleProposal(t: Track, c: CandidateInfo): Proposal {
    const o = this.opts;
    const d = c.signature && t.descriptor ? descriptorDistance(c.signature, t.descriptor) : null;
    if (d === null) return { playerId: c.playerId, confidence: o.missingConfidence };
    if (d < o.singleMaxDistance) {
      return { playerId: c.playerId, confidence: Math.max(o.singleMinConfidence, 1 - d / o.singleMaxDistance) };
    }
    return NONE;
  }

  private updateEvidence(t: Track, cands: readonly CandidateInfo[]): void {
    const st = this.state(t);
    const w = this.opts.evidenceWeight;
    for (const c of cands) {
      let obs: number | null;
      if (!c.signature) obs = this.opts.unsignedEvidence;
      else {
        const d = t.descriptor ? descriptorDistance(c.signature, t.descriptor) : null;
        obs = d === null ? null : 1 - d;
      }
      if (obs === null) continue;
      const prev = st.evidence.get(c.playerId);
      // The first observation initialises the EMA so a newly seen person can be identified at once.
      st.evidence.set(c.playerId, prev === undefined ? obs : (1 - w) * prev + w * obs);
    }
  }

  private multiProposals(tracks: readonly Track[], cands: readonly CandidateInfo[]): void {
    const o = this.opts;
    const weights = tracks.map((t) => {
      const ev = this.state(t).evidence;
      return cands.map((c) => ev.get(c.playerId) ?? 0);
    });
    const assign = maxWeightAssignment(weights);
    const owner = new Array<number>(cands.length).fill(-1);
    assign.forEach((ci, ti) => {
      if (ci >= 0) owner[ci] = ti;
    });

    const proposals: Proposal[] = tracks.map(() => NONE);
    tracks.forEach((_t, ti) => {
      const ci = assign[ti];
      if (ci < 0 || !cands[ci].signature) return;
      const e = weights[ti][ci];
      // Margin over the runner-up = total evidence lost if this track did not take candidate ci. For a free
      // candidate k that is the plain gap e − e(ti,k) (SPEC §5.5); for a candidate held by track tj it is
      // the loss of swapping the two: e + e(tj,k) − e(ti,k) − e(tj,ci). Two people in similar outfits thus
      // stay unidentified instead of being labelled confidently but possibly the wrong way round.
      let margin = Number.POSITIVE_INFINITY;
      for (let k = 0; k < cands.length; k++) {
        if (k === ci) continue;
        const tj = owner[k];
        const loss = tj < 0 || tj === ti ? e - weights[ti][k] : e + weights[tj][k] - weights[ti][k] - weights[tj][ci];
        margin = Math.min(margin, loss);
      }
      if (e >= o.acceptEvidence && margin >= o.margin) {
        proposals[ti] = { playerId: cands[ci].playerId, confidence: clamp01((e - 0.35) / 0.4) };
      }
    });

    // Elimination: exactly one player has no outfit scan → give it to the person who matches none of the
    // scanned players (best signed distance > 0.65), preferring the clearest mismatch.
    const unsigned = cands.filter((c) => !c.signature);
    if (unsigned.length === 1) {
      const signedIdx = cands.map((c, i) => (c.signature ? i : -1)).filter((i) => i >= 0);
      let bestTi = -1;
      let bestDist = o.eliminationDistance;
      tracks.forEach((t, ti) => {
        if (proposals[ti].playerId !== null || !t.descriptor) return;
        const ev = this.state(t).evidence;
        let bestSigned = Number.NEGATIVE_INFINITY;
        for (const k of signedIdx) {
          const e = ev.get(cands[k].playerId);
          if (e === undefined) return; // not enough information yet
          bestSigned = Math.max(bestSigned, e);
        }
        const d = 1 - bestSigned;
        if (d > bestDist) {
          bestDist = d;
          bestTi = ti;
        }
      });
      if (bestTi >= 0) proposals[bestTi] = { playerId: unsigned[0].playerId, confidence: o.eliminationConfidence };
    }

    tracks.forEach((t, ti) => {
      this.state(t).proposal = proposals[ti];
    });
  }

  /**
   * With several candidates each player may label at most one person. A track holding an identity only
   * through hysteresis loses it as soon as another track takes that identity as its proposal.
   */
  private enforceUnique(tracks: readonly Track[]): void {
    for (let iter = 0; iter <= tracks.length; iter++) {
      const holders = new Map<string, TrackState[]>();
      for (const t of tracks) {
        const st = this.state(t);
        const id = st.current.playerId;
        if (id === null) continue;
        const list = holders.get(id);
        if (list) list.push(st);
        else holders.set(id, [st]);
      }
      let changed = false;
      for (const [id, list] of holders) {
        if (list.length < 2) continue;
        const proposer = list.find((st) => st.proposal.playerId === id) ?? null;
        for (const st of list) {
          if (st === proposer) continue;
          // Fall back to this track's own proposal (unique by construction), or nothing if it is the same id.
          st.current = st.proposal.playerId === id || proposer === null ? NONE : { ...st.proposal };
          st.pendingId = undefined;
          st.pendingCount = 0;
          changed = true;
        }
        if (proposer === null) {
          // Nobody proposes this id: keep it on the first holder only.
          list[0].current = { playerId: id, confidence: list[0].current.confidence || this.opts.eliminationConfidence };
        }
      }
      if (!changed) return;
    }
  }
}

function setIdentity(t: Track, p: Proposal): void {
  if (t.identity && t.identity.playerId === p.playerId && t.identity.confidence === p.confidence) return;
  const identity: TrackIdentity = { playerId: p.playerId, confidence: p.confidence };
  t.identity = identity;
}

function sameSignature(a: readonly number[] | null, b: readonly number[] | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1e-9) return false;
  return true;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
