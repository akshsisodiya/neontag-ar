import { describe, expect, it } from 'vitest';
import type { AnyWeaponId } from '../../../shared/constants';
import type { HudRenderState } from '../types';
import { ColorTable } from './color';
import type { GfxImage, GfxKey, GfxLayer, GfxManifest } from './gfx';
import { GFX_MANIFESTS, GfxStore } from './gfx';
import { GunView, gunReferenceSize, reloadDip, switchDrop, switchShowsNew } from './gun';
import { Rng } from './rng';
import { SpriteCache } from './sprites';
import type { DrawImageCall } from './test-helpers';
import { MockCanvas, mockCanvasFactory } from './test-helpers';

describe('weapon animation curves', () => {
  it('reload dips down, holds, and comes back up', () => {
    expect(reloadDip(0)).toBe(0);
    expect(reloadDip(0.5)).toBe(1);
    expect(reloadDip(1)).toBe(0);
    expect(reloadDip(0.11)).toBeGreaterThan(0);
    expect(reloadDip(0.11)).toBeLessThan(1);
    expect(reloadDip(0.9)).toBeGreaterThan(0);
    expect(reloadDip(-1)).toBe(0);
  });

  it('switch lowers the old gun then raises the new one', () => {
    expect(switchDrop(0)).toBe(0);
    // Fully lowered at the midpoint, where the weapons are swapped.
    expect(switchDrop(0.5)).toBe(1);
    expect(switchDrop(0.49)).toBeGreaterThan(0.9);
    expect(switchDrop(0.75)).toBeGreaterThan(0);
    expect(switchDrop(0.75)).toBeLessThan(1);
    expect(switchDrop(1)).toBeCloseTo(0, 9);
    expect(switchShowsNew(0.49)).toBe(false);
    expect(switchShowsNew(0.5)).toBe(true);
  });

  it('scales the gun with the screen, within limits', () => {
    expect(gunReferenceSize(390, 844)).toBeCloseTo(0.64 * 390, 9);
    // Landscape: smaller relative to the short side (less of the view covered), continuous at the square aspect.
    expect(gunReferenceSize(844, 390)).toBeCloseTo(0.5 * 390, 9);
    expect(gunReferenceSize(500, 500)).toBeCloseTo(0.64 * 500, 9);
    expect(gunReferenceSize(600, 400)).toBeCloseTo((0.64 - 0.14 * 0.5) * 400, 9);
    expect(gunReferenceSize(844, 390)).toBeLessThan(gunReferenceSize(390, 844));
    expect(gunReferenceSize(100, 100)).toBe(170);
    expect(gunReferenceSize(3000, 3000)).toBe(420);
  });
});

describe('GunView with rendered layers', () => {
  const W = 844;
  const H = 390;
  const G = gunReferenceSize(W, H);
  const layer = (name: string, extra: Partial<GfxLayer>): GfxLayer => ({ name, file: `${name}.webp`, x: 0.1, y: 0.2, w: 0.4, h: 0.5, px: [40, 50], pivot: [0.3, 0.4], rest: 1, ...extra });
  const kick: GfxKey[] = [
    [0, 0, 0, 0, 1, 1, 'linear'],
    [30, 0.1, 0.05, 0, 1.1, 1, 'linear'],
    [100, 0, 0, 0, 1, 1, 'linear'],
  ];
  const swap: GfxKey[] = [
    [0, 0, 0, 0, 1, 0, 'linear'],
    [0.3, 0.2, 0.3, 1, 1.2, 1, 'hold'],
    [0.6, 0, 0, 0, 1, 0, 'hold'],
    [1, 0, 0, 0, 1, 0, 'linear'],
  ];
  const manifest: GfxManifest = {
    id: 'blaster',
    kind: 'gun',
    refPx: 100,
    bytes: 1,
    points: { muzzle: [0.15, 0.2], grip: [0.4, 0.7] },
    pose: { dipX: 0, dipY: 0.1, rot: 0 },
    // Widths tell the layers apart in the recorded draw calls.
    layers: [layer('frame', {}), layer('slide', { w: 0.3, px: [30, 50], fire: kick }), layer('cell', { w: 0.2, px: [20, 50], rest: 0, reload: swap }), layer('label', { w: 0.1, px: [10, 50], hideMirrored: true })],
  };
  const hud = (patch: Partial<HudRenderState> = {}): HudRenderState => ({
    crosshair: 'idle',
    weapon: 'blaster',
    zoom: 1,
    reloading: null,
    switching: null,
    lowHealth: 0,
    dead: false,
    protected: false,
    showSkeleton: false,
    showWeapon: true,
    reducedMotion: false,
    ...patch,
  });
  const makeStore = (fail = false): GfxStore =>
    new GfxStore(
      new Map([['blaster', manifest]]),
      new Map(manifest.layers.map((l) => [l.file, l.file])),
      async () => {
        if (fail) throw new Error('offline');
        return new MockCanvas(40, 50) as unknown as GfxImage;
      },
      async () => undefined,
    );
  const makeView = (store: GfxStore): GunView => {
    const v = new GunView(mockCanvasFactory, new ColorTable(), new SpriteCache(mockCanvasFactory), new Rng(1), store);
    v.resize(W, H, 2);
    return v;
  };
  const screen = new MockCanvas(W, H);
  const drawn = (v: GunView, now: number): DrawImageCall[] => {
    const ctx = screen.getContext('2d');
    if (!ctx) throw new Error('no context');
    ctx.clearImages();
    v.draw(ctx as unknown as CanvasRenderingContext2D, now, { x: 0, y: 0 });
    return ctx.images.slice();
  };
  const width = (c: DrawImageCall): number => Math.round((c.w / G) * 100) / 100;

  it('draws no gun until the sprites are decoded, then the layers', async () => {
    const store = makeStore();
    const v = makeView(store);
    v.update(1000, 0.016, hud());
    expect(drawn(v, 1000)).toHaveLength(0);
    // Already where the gun will be: shots fired now start there.
    const early = v.muzzle({ x: 0, y: 0 });
    await store.load();
    v.update(1016, 0.016, hud());
    const calls = drawn(v, 1016);
    expect(calls.map(width)).toEqual([0.4, 0.3, 0.1]);
    // It comes up from below instead of popping in, and ends where the shots started.
    const low = v.muzzle({ x: 0, y: 0 }).y;
    expect(low).toBeGreaterThan(early.y + 0.5 * G);
    let last = low;
    for (let t = 1032; t < 1600; t += 16) {
      v.update(t, 0, hud());
      const y = v.muzzle({ x: 0, y: 0 }).y;
      expect(y).toBeLessThan(last + 1);
      last = y;
    }
    v.update(1000, 0, hud());
    expect(last).toBeCloseTo(early.y, -1);
    // Scaled once to the exact device size.
    expect(calls[0].srcW).toBe(Math.round(0.4 * G * 2));
  });

  it('fades a late gun in with reduced motion', async () => {
    const store = makeStore();
    const v = makeView(store);
    const calm = hud({ reducedMotion: true });
    v.update(1000, 0.016, calm);
    const at = v.muzzle({ x: 0, y: 0 });
    await store.load();
    const alpha = [1016, 1060, 1300].map((t) => {
      v.update(t, 0, calm);
      expect(v.muzzle({ x: 0, y: 0 })).toEqual(at);
      return drawn(v, t)[0].alpha;
    });
    expect(alpha[0]).toBe(0);
    expect(alpha[1]).toBeGreaterThan(0);
    expect(alpha[1]).toBeLessThan(1);
    expect(alpha[2]).toBe(1);
  });

  it('gives the decoded images back and stretches the old copies while it needs them again', async () => {
    const store = makeStore();
    await store.load();
    const v = makeView(store);
    expect(store.ready('blaster')).toBe(false);
    v.update(1000, 0, hud());
    expect(drawn(v, 1000).map(width)).toEqual([0.4, 0.3, 0.1]);
    // Only the position depends on the width here: same copies.
    v.resize(W + 40, H, 2);
    const G2 = gunReferenceSize(600, 300);
    v.resize(600, 300, 2);
    v.update(1016, 0, hud());
    const old = drawn(v, 1016);
    expect(old.map((c) => Math.round((c.w / G2) * 100) / 100)).toEqual([0.4, 0.3, 0.1]);
    expect(old[0].srcW).toBe(Math.round(0.4 * G * 2));
    await new Promise((r) => setTimeout(r, 0));
    v.update(1032, 0, hud());
    const fresh = drawn(v, 1032);
    expect(fresh[0].srcW).toBe(Math.round(0.4 * G2 * 2));
    // In place at once: no second raise.
    expect(fresh[0].cy).toBeCloseTo(old[0].cy, 0);
    expect(old[0].srcW).not.toBe(0);
    expect(store.ready('blaster')).toBe(false);
  });

  it('every shipped gun drops out of the view around the crosshair while it is reloaded', () => {
    for (const [id, m] of GFX_MANIFESTS) {
      if (m.kind !== 'gun') continue;
      const v = new GunView(mockCanvasFactory, new ColorTable(), new SpriteCache(mockCanvasFactory), new Rng(1), new GfxStore());
      v.resize(W, H, 2);
      const at = (reloading: number | null) => {
        v.update(1000, 0, hud({ weapon: id as AnyWeaponId, reloading, reducedMotion: true }));
        return v.muzzle({ x: 0, y: 0 });
      };
      const rest = at(null).y;
      const pose = m.pose!;
      const [gx, gy] = m.points.grip;
      // Upper corners of the picture under the reload pose.
      const top = Math.min(...m.layers.filter((l) => l.rest > 0).map((l) => l.y));
      const left = Math.min(...m.layers.filter((l) => l.rest > 0).map((l) => l.x));
      const corner = (x: number): number => gy + pose.dipY + (x - gx) * Math.sin(pose.rot) + (top - gy) * Math.cos(pose.rot);
      for (const p of [0.25, 0.4, 0.7]) expect(at(p).y - rest, `${id} at ${p}`).toBeGreaterThan(0.1 * G);
      expect(Math.min(corner(left), corner(gx)) - top, id).toBeGreaterThan(0.1);
    }
  });

  it('keeps shooting when the sprites cannot be loaded: burst, recoil and muzzle without a gun', async () => {
    const store = makeStore(true);
    await store.load();
    const v = makeView(store);
    v.update(1000, 0.016, hud());
    v.fire('blaster', 1000);
    v.update(1016, 0.016, hud());
    expect(drawn(v, 1016).length).toBeGreaterThan(0);
    const m = v.muzzle({ x: 0, y: 0 });
    expect(m.x).toBeGreaterThan(W / 2);
    expect(m.x).toBeLessThan(W);
    expect(m.y).toBeGreaterThan(H / 2);
    expect(m.y).toBeLessThan(H);
    // Even without a manifest.
    const bare = makeView(new GfxStore(new Map(), new Map()));
    bare.update(1000, 0.016, hud());
    bare.fire('blaster', 1000);
    expect(drawn(bare, 1010).length).toBeGreaterThan(0);
    const b = bare.muzzle({ x: 0, y: 0 });
    expect(b.x > W / 2 && b.x < W && b.y > H / 2 && b.y < H).toBe(true);
  });

  it('places the muzzle from the manifest and mirrors it for left-handed players', async () => {
    const store = makeStore();
    await store.load();
    const v = makeView(store);
    v.update(1000, 0.016, hud({ reducedMotion: true }));
    const m = v.muzzle({ x: 0, y: 0 });
    expect(m.x).toBeCloseTo(W / 2 + 0.15 * G, 6);
    expect(m.y).toBeCloseTo(H / 2 + 0.2 * G, 6);
    v.update(1016, 0.016, hud({ reducedMotion: true, leftHanded: true }));
    expect(v.muzzle({ x: 0, y: 0 }).x).toBeCloseTo(W / 2 - 0.15 * G, 6);
    // Readable text is left out of the mirrored gun.
    expect(drawn(v, 1016).map(width)).toEqual([0.4, 0.3]);
  });

  it('plays the fire and reload tracks of single layers', async () => {
    const store = makeStore();
    await store.load();
    const v = makeView(store);
    v.update(1000, 0.016, hud());
    v.fire('blaster', 1000);
    v.update(1030, 0, hud());
    // The slide is 10 % larger at the end of its kick; the frame is not (each may be followed by its lit copy).
    expect(drawn(v, 1030).map(width)).toEqual(expect.arrayContaining([0.4, 0.33]));
    v.update(3000, 0, hud({ reloading: 0.4 }));
    expect(drawn(v, 3000).map(width)).toEqual([0.4, 0.3, 0.24, 0.1]);
    v.update(3016, 0, hud({ reloading: 0.8 }));
    expect(drawn(v, 3016).map(width)).toEqual([0.4, 0.3, 0.1]);
    // Reduced motion: the parts keep still.
    v.update(3032, 0, hud({ reloading: 0.4, reducedMotion: true }));
    expect(drawn(v, 3032).map(width)).toEqual([0.4, 0.3, 0.1]);
  });

  it('turns a disc in its own plane and adds the spin of a shot to its idle turn', async () => {
    const idle: GfxKey[] = [
      [0, 0, 0, 0, 1, 1, 'linear'],
      [4000, 0, 0, 2 * Math.PI, 1, 1, 'linear'],
    ];
    const fire: GfxKey[] = [
      [0, 0, 0, 0, 1, 1, 'linear'],
      [100, 0, 0, 0.5 * Math.PI, 1, 1, 'hold'],
      [1000, 0, 0, 0.5 * Math.PI, 1, 1, 'linear'],
    ];
    // Drawn twice as wide as high: a quarter turn maps the image's x axis onto the short side.
    const disc = layer('disc', { x: 0.1, y: 0.15, pivot: [0.3, 0.4], plane: [Math.SQRT2, 0, 0, Math.SQRT1_2], idle, fire });
    const m: GfxManifest = { ...manifest, layers: [disc] };
    const store = new GfxStore(new Map([['blaster', m]]), new Map([[disc.file, disc.file]]), async () => new MockCanvas(40, 50) as unknown as GfxImage);
    await store.load();
    const v = makeView(store);
    v.update(4000, 0, hud());
    expect(width(drawn(v, 4000)[0])).toBe(0.4);
    v.update(5000, 0, hud());
    expect(width(drawn(v, 5000)[0])).toBe(0.2);
    // The shot turns it by another quarter: half a turn in all.
    v.fire('blaster', 4900);
    expect(width(drawn(v, 5000)[0])).toBe(0.4);
  });
});
