import { describe, expect, it } from 'vitest';
import { BODY_POINTS, type Point } from '../../shared/motionMatch';
import { PERSON_HEAD, POINT_SCALE, recordingProblem, type Recording, type WireSample } from '../../shared/motionTest';
import { MAX_PERSON_ROWS, MAX_RECORDING_MS, Recorder, type RecorderInfo } from './recorder';

const info: RecorderInfo = { build: 'abc', model: 'lite', delegate: 'GPU', detectMaxSize: 640, device: 'iOS 18, Safari 18', phoneClass: 'iphone', facing: 'environment', fovLongDeg: 69 };
const person = (id: number, x = 0.5): { id: number; landmarks: Point[] } => ({ id, landmarks: Array.from({ length: 33 }, (_, i) => ({ x, y: i / 40, z: -0.1, v: 0.9 })) });
const START = 1_800_000_000_000;
const read = async (r: Recorder): Promise<Recording> => JSON.parse((await r.write()).join('')) as Recording;

describe('Recorder', () => {
  it('writes a file that the evaluation accepts', async () => {
    const r = new Recorder(START, info);
    r.setMaxPeople(START, 4);
    r.motion(1, START - 100, [[0, 1, 2, 3, null], [160, 10, 20, 30, 40]], 'none', 9, 90, 'Android 14, Chrome 130');
    r.motion(1, START + 300, [[0, 11, 21, 31, null]], 'absolute', 9, 90);
    r.motion(null, START, [[5, 1, 1, 1, 7]], 'ios', 4, 270);
    r.frame(START + 50, 1280, 720, 33.4, [person(7), person(8, 9)]);
    r.mark(START + 60, 7, 1);
    r.mark(START + 70, 8, 'bystander');
    r.stop();
    r.frame(START + 500, 1280, 720, 33, [person(7)]);
    const f = await read(r);
    expect(recordingProblem(f, BODY_POINTS.length)).toBeNull();
    expect(f).toMatchObject({ start: START, durationMs: 50, end: 'stopped', truth: [[60, 7, 1], [70, 8, 'bystander']], frames: { t: [50], ms: [33], n: [2] } });
    expect(f.phones).toEqual([{ slot: 1, device: 'Android 14, Chrome 130', compass: 'absolute', clock: [[0, 9, 90]], samples: [[60, 10, 20, 30, 40], [300, 11, 21, 31, null]] }]);
    expect(f.film).toMatchObject({ phoneClass: 'iphone', fovLongDeg: 69, video: [[0, 1280, 720]].map((v) => [50, v[1], v[2]]), maxPeople: [[0, 4]], samples: [[5, 1, 1, 1, 7]] });
    expect(f.people[0].slice(0, PERSON_HEAD + 4)).toEqual([0, 7, 0.5 * POINT_SCALE, 0, -0.1 * POINT_SCALE, 90]);
    expect(f.people[1][2]).toBe(3 * POINT_SCALE); // far outside: limited
    expect(f.people).toHaveLength(2);
  });

  it('writes an empty recording as valid JSON', async () => {
    const r = new Recorder(START, info);
    r.stop();
    expect((await read(r)).people).toEqual([]);
  });

  it('keeps 20 minutes with 8 people at 30 pictures per second in bounded memory, thinned to about 20 per second', () => {
    const r = new Recorder(START, info);
    const crowd = Array.from({ length: 8 }, (_, i) => person(i));
    for (let i = 0; i < 20 * 60 * 30; i++) r.frame(START + (i * 1000) / 30, 1280, 720, 30, crowd);
    expect(r.end).toBe('recording');
    expect(r.rows / 8 / 1200).toBeGreaterThan(13);
    expect(r.rows / 8 / 1200).toBeLessThanOrEqual(20.5);
    for (let i = 0; r.end === 'recording' && i < 1e6; i++) r.frame(START + 1_200_000 + i * 50, 1280, 720, 30, crowd);
    expect(r.end).toBe('full');
    expect(r.rows).toBeLessThanOrEqual(MAX_PERSON_ROWS);
  });

  it('stops after the longest time', () => {
    const r = new Recorder(START, info);
    r.frame(START + MAX_RECORDING_MS + 1, 1, 1, 1, []);
    expect(r.end).toBe('full');
  });
});

describe('recordingProblem', () => {
  it('names what is wrong', async () => {
    const r = new Recorder(START, info);
    r.setMaxPeople(START, 4);
    r.frame(START + 1, 1280, 720, 30, [person(1)]);
    const good = await read(r);
    const n = BODY_POINTS.length;
    expect(recordingProblem(good, n)).toBeNull();
    expect(recordingProblem({}, n)).toMatch(/not a recording/);
    expect(recordingProblem({ ...good, version: 9 }, n)).toMatch(/version 9/);
    expect(recordingProblem({ ...good, people: [[5, 1]] }, n)).toMatch(/people/);
    expect(recordingProblem({ ...good, truth: [[1, 1, 'x']] }, n)).toMatch(/truth/);
    expect(recordingProblem({ ...good, phones: [{ slot: 0, samples: [[1] as unknown as WireSample] }] }, n)).toMatch(/phones/);
  });
});
