/**
 * Golden test of modules/neontag-native/cpp/neontag_frame.cpp and neontag_outfit.cpp: the same pictures and poses go through the C++ code
 * (compiled for this computer) and through client/src/ar/descriptor.ts and outfit.ts; the results must be equal.
 *
 * @jest-environment node
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { addNoise, fillRect, makeImage, rng, uprightPose, type RGB, type SynthImage } from '../../client/src/ar/test-helpers';
import { OUTFIT_CASES, drawOutfitCase } from '../../client/src/ar/outfit-cases';
import { LM, computeDescriptor, describeOutfit, encodeOutfit, isPartialView, mapToFullFrame, pictureLight, type Landmark } from '../src/logic';
import { FRAME_CAPACITY, FrameBuffer, MAX_POSES } from '../src/vision/frameBuffer';

const CPP = path.join(__dirname, '../modules/neontag-native/cpp');
const compiler = ['c++', 'g++', 'clang++'].find((c) => spawnSync(c, ['--version']).status === 0);
// Never skipped silently in CI.
const suite = compiler || process.env.CI ? describe : describe.skip;

interface Case {
  image: SynthImage;
  poses: Landmark[][];
  layout: 'rgba' | 'bgra-padded';
  /** With the numbers of the person finder that frame_cli.cpp makes up. */
  finder?: boolean;
}

const f32 = (lms: Landmark[]): Landmark[] =>
  lms.map((l) => ({ x: Math.fround(l.x), y: Math.fround(l.y), z: Math.fround(l.z), v: Math.fround(l.v) }));

const f32or = (v: number | null): number | null => (v === null ? null : Math.fround(v));

function buildCases(): Case[] {
  const r = rng(42);
  const pick = (lo: number, hi: number): number => lo + r() * (hi - lo);
  const colour = (): RGB => [Math.floor(r() * 256), Math.floor(r() * 256), Math.floor(r() * 256)];
  const cases: Case[] = [];
  for (let n = 0; n < 150; n++) {
    const [w, h] = n % 3 === 0 ? [640, 360] : n % 3 === 1 ? [360, 640] : [Math.floor(pick(40, 300)), Math.floor(pick(40, 300))];
    const image = makeImage(w, h, colour());
    for (let k = 0; k < 25; k++) {
      const x = pick(0, w);
      const y = pick(0, h);
      fillRect(image, x, y, x + pick(5, w / 2), y + pick(5, h / 2), colour());
    }
    addNoise(image, pick(0, 40), n + 1);
    const poses: Landmark[][] = [];
    for (let k = 0; k < 1 + (n % 4); k++) {
      const vis: Partial<Record<number, number>> = {};
      if (r() < 0.3) vis[LM.LEFT_HIP] = 0.1;
      if (r() < 0.3) vis[LM.RIGHT_KNEE] = 0.2;
      if (r() < 0.1) vis[LM.LEFT_SHOULDER] = 0.4;
      if (r() < 0.2) vis[LM.NOSE] = 0.1;
      const lms = uprightPose({
        cx: pick(0.05, 0.95),
        shoulderY: pick(0.1, 1.02),
        shoulderW: pick(0.01, 0.6),
        torsoH: pick(0.05, 0.6),
        thighH: pick(0.05, 0.4),
        vis,
      });
      // Lean and jitter, so the quads are not axis-aligned.
      const lean = pick(-0.4, 0.4);
      for (const l of lms) {
        l.x += lean * (l.y - 0.5) + pick(-0.01, 0.01);
        l.y += pick(-0.01, 0.01);
      }
      if (n === 7) lms[LM.NOSE].x = NaN;
      if (n === 8) lms[LM.LEFT_SHOULDER].y = NaN;
      poses.push(f32(lms));
    }
    cases.push({ image, poses, layout: n % 2 ? 'bgra-padded' : 'rgba' });
  }
  return cases;
}

/** int32: width, height, rowStride, red, green, blue, poseCount, finder; float32 landmarks; pixels. */
function serialize(c: Case): Buffer {
  const { width: w, height: h, data } = c.image;
  const bgra = c.layout === 'bgra-padded';
  const stride = w * 4 + (bgra ? 20 : 0);
  const pixels = Buffer.alloc(stride * h, 0x5a);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4;
      const d = y * stride + x * 4;
      pixels[d + (bgra ? 2 : 0)] = data[s];
      pixels[d + 1] = data[s + 1];
      pixels[d + (bgra ? 0 : 2)] = data[s + 2];
    }
  }
  const head = Buffer.from(Int32Array.from([w, h, stride, bgra ? 2 : 0, 1, bgra ? 0 : 2, c.poses.length, c.finder ? 1 : 0]).buffer);
  const lms = Buffer.from(Float32Array.from(c.poses.flat().flatMap((l) => [l.x, l.y, l.z, l.v])).buffer);
  return Buffer.concat([head, lms, pixels]);
}

suite('native frame writer', () => {
  let dir = '';
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'neontag-frame-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const exe = (): string => path.join(dir, 'frame');
  const write = (cases: Case[]): Buffer => {
    writeFileSync(path.join(dir, 'in'), Buffer.concat(cases.map(serialize)));
    execFileSync(exe(), [path.join(dir, 'in'), path.join(dir, 'out')]);
    return readFileSync(path.join(dir, 'out'));
  };

  beforeAll(() => {
    execFileSync(compiler ?? 'c++', [
      '-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror', '-ffp-contract=off', `-I${CPP}`,
      path.join(CPP, 'neontag_frame.cpp'), path.join(CPP, 'neontag_outfit.cpp'), path.join(CPP, 'test/frame_cli.cpp'), '-o', exe(),
    ]);
  });

  it('computes the same descriptions as descriptor.ts and outfit.ts', () => {
    const cases = buildCases();
    const out = write(cases);

    const seen = { none: 0, full: 0, partial: 0, outfit: 0 };
    const fb = new FrameBuffer();
    let at = 0;
    cases.forEach((c, i) => {
      const size = out.readInt32LE(at);
      new Uint8Array(fb.buffer).set(out.subarray(at + 4, at + 4 + size));
      at += 4 + size;
      const frame = fb.read(size);
      // The header values frame_cli.cpp writes.
      expect(frame).toMatchObject({ generation: 3, captureMs: 1234.5, videoWidth: 1280, videoHeight: 720, inferenceMs: 17.25, delegate: 'GPU' });
      expect(frame?.poses).toHaveLength(c.poses.length);
      c.poses.forEach((lms, k) => {
        const pose = frame?.poses[k];
        const mapped = lms.map((l) => ({ ...l }));
        mapToFullFrame(mapped, { x: 0.25, y: 0.125, w: 0.5, h: 0.75 });
        expect(pose?.landmarks).toEqual(mapped);
        const expected = computeDescriptor(c.image, lms);
        const label = `case ${i} pose ${k}`;
        expect([label, pose?.light]).toEqual([label, f32or(pictureLight(c.image, lms))]);
        if (!expected) {
          seen.none++;
          expect([label, pose?.descriptor, pose?.outfit]).toEqual([label, null, null]);
          return;
        }
        const partial = isPartialView(lms, c.image.width, c.image.height);
        seen[partial ? 'partial' : 'full']++;
        expect([label, pose?.descriptorPartial]).toEqual([label, partial]);
        const outfit = describeOutfit(c.image, lms);
        if (outfit) seen.outfit++;
        expect([label, pose?.outfit && encodeOutfit(pose.outfit)]).toEqual([label, outfit && encodeOutfit(outfit)]);
        // float32 on the way; one sample more or less in any bin would be at least 1 / 81.
        const worst = Math.max(...expected.map((v, b) => Math.abs(v - (pose?.descriptor?.[b] ?? NaN))));
        expect([label, worst < 1e-6]).toEqual([label, true]);
      });
    });
    expect(at).toBe(out.length);
    // The random poses cover every path.
    expect(Math.min(seen.none, seen.full, seen.partial, seen.outfit)).toBeGreaterThan(20);
  });

  it('finds the known descriptions of outfit.cases.json', () => {
    const cases = OUTFIT_CASES.map((c): Case => {
      const { image, landmarks } = drawOutfitCase(c);
      return { image, poses: [landmarks], layout: 'bgra-padded' };
    });
    const out = write(cases);
    const fb = new FrameBuffer();
    let at = 0;
    for (const c of OUTFIT_CASES) {
      const size = out.readInt32LE(at);
      new Uint8Array(fb.buffer).set(out.subarray(at + 4, at + 4 + size));
      at += 4 + size;
      const pose = fb.read(size)?.poses[0];
      expect([c.name, pose?.outfit ? encodeOutfit(pose.outfit) : null, pose?.light]).toEqual([c.name, c.outfit, f32or(c.light)]);
    }
  });

  it('carries how people were found, their boxes, and the work of the person finder', () => {
    const c = buildCases().find((x) => x.poses.length === 4 && x.poses.slice(0, 3).every((lms) => computeDescriptor(x.image, lms)));
    if (!c) throw new Error('no picture with three readable people');
    const out = write([c, { ...c, finder: true }]);
    const fb = new FrameBuffer();
    const frames = [0, out.readInt32LE(0) + 4].map((at) => {
      const size = out.readInt32LE(at);
      new Uint8Array(fb.buffer).set(out.subarray(at + 4, at + 4 + size));
      return fb.read(size);
    });
    expect(frames[0]?.finder).toEqual({ every: 2, poseMs: 30.5, detectorMs: 20.25, cropMs: 10.125 });
    for (const p of frames[0]?.poses ?? []) expect([p.box, p.cropped, p.guessed]).toEqual([undefined, undefined, undefined]);
    // The picture shows x .25 to .75 and y .125 to .875 of the camera picture.
    const box = { x: 0.5, y: 0.3125, w: 0.0625, h: 0.375 };
    const [skeleton, crop, guessed] = frames[1]?.poses ?? [];
    const plain = frames[0]?.poses ?? [];
    expect(skeleton).toEqual({ ...plain[0], box });
    expect(crop).toEqual({ ...plain[1], box, cropped: true });
    expect(guessed).toEqual({ ...plain[2], box, guessed: true, descriptor: null, descriptorPartial: false, outfit: null, light: null });
  });

  it('agrees on the layout constants', () => {
    const h = readFileSync(path.join(CPP, 'neontag_frame.h'), 'utf8');
    expect(h).toContain(`#define NT_MAX_POSES ${MAX_POSES}\n`);
    expect(FRAME_CAPACITY).toBe(16 * 8 + 8 * ((33 * 4 + 1 + 56 + 1 + 5) * 4 + 72));
  });
});
