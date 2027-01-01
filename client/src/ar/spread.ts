// Comparing an outfit with a scan tries 25 kinds of light (outfit.ts). With four people in view and seven opponents that is too much for one
// render step of a phone, so a full room is spread over the steps until the next picture. Small rooms are compared at once.

/** At most this many comparisons in one step, unless more cannot wait. */
export const COMPARED_AT_ONCE = 12;

/** Somebody in view, compared with the players `Q`. */
export interface Compared<Q> {
  /** Outfit distances; a player who cannot be compared is missing. */
  readonly distances: Map<Q, number>;
  /** Players whose distance is from an earlier picture of this person, the oldest first. */
  readonly waiting: Q[];
}

export class Spread<P extends Compared<Q>, Q> {
  private used = 0;

  constructor(private readonly distance: (p: P, pl: Q) => number | null) {}

  /** Before the calls of renew() of one render step. */
  begin(): void {
    this.used = 0;
  }

  /** There is a new picture of this person. What is not known yet and the player `first` are compared now, the others by drain(). */
  renew(p: P, players: readonly Q[], first: Q | null, all: boolean): void {
    for (const pl of players) {
      if (all || pl === first || !p.distances.has(pl)) this.measure(p, pl);
      else if (!p.waiting.includes(pl)) p.waiting.push(pl);
    }
  }

  /** Goes on comparing, everybody in turn, as far as this step allows. */
  drain(people: readonly P[]): void {
    for (let more = true; more; ) {
      more = false;
      for (const p of people) {
        if (!p.waiting.length) continue;
        if (this.used >= COMPARED_AT_ONCE) return;
        this.measure(p, p.waiting[0]);
        more = true;
      }
    }
  }

  measure(p: P, pl: Q): void {
    this.used++;
    const d = this.distance(p, pl);
    this.forget(p, pl);
    if (d !== null) p.distances.set(pl, d);
  }

  forget(p: P, pl: Q): void {
    p.distances.delete(pl);
    const at = p.waiting.indexOf(pl);
    if (at >= 0) p.waiting.splice(at, 1);
  }
}
