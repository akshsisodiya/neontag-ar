import { describe, expect, it } from 'vitest';
import { WEAPON_IDS, WEAPONS } from '../../../shared/constants';
import type { HudRenderState } from '../types';
import { ColorTable } from './color';
import type { GfxImage, GfxKey, GfxLayer, GfxManifest } from './gfx';
import { GfxStore } from './gfx';
import { GunView, gunReferenceSize, reloadDip, switchDrop, switchShowsNew } from './gun';
import { bevelRect, buildGunModel, extrude, faceNormal, modelBounds, ngon, placePoint, project, shadeModel } from './gunModel';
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

describe('procedural gun models', () => {
  it('builds three distinct weapons with emissive accent parts', () => {
    const lengths: number[] = [];
    for (const id of WEAPON_IDS) {
      const m = buildGunModel(id, WEAPONS[id].accent);
      expect(m.id).toBe(id);
      expect(m.parts.length).toBeGreaterThan(10);
      expect(m.parts.some((p) => p.emissive)).toBe(true);
      expect(m.parts.some((p) => !p.emissive)).toBe(true);
      lengths.push(m.muzzle.z);
      // The muzzle is the front-most point of the model.
      let maxZ = -Infinity;
      for (const p of m.parts) for (const v of p.verts) maxZ = Math.max(maxZ, v.z);
      expect(m.muzzle.z).toBeGreaterThanOrEqual(maxZ - 0.05);
    }
    // Distinct silhouettes: compact pistol < rifle < long rail lance.
    expect(lengths[0]).toBeLessThan(lengths[1]);
    expect(lengths[1]).toBeLessThan(lengths[2]);
  });

  it('projects to finite, visible faces in front of the camera', () => {
    for (const id of WEAPON_IDS) {
      const m = buildGunModel(id, WEAPONS[id].accent);
      const focal = m.focal * 250;
      const b = modelBounds(m, focal);
      expect(Number.isFinite(b.minX + b.maxX + b.minY + b.maxY)).toBe(true);
      expect(b.maxX - b.minX).toBeGreaterThan(50);
      const faces = shadeModel(m, focal, -b.minX, -b.minY);
      expect(faces.length).toBeGreaterThan(20);
      for (const f of faces) {
        for (const p of f.pts) {
          expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
        }
        expect(f.fill).toMatch(/^rgb\(\d+,\d+,\d+\)$/);
      }
      // The muzzle projects to the left of (towards the screen centre from) the grip.
      const v = { x: 0, y: 0, z: 0 };
      const muzzle = project(placePoint(m.muzzle, m.placement, v), focal, 0, 0, { x: 0, y: 0 });
      const grip = project(placePoint(m.grip, m.placement, v), focal, 0, 0, { x: 0, y: 0 });
      expect(muzzle.x).toBeLessThan(grip.x);
      expect(muzzle.y).toBeLessThan(grip.y);
    }
  });

  it('geometry builders produce closed convex extrusions', () => {
    const prof = bevelRect(0, 2, 0, 1, 0.2);
    expect(prof.length).toBe(8);
    const sq = bevelRect(0, 1, 0, 1, 0);
    expect(sq.length).toBe(4);
    const ex = extrude(sq, 'z', 0, 3);
    expect(ex.verts.length).toBe(8);
    expect(ex.faces.length).toBe(6);
    const hex = ngon(0, 0, 1, 6);
    expect(hex.length).toBe(6);
    for (const [x, y] of hex) expect(Math.hypot(x, y)).toBeCloseTo(1, 9);
    const n = faceNormal(
      [
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        { x: 1, y: 1, z: 0 },
      ],
      { x: 0, y: 0, z: 0 },
    );
    expect(n.x).toBe(0);
    expect(n.y).toBe(0);
    expect(Math.abs(n.z)).toBeGreaterThan(0);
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

  it('draws the procedural gun until the sprites are decoded, then the layers', async () => {
    const store = makeStore();
    const v = makeView(store);
    v.update(1000, 0.016, hud());
    expect(drawn(v, 1000)).toHaveLength(1);
    await store.load();
    v.update(1016, 0.016, hud());
    const calls = drawn(v, 1016);
    expect(calls.map(width)).toEqual([0.4, 0.3, 0.1]);
    // Scaled once to the exact device size.
    expect(calls[0].srcW).toBe(Math.round(0.4 * G * 2));
  });

  it('keeps shooting with the procedural gun when the sprites cannot be loaded', async () => {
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
