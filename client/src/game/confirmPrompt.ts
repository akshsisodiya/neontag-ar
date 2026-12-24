// "Anna?": which unconfirmed person the next FIRE press confirms (public place, SPEC §7.3, ADR-0044). Pure, clock-injected.
//
// Only a NEW press confirms, and only once the question was on screen long enough to be read and FIRE has rested for a moment:
// somebody who is shooting and sweeps over a person has not read anything, so those presses stay ordinary shots. The question stays for a moment when the crosshair slips off the person, because aim is never still.

/** Nobody reads a question and presses faster than this: an earlier press was meant as a shot. */
export const PROMPT_READ_MS = 400;
/** A press this soon after FIRE was last used goes on shooting. */
export const PROMPT_REST_MS = 500;
/** The question stays this long after the crosshair slipped off the person (onto nobody). */
export const PROMPT_HOLD_MS = 300;

export interface PromptTarget {
  readonly trackId: number;
  readonly playerId: string;
}

export class ConfirmPrompt {
  private target: PromptTarget | null = null;
  private shownAt = 0;
  private aimedAt = 0;
  private firedAt = -Infinity;
  private held = false;

  get current(): PromptTarget | null {
    return this.target;
  }

  /** The crosshair is on a person who might be `playerId`. */
  aim(trackId: number, playerId: string, now: number): void {
    this.aimedAt = now;
    const t = this.target;
    if (t && t.trackId === trackId && t.playerId === playerId) return;
    this.target = { trackId, playerId };
    this.shownAt = now;
  }

  /** The crosshair is on nobody. */
  away(now: number): void {
    if (this.target && now - this.aimedAt > PROMPT_HOLD_MS) this.target = null;
  }

  /** The crosshair is on somebody else, or nothing can be confirmed now. */
  clear(): void {
    this.target = null;
  }

  /** FIRE was pressed: the person to confirm instead of shooting, or null = shoot. */
  press(now: number): PromptTarget | null {
    const t = this.target;
    const answers = this.answers(now);
    this.firedAt = now;
    this.held = true;
    if (!t || !answers) return null;
    this.target = null;
    return t;
  }

  private answers(now: number): boolean {
    return this.target !== null && now - this.firedAt >= PROMPT_REST_MS && now - this.shownAt >= PROMPT_READ_MS;
  }

  /** Whether a new press would confirm now: only then FIRE says YES. */
  ready(now: number): boolean {
    return !this.held && this.answers(now);
  }

  /** FIRE was let go (the end of a burst). */
  release(now: number): void {
    this.held = false;
    this.firedAt = now;
  }

  /** How long FIRE has not been used (ms). */
  restedFor(now: number): number {
    return now - this.firedAt;
  }
}
