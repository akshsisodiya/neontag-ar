// The button beside the crosshair that corrects a name: "WHO?" for a person without a (sure) name, "NOT ANNA" for a named one, and the
// list of players behind it (SPEC §7.3, docs/design/recognition.md 1d). This file only knows which person is meant; pure, clock-injected.
//
// Reaching for the button moves the phone, so the person stays meant for a moment after the crosshair slipped off, and somebody else
// has to be aimed at for a moment before the button is about them. The list stays with the person for whom it was opened.

/** The button stays this long after the crosshair left the person (onto nobody). */
export const WHO_HOLD_MS = 1500;
/** Somebody else is meant after being aimed at this long. */
export const WHO_SWITCH_MS = 300;
/** An open list that nobody answers goes away. */
export const WHO_LIST_MS = 10_000;

export class WhoButton {
  private person: number | null = null;
  private aimedAt = 0;
  private next: number | null = null;
  private nextSince = 0;
  private listFor: number | null = null;
  private openedAt = 0;

  /** Track of the person whom the button is about, or null = no button. */
  get trackId(): number | null {
    return this.listFor ?? this.person;
  }

  /** The person under the crosshair (null while only the list is left). */
  get aimed(): number | null {
    return this.person;
  }

  get open(): boolean {
    return this.listFor !== null;
  }

  /** Every frame: who is nearest to the crosshair, or null. */
  aim(trackId: number | null, now: number): void {
    if (this.open && now - this.openedAt >= WHO_LIST_MS) this.close();
    if (trackId === null) {
      this.next = null;
      if (now - this.aimedAt >= WHO_HOLD_MS) this.person = null;
      return;
    }
    if (trackId === this.person || this.person === null) {
      this.person = trackId;
      this.aimedAt = now;
      this.next = null;
      return;
    }
    if (trackId !== this.next) {
      this.next = trackId;
      this.nextSince = now;
    }
    if (now - this.nextSince < WHO_SWITCH_MS) return;
    this.person = trackId;
    this.aimedAt = now;
    this.next = null;
  }

  /** The person is not in view any more. An open list stays: they may come back in a moment. */
  lost(): void {
    this.person = null;
    this.next = null;
  }

  openList(now: number): void {
    this.listFor = this.person;
    this.openedAt = now;
  }

  close(): void {
    this.listFor = null;
  }

  clear(): void {
    this.lost();
    this.close();
  }
}
