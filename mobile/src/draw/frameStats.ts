// How fast the drawing loop runs (pure, tested).

export interface FrameSummary {
  /** Frames per second of the loop on the JS thread. The screen can show fewer: the GPU is not measured. */
  fps: number;
  /** Average time to record the drawing commands of one frame, in ms. */
  recordMs: number;
  /** The longest time between two frames, in ms. */
  worstGapMs: number;
}

export class FrameStats {
  private last: number | null = null;
  private gaps = 0;
  private gapSum = 0;
  private worst = 0;
  private recordSum = 0;

  /** Forgets everything: the pause before the next frame is not a slow frame. */
  reset(): void {
    this.take();
    this.last = null;
  }

  /** One frame that began at `at` and took `recordMs` to record. */
  add(at: number, recordMs: number): void {
    if (this.last !== null) {
      const gap = at - this.last;
      this.gaps++;
      this.gapSum += gap;
      this.recordSum += recordMs;
      if (gap > this.worst) this.worst = gap;
    }
    this.last = at;
  }

  /** The frames since the last call, or null when there were too few to say anything. */
  take(): FrameSummary | null {
    const { gaps, gapSum, worst, recordSum } = this;
    this.gaps = this.gapSum = this.worst = this.recordSum = 0;
    if (gaps === 0 || gapSum <= 0) return null;
    return { fps: (1000 * gaps) / gapSum, recordMs: recordSum / gaps, worstGapMs: worst };
  }
}
