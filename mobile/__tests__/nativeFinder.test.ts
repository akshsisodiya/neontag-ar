/**
 * Golden test of modules/neontag-native/cpp/neontag_finder.cpp: the same pictures go through the C++ code (compiled for this computer) and
 * through client/src/ar/personFinder.ts; both must find the same people in the same places.
 *
 * @jest-environment node
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  FINDER_CASES,
  PACE_CASES,
  drawFigure,
  playFinder,
  playPace,
  type BoxRow,
  type Figure,
  type FinderCase,
  type FinderPicture,
  type FinderResult,
  type PaceStep,
} from '../../client/src/ar/finder-cases';
import { PersonFinder } from '../../client/src/ar/personFinder';
import { rng } from '../../client/src/ar/test-helpers';
import type { Landmark } from '../src/logic';

const CPP = path.join(__dirname, '../modules/neontag-native/cpp');
const compiler = ['c++', 'g++', 'clang++'].find((c) => spawnSync(c, ['--version']).status === 0);
// Never skipped silently in CI.
const suite = compiler || process.env.CI ? describe : describe.skip;

type Played = Pick<FinderCase, 'size' | 'pictures' | 'results'>;

const numbers = (people: Landmark[][]): number[] => [people.length, ...people.flat().flatMap((l) => [l.x, l.y, l.z, l.v])];

/** The closer look is drawn where the web app's code asks for it: another place there changes the result. */
function serializeFinder({ size: [W, H], pictures, results }: Played): string {
  const all: number[] = [W, H, pictures.length];
  pictures.forEach((p, i) => {
    const at = results[i].crop;
    all.push(p.reset ? 1 : 0, p.move ? 1 : 0, ...(p.move ?? []), p.run ? 1 : 0, p.boxes?.length ?? 0, ...(p.boxes ?? []).flat());
    all.push(...numbers((p.skeletons ?? []).map((f) => drawFigure(f, W, H))));
    all.push(...numbers(at ? (p.crop ?? []).map((f) => drawFigure(f, at[2], at[2], at[0], at[1])) : []));
  });
  return `F ${all.join(' ')}\n`;
}

function serializePace(steps: readonly PaceStep[]): string {
  return `P ${[steps.length, ...steps.flatMap((s) => s.slice(0, 5))].join(' ')}\n`;
}

/** Film of people who walk about, badly found: more situations than the cases have. */
function film(seed: number): Played {
  const r = rng(seed);
  const pick = (lo: number, hi: number): number => lo + r() * (hi - lo);
  const sizes: Array<[number, number]> = [[640, 360], [360, 640], [400, 380], [320, 180]];
  const size = sizes[seed % sizes.length];
  const [W, H] = size;
  const people = Array.from({ length: 1 + Math.floor(pick(0, 9)) }, () => ({
    x: pick(0, W), y: pick(0, H * 0.5), h: pick(20, H * 0.9), dx: pick(-9, 9), side: r() < 0.5 ? 1 : -1,
  }));
  const finder = new PersonFinder();
  finder.begin(W, H);
  const tiles = [finder.tile(0), finder.tile(1)];
  const pictures: FinderPicture[] = [];
  for (let k = 0; k < 25; k++) {
    const boxes: BoxRow[] = [];
    const skeletons: Figure[] = [];
    const crop: Figure[] = [];
    const picture: FinderPicture = { run: r() < 0.6, boxes, skeletons, crop };
    if (r() < 0.03) picture.reset = true;
    if (r() < 0.06) picture.move = [pick(0.5, 2), pick(-100, 100), pick(0.5, 2), pick(-60, 60)];
    for (const p of people) {
      p.x += p.dx + pick(-3, 3);
      if (picture.move) {
        p.x = picture.move[0] * p.x + picture.move[1];
        p.y = picture.move[2] * p.y + picture.move[3];
        p.h *= picture.move[2];
      }
      const f: Figure = [p.x + pick(-2, 2), p.y + pick(-2, 2), p.h * pick(0.95, 1.05), p.side, pick(0.2, 1)];
      const w = p.h * pick(0.25, 0.5);
      for (const tile of [0, 1]) {
        if (r() >= 0.6) continue;
        // Nearly always only what the tile shows, like the detector; now and then more.
        const t = r() < 0.9 ? tiles[tile] : { x0: 0, y0: 0, x1: W, y1: H };
        const b = [Math.max(t.x0, p.x - w / 2 + pick(-3, 3)), Math.max(t.y0, p.y), Math.min(t.x1, p.x + w / 2), Math.min(t.y1, p.y + p.h)];
        if (b[2] > b[0] && b[3] > b[1]) boxes.push([tile, b[0], b[1], b[2], b[3], pick(0.2, 1)]);
      }
      if (r() < 0.3 && skeletons.length < 4) skeletons.push(f);
      else if (r() < 0.3 && crop.length < 2) crop.push(f);
    }
    if (r() < 0.2) boxes.push([Math.floor(pick(0, 2)), pick(0, W - 50), pick(0, H - 50), pick(W - 50, W), pick(H - 50, H), pick(0.2, 1)]);
    pictures.push(picture);
  }
  return { size, pictures, results: playFinder({ size, pictures }) };
}

/** Equal but for the last digit of the rounding to 1/100 px. */
function expectSame(label: string, is: FinderResult[], should: FinderResult[]): void {
  const shape = (r: FinderResult[]): unknown => r.map(({ tiles, crop, people }) => [tiles, crop?.map((v) => v + 0), people.map((p) => [p[0], p[1]])]);
  expect([label, shape(is)]).toEqual([label, shape(should)]);
  const places = (r: FinderResult[]): number[] => r.flatMap(({ people }) => people.flatMap((p) => [...p[2], ...p[3]]));
  const other = places(should);
  const worst = places(is).reduce((most, v, i) => Math.max(most, Math.abs(v - other[i])), 0);
  expect([label, worst < 0.0051 + 1e-6]).toEqual([label, true]);
}

suite('native person finder', () => {
  let dir = '';
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'neontag-finder-'));
    execFileSync(compiler ?? 'c++', [
      '-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror', '-ffp-contract=off', `-I${CPP}`,
      path.join(CPP, 'neontag_finder.cpp'), path.join(CPP, 'test/finder_cli.cpp'), '-o', path.join(dir, 'finder'),
    ]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const play = <T>(input: string[]): T[] =>
    execFileSync(path.join(dir, 'finder'), { input: input.join(''), maxBuffer: 1 << 28 })
      .toString()
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as T);

  it('finds the known people of personFinder.cases.json', () => {
    const out = play<FinderResult[]>(FINDER_CASES.map(serializeFinder));
    expect(out).toHaveLength(FINDER_CASES.length);
    FINDER_CASES.forEach((c, i) => expectSame(c.name, out[i], c.results));
  });

  it('finds the same people as the web app in made-up films', () => {
    const films = Array.from({ length: 300 }, (_, i) => film(i + 1));
    const out = play<FinderResult[]>(films.map(serializeFinder));
    films.forEach((f, i) => expectSame(`film ${i + 1}`, out[i], f.results));
    // The films cover every way to be found.
    const all = films.flatMap((f) => f.results.flatMap((r) => r.people.map((p) => `${p[0]} ${p[1]}`)));
    for (const kind of ['skeleton true', 'crop true', 'box true', 'box false']) expect(all.filter((k) => k === kind).length).toBeGreaterThan(100);
  });

  it('runs as often as the web app', () => {
    const r = rng(7);
    const random = Array.from({ length: 200 }, () =>
      Array.from({ length: 12 }, (): PaceStep => [1 + Math.floor(r() * 400), 20 + r() * 300, r() * 120, r() * 200, r() * 80, 0]),
    );
    const all = [...PACE_CASES.map((c) => c.steps), ...random];
    const out = play<number[]>(all.map(serializePace));
    PACE_CASES.forEach((c, i) => expect([c.name, out[i]]).toEqual([c.name, c.steps.map((s) => s[5])]));
    all.forEach((steps, i) => expect([i, out[i]]).toEqual([i, playPace(steps)]));
    expect(new Set(out.flat())).toEqual(new Set([0, 1, 2, 3]));
  });
});

describe('person detector in the apps', () => {
  const read = (file: string): string => readFileSync(path.join(CPP, '..', file), 'utf8');

  it('has the same settings in C++ and Kotlin', () => {
    const h = read('cpp/neontag_finder.h');
    const kotlin = ['PersonDetector', 'PersonFinder', 'PersonSearch'].map((f) => read(`android/src/main/java/com/neontag/nativemodules/vision/${f}.kt`)).join('\n');
    const pairs = {
      NT_TILE_SIZE: 'TILE_SIZE', NT_CROP_SIZE: 'CROP_SIZE', NT_FINDER_MAX_BOXES: 'MAX_BOXES', NT_FINDER_MIN_SCORE: 'MIN_SCORE',
      NT_CROP_MAX_POSES: 'CLOSER_POSES', NT_CROP_CONFIDENCE: 'CROP_CONFIDENCE', NT_FINDER_AFTER: 'LOAD_AFTER', NT_FINDER_OFF: 'OFF',
    };
    for (const [c, k] of Object.entries(pairs)) {
      const value = new RegExp(`#define ${c} \\(?([-\\d.]+f?)\\)?\n`).exec(h)?.[1];
      expect([c, value]).toEqual([c, expect.any(String)]);
      expect([k, new RegExp(`const val ${k} = (\\S+)\n`).exec(kotlin)?.[1]]).toEqual([k, value]);
    }
  });

  it('is one file, named alike everywhere and with its licence', () => {
    const file = 'efficientdet_lite0_int8_v1';
    const used = ['NeonTagNative.podspec', 'android/build.gradle', 'ios/PoseDetector.swift', 'android/src/main/java/com/neontag/nativemodules/vision/PersonDetector.kt'];
    for (const f of used) expect([f, read(f).includes(file)]).toEqual([f, true]);
    const notices = read('notices/third-party-notices.txt');
    expect(notices).toContain(`${file}.tflite`);
    expect(notices).toContain('TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION');
    const model = path.join(__dirname, `../../client/public/models/${file}.tflite`);
    // The installation goes on without it when the download fails.
    if (existsSync(model)) expect(notices).toContain(createHash('sha256').update(readFileSync(model)).digest('hex'));
  });
});
