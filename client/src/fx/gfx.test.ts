import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { GfxImage, GfxKey, GfxLayer, GfxManifest } from './gfx';
import { GfxStore, createGfxPose, sampleTrack, trackEnd } from './gfx';
import { GFX_MANIFESTS, GFX_URLS } from './gfxFiles';

const DIR = fileURLToPath(new URL('../assets/gfx/', import.meta.url));
/** Issue #66: total download of every sprite. The memory budget is checked in memory.test.ts. */
const MAX_BYTES = 1_000_000;

/** Width and height from a WebP header (VP8 / VP8L / VP8X). */
function webpSize(b: Buffer): [number, number] {
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  if (kind === 'VP8L') {
    const v = b.readUInt32LE(21);
    return [(v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1];
  }
  return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
}

function checkTrack(name: string, keys: readonly GfxKey[], end?: number): void {
  expect(keys.length, name).toBeGreaterThan(0);
  expect(keys[0][0], name).toBe(0);
  for (let i = 0; i < keys.length; i++) {
    expect(keys[i].slice(0, 6).every((v) => Number.isFinite(v)), `${name} key ${i}`).toBe(true);
    expect(['linear', 'in', 'out', 'inout', 'hold']).toContain(keys[i][6]);
    if (i > 0) expect(keys[i][0], `${name} key ${i} in order`).toBeGreaterThan(keys[i - 1][0]);
  }
  if (end !== undefined) expect(trackEnd(keys), name).toBe(end);
}

describe('rendered sprites', () => {
  it('ships a consistent manifest for every asset', () => {
    expect([...GFX_MANIFESTS.keys()].sort()).toEqual(['blaster', 'crystal', 'drone', 'fx', 'nova', 'rail', 'rifle']);
    for (const [id, m] of GFX_MANIFESTS) {
      expect(existsSync(`${DIR}${id}.json`), id).toBe(true);
      expect(m.layers.length).toBeGreaterThan(0);
      if (m.kind === 'gun') {
        // Barrel up and left of the grip, both right of / below the centre.
        expect(m.points.muzzle[0]).toBeLessThan(m.points.grip[0]);
        expect(m.points.muzzle[1]).toBeLessThan(m.points.grip[1]);
        expect(m.points.muzzle[0]).toBeGreaterThan(0);
        expect(m.points.muzzle[1]).toBeGreaterThan(0);
        // The engine's reload cues fall into the time the loose cell is on its way.
        expect(m.cell !== undefined, id).toBe(m.layers.some((l) => l.name === 'loose'));
        if (m.cell) {
          expect(m.cell.in > (m.cell.out ?? 0) && m.cell.in < 1, id).toBe(true);
          expect(m.cell.at.every((v) => v > 0 && v < 1), id).toBe(true);
        }
      }
      for (const l of m.layers) {
        const where = `${id}/${l.name}`;
        expect(GFX_URLS.has(l.file), `${where}: image missing`).toBe(true);
        const frames = l.frames ?? { count: 1, cols: 1 };
        const rows = Math.ceil(frames.count / frames.cols);
        if (id !== 'fx') expect(frames.count % frames.cols, `${where}: empty cells are decoded too`).toBe(0);
        expect(webpSize(readFileSync(DIR + l.file)), where).toEqual([l.px[0] * frames.cols, l.px[1] * rows]);
        expect(l.w * m.refPx, where).toBeCloseTo(l.px[0], 1);
        expect(l.h * m.refPx, where).toBeCloseTo(l.px[1], 1);
        if (l.fire) checkTrack(`${where} fire`, l.fire);
        if (l.idle) checkTrack(`${where} idle`, l.idle);
        // A reload ends in the rest state: no jump when the track stops.
        if (l.reload) {
          checkTrack(`${where} reload`, l.reload, 1);
          const end = l.reload[l.reload.length - 1];
          expect(end[5], where).toBe(l.rest);
          if (l.rest > 0) expect(end.slice(1, 5), where).toEqual([0, 0, 0, 1]);
        }
      }
    }
  });

  it('has no orphaned images no empty cells, and stays within the download budget', () => {
    const used = new Set([...GFX_MANIFESTS.values()].flatMap((m) => m.layers.map((l) => l.file)));
    const files = readdirSync(DIR).filter((f) => f.endsWith('.webp'));
    expect(files.filter((f) => !used.has(f))).toEqual([]);
    expect(files.reduce((sum, f) => sum + statSync(DIR + f).size, 0)).toBeLessThan(MAX_BYTES);
  });
});

describe('sampleTrack', () => {
  const keys: GfxKey[] = [
    [0, 0, 0, 0, 1, 1, 'linear'],
    [100, 0.2, -0.4, 1, 1.5, 1, 'linear'],
    [200, 0, 0, 0, 1, 0, 'hold'],
  ];
  const out = createGfxPose();

  it('interpolates between keys', () => {
    expect(sampleTrack(keys, 50, out)).toEqual({ dx: 0.1, dy: -0.2, rot: 0.5, scale: 1.25, alpha: 1 });
  });

  it('holds until a hold key is reached and clamps at both ends', () => {
    expect(sampleTrack(keys, 199, out)).toMatchObject({ dx: 0.2, alpha: 1 });
    expect(sampleTrack(keys, 200, out)).toMatchObject({ dx: 0, alpha: 0 });
    expect(sampleTrack(keys, 9999, out).alpha).toBe(0);
    expect(sampleTrack(keys, -5, out)).toMatchObject({ dx: 0, scale: 1 });
  });
});

describe('GfxStore', () => {
  const layer = (file: string): GfxLayer => ({ name: file, file, x: 0, y: 0, w: 1, h: 1, px: [4, 4], pivot: [0, 0], rest: 1 });
  const asset = (id: string, ...files: string[]): [string, GfxManifest] => [id, { id, kind: 'prop', refPx: 4, bytes: 1, points: {}, layers: files.map(layer) }];
  const img = { width: 4, height: 4 } as GfxImage;
  const urlsOf = (...f: string[]): Map<string, string> => new Map(f.map((x) => [x, `/${x}`]));

  it('loads every image once and counts completed assets', async () => {
    const loader = vi.fn(async () => img);
    const store = new GfxStore(new Map([asset('a', 'a1', 'a2'), asset('b', 'b1')]), urlsOf('a1', 'a2', 'b1'), loader);
    expect(store.ready('a')).toBe(false);
    expect(store.image(layer('a1'))).toBeNull();
    await Promise.all([store.load(), store.load()]);
    expect(loader).toHaveBeenCalledTimes(3);
    expect(store.ready('a') && store.ready('b')).toBe(true);
    expect(store.version).toBe(2);
    await store.load();
    expect(loader).toHaveBeenCalledTimes(3);
    expect(store.version).toBe(2);
  });

  it('frees a released asset, keeps it out of load() and decodes it again on request', async () => {
    const close = vi.fn();
    const loader = vi.fn(async () => ({ width: 4, height: 4, close }) as unknown as GfxImage);
    const store = new GfxStore(new Map([asset('a', 'a1', 'a2'), asset('b', 'b1')]), urlsOf('a1', 'a2', 'b1'), loader);
    await store.load();
    store.request('a'); // not released: nothing to do
    store.release('a');
    expect(close).toHaveBeenCalledTimes(2);
    expect(store.ready('a')).toBe(false);
    expect(store.ready('b')).toBe(true);
    await store.load();
    expect(loader).toHaveBeenCalledTimes(3);
    store.request('a');
    store.request('a');
    await store.load();
    expect(loader).toHaveBeenCalledTimes(5);
    expect(store.ready('a')).toBe(true);
    expect(store.version).toBe(3);
  });

  it('never rejects: a failing image is retried, then left out, and a later load() tries again', async () => {
    let broken = true;
    const loader = vi.fn(async (url: string) => {
      if (broken && url === '/a2') throw new Error('offline');
      return img;
    });
    const store = new GfxStore(new Map([asset('a', 'a1', 'a2'), asset('b', 'b1'), asset('c', 'unknown')]), urlsOf('a1', 'a2', 'b1'), loader, async () => undefined);
    await store.load();
    expect(loader).toHaveBeenCalledTimes(5);
    expect(store.ready('a')).toBe(false);
    expect(store.ready('b')).toBe(true);
    expect(store.ready('c')).toBe(false);
    expect(store.ready('nothing')).toBe(false);
    broken = false;
    await store.load();
    expect(store.ready('a')).toBe(true);
    expect(store.version).toBe(2);
  });

  it('says when an asset was given up, and request() tries it again', async () => {
    let broken = true;
    const loader = vi.fn(async () => {
      if (broken) throw new Error('offline');
      return img;
    });
    const store = new GfxStore(new Map([asset('a', 'a1')]), urlsOf('a1'), loader, async () => undefined);
    expect(store.failed('a')).toBe(false);
    await store.load();
    expect(store.failed('a')).toBe(true);
    store.request('a');
    expect(store.failed('a')).toBe(false); // on its way again
    await store.load();
    expect(store.failed('a')).toBe(true);
    // Given back while it was failed: nothing to report, and request() still works.
    store.release('a');
    expect(store.failed('a')).toBe(false);
    broken = false;
    store.request('a');
    await store.load();
    await new Promise((r) => setTimeout(r, 0));
    expect(store.ready('a')).toBe(true);
    expect(store.failed('a')).toBe(false);
  });
});
