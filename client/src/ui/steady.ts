/** Shows a value only after it has stayed the same for a moment: words read from 3 m away must not flicker with every picture. */
export class Steady<T> {
  private next: T;
  private since = 0;

  constructor(
    private shown: T,
    private readonly holdMs: number,
  ) {
    this.next = shown;
  }

  /** What to show now. `at` in ms; `now`: take it at once. */
  offer(value: T, at: number, now = false): T {
    if (value !== this.next) {
      this.next = value;
      this.since = at;
    }
    if (now || at - this.since >= this.holdMs) this.shown = this.next;
    return this.shown;
  }
}
