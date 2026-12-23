import { describe, expect, it } from 'vitest';
import type {
  CalibrationProgress,
  DetectionFrame,
  Landmark,
  ModelVariant,
  VisionInitResult,
  VisionPipelineApi,
  VisionStats,
} from '../types';
import { LM } from '../types';
import { Calibration, evaluateCalibrationFrame, summarizeSamples } from './Calibration';
import { descriptorSwatch } from './descriptor';
import { makeDetected, makeFrame, syntheticDescriptor, transformPose, uprightPose } from './test-helpers';

// 1280×720 frames: the shorter side (720 px) is the distance unit, so a shoulder width of 0.2 normalized x
// units is 0.2·1280/720 ≈ 0.36 units.
const PERSON = uprightPose({ cx: 0.5, shoulderY: 0.3, shoulderW: 0.2, torsoH: 0.3, thighH: 0.2 });
const RED = syntheticDescriptor(0, 26);

function frame(poses: DetectionFrame['poses'], t = 0): DetectionFrame {
  return makeFrame(poses, t);
}

function withShoulderVis(lms: Landmark[], v: number): Landmark[] {
  const out = lms.map((l) => ({ ...l }));
  out[LM.LEFT_SHOULDER].v = v;
  out[LM.RIGHT_SHOULDER].v = v;
  return out;
}

/** Minimal pipeline double: Calibration only subscribes to frames. */
class FakePipeline implements VisionPipelineApi {
  private readonly cbs = new Set<(f: DetectionFrame) => void>();
  readonly running = true;
  readonly stats: VisionStats = { fps: 0, inferenceMs: 0, latencyMs: 0 };
  init(): Promise<VisionInitResult> {
    return Promise.resolve({ delegate: 'CPU', inWorker: true, model: 'lite' });
  }
  start(): void {}
  stop(): void {}
  setCrop(): void {}
  setModel(_m: ModelVariant): Promise<void> {
    return Promise.resolve();
  }
  dispose(): void {}
  onError(_cb: (err: Error) => void): () => void {
    return () => undefined;
  }
  onFrame(cb: (f: DetectionFrame) => void): () => void {
    this.cbs.add(cb);
    return () => {
      this.cbs.delete(cb);
    };
  }
  emit(f: DetectionFrame): void {
    for (const cb of [...this.cbs]) cb(f);
  }
  get listenerCount(): number {
    return this.cbs.size;
  }
}

describe('evaluateCalibrationFrame', () => {
  it('reports no_person without poses', () => {
    const ev = evaluateCalibrationFrame(frame([]), null);
    expect(ev.status).toBe('no_person');
    expect(ev.pose).toBeNull();
    expect(ev.mid).toBeNull();
  });

  it('does not scan an outfit that is cut off by the picture edge', () => {
    const ev = evaluateCalibrationFrame(frame([makeDetected(PERSON, RED, true)]), null);
    expect(ev.status).toBe('too_close');
    expect(ev.descriptor).toBeNull();
  });

  it('captures a single, well placed, still person', () => {
    const pose = makeDetected(PERSON, RED);
    const ev = evaluateCalibrationFrame(frame([pose]), null);
    expect(ev.status).toBe('capturing');
    expect(ev.pose).toBe(pose);
    expect(ev.descriptor).toBe(RED);
    expect(ev.mid?.x).toBeCloseTo((0.5 * 1280) / 720, 6);
  });

  it('does not count a near-duplicate pose of the same person as a second person', () => {
    // MediaPipe artefact: a second, slightly shifted / scaled copy of the scanned person.
    const dup = transformPose(PERSON, 0.01, 0.005, 0.95);
    const ev = evaluateCalibrationFrame(frame([makeDetected(dup, RED), makeDetected(PERSON, RED)]), null);
    expect(ev.status).toBe('capturing');
    // Two clearly separate people of similar width are still reported.
    const other = transformPose(PERSON, 0.3, 0, 0.95);
    expect(evaluateCalibrationFrame(frame([makeDetected(other, RED), makeDetected(PERSON, RED)]), null).status).toBe('multiple_people');
  });

  it('reports multiple_people when a second person is wider than 60 % of the main one', () => {
    const second = transformPose(PERSON, 0.3, 0, 0.7);
    const ev = evaluateCalibrationFrame(frame([makeDetected(second, RED), makeDetected(PERSON, RED)]), null);
    expect(ev.status).toBe('multiple_people');
    // The largest person is the one reported for the guide skeleton.
    expect(ev.pose?.landmarks).toBe(PERSON);
    // A small person in the background does not disturb the scan.
    const far = transformPose(PERSON, 0.3, 0, 0.4);
    expect(evaluateCalibrationFrame(frame([makeDetected(far, RED), makeDetected(PERSON, RED)]), null).status).toBe(
      'capturing',
    );
  });

  it('reports no_person when the shoulders are not clearly visible', () => {
    const ev = evaluateCalibrationFrame(frame([makeDetected(withShoulderVis(PERSON, 0.4), RED)]), null);
    expect(ev.status).toBe('no_person');
  });

  it('reports too_far / too_close from the shoulder width', () => {
    const small = transformPose(PERSON, 0, 0, 0.25); // 0.05 → 0.089 units
    expect(evaluateCalibrationFrame(frame([makeDetected(small, RED)]), null).status).toBe('too_far');
    const big = transformPose(PERSON, 0, 0, 2.2); // 0.44 → 0.78 units
    expect(evaluateCalibrationFrame(frame([makeDetected(big, RED)]), null).status).toBe('too_close');
  });

  it('measures distances in units of the shorter frame side (portrait selfie camera)', () => {
    // Portrait 720×1280: a shoulder width of 0.5 of the frame width is fine, 0.8 is too close.
    const ok = uprightPose({ cx: 0.5, shoulderY: 0.3, shoulderW: 0.5, torsoH: 0.25, thighH: 0.15 });
    const close = uprightPose({ cx: 0.5, shoulderY: 0.3, shoulderW: 0.8, torsoH: 0.25, thighH: 0.15 });
    const portrait = (lms: Landmark[]): DetectionFrame => makeFrame([makeDetected(lms, RED)], 0, 720, 1280);
    expect(evaluateCalibrationFrame(portrait(ok), null).status).toBe('capturing');
    expect(evaluateCalibrationFrame(portrait(close), null).status).toBe('too_close');
  });

  it('asks to hold still when the shoulders moved more than 0.04 since the previous frame', () => {
    const first = evaluateCalibrationFrame(frame([makeDetected(PERSON, RED)]), null);
    const moved = transformPose(PERSON, 0.03, 0); // 0.03·1280/720 = 0.053 units
    expect(evaluateCalibrationFrame(frame([makeDetected(moved, RED)]), first.mid).status).toBe('hold_still');
    const nudged = transformPose(PERSON, 0.01, 0); // 0.018 units
    expect(evaluateCalibrationFrame(frame([makeDetected(nudged, RED)]), first.mid).status).toBe('capturing');
  });

  it('asks to step back when the shirt is outside the picture (no descriptor)', () => {
    expect(evaluateCalibrationFrame(frame([makeDetected(PERSON, null)]), null).status).toBe('too_close');
  });
});

describe('summarizeSamples', () => {
  it('averages the samples, reports quality from their spread and the swatch', () => {
    const res = summarizeSamples([RED, RED, RED]);
    expect(res).not.toBeNull();
    expect(res?.samples).toBe(3);
    expect(res?.quality).toBeCloseTo(1, 9);
    expect(res?.swatch).toBe(descriptorSwatch(RED));
    res?.signature.forEach((v, i) => expect(v).toBeCloseTo(RED[i], 9));
    const mixed = summarizeSamples([RED, syntheticDescriptor(16, 26)]);
    expect(mixed?.quality).toBeLessThan(0.6);
    expect(summarizeSamples([])).toBeNull();
  });
});

describe('Calibration', () => {
  it('collects 12 good frames, reports progress and resolves the signature', async () => {
    const pipe = new FakePipeline();
    const cal = new Calibration();
    const progress: CalibrationProgress[] = [];
    cal.onProgress((p) => progress.push(p));
    cal.start(pipe);
    expect(cal.capturing).toBe(true);
    const result = cal.result();
    pipe.emit(frame([], 0));
    expect(progress.at(-1)?.status).toBe('no_person');
    for (let i = 1; i <= 12; i++) pipe.emit(frame([makeDetected(PERSON, RED)], i * 66));
    const res = await result;
    expect(res.samples).toBe(12);
    expect(res.quality).toBeCloseTo(1, 6);
    expect(res.swatch).toBe(descriptorSwatch(RED));
    expect(res.signature).toHaveLength(56);
    expect(progress.at(-1)).toMatchObject({ status: 'done', fraction: 1 });
    expect(progress.at(-2)).toMatchObject({ status: 'capturing', fraction: 11 / 12 });
    // Done: unsubscribed from the pipeline; result() keeps returning the same signature.
    expect(pipe.listenerCount).toBe(0);
    expect(cal.capturing).toBe(false);
    await expect(cal.result()).resolves.toBe(res);
  });

  it('does not count frames that are not good enough', async () => {
    const pipe = new FakePipeline();
    const cal = new Calibration({ samples: 3 });
    const statuses: string[] = [];
    cal.onProgress((p) => statuses.push(p.status));
    cal.start(pipe);
    pipe.emit(frame([makeDetected(PERSON, RED), makeDetected(transformPose(PERSON, 0.3, 0), RED)]));
    pipe.emit(frame([makeDetected(PERSON, RED)]));
    pipe.emit(frame([makeDetected(transformPose(PERSON, 0.1, 0), RED)]));
    pipe.emit(frame([makeDetected(transformPose(PERSON, 0.1, 0), RED)]));
    pipe.emit(frame([makeDetected(transformPose(PERSON, 0.1, 0), RED)]));
    expect(statuses).toEqual(['multiple_people', 'capturing', 'hold_still', 'capturing', 'done']);
    await expect(cal.result()).resolves.toMatchObject({ samples: 3 });
  });

  it('turning the phone during a scan keeps the samples: one unsteady frame, then it finishes (ADR-0038)', async () => {
    const pipe = new FakePipeline();
    const cal = new Calibration({ samples: 4 });
    const seen: [string, number][] = [];
    cal.onProgress((p) => seen.push([p.status, p.fraction]));
    const upright = uprightPose({ cx: 0.5, shoulderY: 0.3, shoulderW: 0.4, torsoH: 0.25, thighH: 0.2 });
    cal.start(pipe);
    for (let i = 0; i < 2; i++) pipe.emit(makeFrame([makeDetected(PERSON, RED)], i, 1280, 720));
    for (let i = 2; i < 5; i++) pipe.emit(makeFrame([makeDetected(upright, RED)], i, 720, 1280));
    expect(seen).toEqual([['capturing', 0.25], ['capturing', 0.5], ['hold_still', 0.5], ['capturing', 0.75], ['done', 1]]);
    await expect(cal.result()).resolves.toMatchObject({ samples: 4 });
  });

  it('stop() cancels a pending result with an AbortError, and start() retries', async () => {
    const pipe = new FakePipeline();
    const cal = new Calibration({ samples: 2 });
    cal.start(pipe);
    const first = cal.result();
    pipe.emit(frame([makeDetected(PERSON, RED)]));
    cal.stop();
    expect(pipe.listenerCount).toBe(0);
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    cal.start(pipe);
    const second = cal.result();
    pipe.emit(frame([makeDetected(PERSON, RED)]));
    pipe.emit(frame([makeDetected(PERSON, RED)]));
    await expect(second).resolves.toMatchObject({ samples: 2 });
  });

  it('restarting while capturing discards the samples but keeps the pending result', async () => {
    const pipe = new FakePipeline();
    const cal = new Calibration({ samples: 2 });
    cal.start(pipe);
    const res = cal.result();
    pipe.emit(frame([makeDetected(PERSON, RED)]));
    cal.start(pipe);
    expect(pipe.listenerCount).toBe(1);
    const fractions: number[] = [];
    cal.onProgress((p) => fractions.push(p.fraction));
    pipe.emit(frame([makeDetected(PERSON, RED)]));
    expect(fractions).toEqual([0.5]);
    pipe.emit(frame([makeDetected(PERSON, RED)]));
    await expect(res).resolves.toMatchObject({ samples: 2 });
  });
});
