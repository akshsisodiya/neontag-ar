import { describe, expect, it } from 'vitest';
import type { AnyWeaponId } from '../../../shared/constants';
import type { HudRenderState } from '../types';
import { ColorTable } from './color';
import type { GfxImage, GfxKey, GfxLayer, GfxManifest } from './gfx';
import { GfxStore, createGfxPose, sampleTrack } from './gfx';
import { GFX_MANIFESTS } from './gfxFiles';
import { GunView, gunReferenceSize, reloadDip, switchDrop, switchShowsNew } from './gun';
import { Rng } from './rng';
import { SpriteCache } from './sprites';
import type { DrawImageCall } from './test-helpers';
import { emptyStore } from './sprites.fixture';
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
    expect(gunReferenceSize(100, 100)).toBe(150);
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

  it('says how much room it leaves for the caption under the crosshair', () => {
    const v = makeView(makeStore());
    v.update(1000, 0.016, hud());
    expect(v.room(0.2 * G)).toBe(Infinity);
    expect(v.room(0.4 * G)).toBeCloseTo(0.147 * G - 5, 5);
    v.update(1016, 0.016, hud({ zoom: 2 }));
    expect(v.room(0.4 * G)).toBe(Infinity);
  });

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

  it('gives the decoded images back and draws the old copies while it needs them again', async () => {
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

  describe('when the images cannot be decoded again after a resize', () => {
    const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
    const setup = async (from: [number, number]) => {
      const net = { broken: false, calls: 0 };
      const store = new GfxStore(
        new Map([['blaster', manifest]]),
        new Map(manifest.layers.map((l) => [l.file, l.file])),
        async (url) => {
          net.calls++;
          // One of the images arrives even then.
          if (net.broken && url !== 'frame.webp') throw new Error('offline');
          return new MockCanvas(40, 50) as unknown as GfxImage;
        },
        async () => undefined,
      );
      await store.load();
      const canvases: MockCanvas[] = [];
      const create = (w: number, h: number): HTMLCanvasElement => {
        const c = mockCanvasFactory(w, h);
        canvases.push(c as unknown as MockCanvas);
        return c;
      };
      const v = new GunView(create, new ColorTable(), new SpriteCache(mockCanvasFactory), new Rng(1), store);
      v.resize(...from, 2);
      const held = (): number => canvases.reduce((s, c) => s + c.width * c.height, 0);
      return { net, store, v, held };
    };
    const small: [number, number] = [600, 300];
    const G2 = gunReferenceSize(...small);

    it('scales the old copies down once, retries a few times, then stops', async () => {
      const { net, store, v, held } = await setup([W, H]);
      const full = held();
      net.broken = true;
      v.resize(...small, 2);
      await settle();
      net.calls = 0;
      for (let t = 1000; t < 200_000; t += 500) {
        v.update(t, 0, hud());
        await settle();
        const calls = drawn(v, t);
        // Always a whole gun with the right proportions, at the exact size, and none of the partial images is kept.
        expect(calls.map((c) => Math.round((c.w / G2) * 100) / 100)).toEqual([0.4, 0.3, 0.1]);
        if (t > 1000) expect(calls[0].srcW).toBe(Math.round(0.4 * G2 * 2));
      }
      // Three rounds of three attempts per image; the frame arrives at the first one.
      expect(net.calls).toBe(3 * (1 + 3 * 3));
      expect(store.image(manifest.layers[0])).toBeNull();
      expect(held()).toBeLessThan(full);
      // The next change of the size is a new chance.
      net.broken = false;
      v.resize(W, H, 2);
      await settle();
      v.update(300_000, 0, hud());
      expect(drawn(v, 300_000)[0].srcW).toBe(Math.round(0.4 * G * 2));
      expect(held()).toBe(full);
    });

    it('is sharp again as soon as a retry works', async () => {
      const { net, v } = await setup(small);
      net.broken = true;
      v.resize(W, H, 2);
      await settle();
      v.update(1000, 0, hud());
      // Copies of a smaller screen are not blown up into larger canvases.
      expect(drawn(v, 1000)[0].srcW).toBe(Math.round(0.4 * G2 * 2));
      net.broken = false;
      v.update(6100, 0, hud());
      await settle();
      v.update(6200, 0, hud());
      expect(drawn(v, 6200)[0].srcW).toBe(Math.round(0.4 * G * 2));
    });

    it('brings up a gun whose first loading failed', async () => {
      const net = { broken: true };
      const store = new GfxStore(
        new Map([['blaster', manifest]]),
        new Map(manifest.layers.map((l) => [l.file, l.file])),
        async () => {
          if (net.broken) throw new Error('offline');
          return new MockCanvas(40, 50) as unknown as GfxImage;
        },
        async () => undefined,
      );
      await store.load();
      const v = makeView(store);
      v.update(1000, 0, hud());
      await settle();
      v.update(1016, 0, hud());
      expect(drawn(v, 1016)).toHaveLength(0);
      net.broken = false;
      v.update(8000, 0, hud());
      await settle();
      v.update(8016, 0, hud());
      expect(drawn(v, 8016).map(width)).toEqual([0.4, 0.3, 0.1]);
    });
  });

  it('shows the loose magazine of a shipped gun whole, beside the gun, on its way out and in', () => {
    for (const [id, m] of GFX_MANIFESTS) {
      if (id !== 'rifle' && id !== 'rail') continue;
      const l = m.layers.find((x) => x.name === 'loose')!;
      const pose = m.pose!;
      const [gx, gy] = m.points.grip;
      const p = createGfxPose();
      // The box of the picture on the screen (reference units from the crosshair) while the gun is down.
      const box = (at: number) => {
        sampleTrack(l.reload!, at, p);
        const out = { x0: 9, x1: -9, y0: 9, y1: -9, near: 9 };
        for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const dx = (l.x + cx * l.w - l.pivot[0]) * p.scale;
          const dy = (l.y + cy * l.h - l.pivot[1]) * p.scale;
          const x = l.pivot[0] + p.dx + dx * Math.cos(p.rot) - dy * Math.sin(p.rot) - gx;
          const y = l.pivot[1] + p.dy + dx * Math.sin(p.rot) + dy * Math.cos(p.rot) - gy;
          const sx = gx + pose.dipX + x * Math.cos(pose.rot) - y * Math.sin(pose.rot);
          const sy = gy + pose.dipY + x * Math.sin(pose.rot) + y * Math.cos(pose.rot);
          out.x0 = Math.min(out.x0, sx);
          out.x1 = Math.max(out.x1, sx);
          out.y0 = Math.min(out.y0, sy);
          out.y1 = Math.max(out.y1, sy);
          out.near = Math.min(out.near, Math.hypot(sx, sy));
        }
        return out;
      };
      for (const at of [0.26, 0.3, 0.49]) {
        const b = box(at);
        expect(p.alpha, `${id} at ${at}`).toBe(1);
        // The bottom edge of 568 x 320 and 844 x 390 screens is 0.94 and 1.0 below the crosshair.
        expect(b.y1, `${id} at ${at}`).toBeLessThan(0.94);
        expect(b.near, `${id} at ${at}`).toBeGreaterThan(0.5);
        expect(b.x0, `${id} at ${at}`).toBeGreaterThan(-0.4);
      }
    }
  });

  it('every shipped gun drops out of the view around the crosshair while it is reloaded', () => {
    for (const [id, m] of GFX_MANIFESTS) {
      if (m.kind !== 'gun') continue;
      const v = new GunView(mockCanvasFactory, new ColorTable(), new SpriteCache(mockCanvasFactory), new Rng(1), emptyStore());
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

  it('keeps shooting when the sprites cannot be loaded: a plain gun, burst, recoil and muzzle', async () => {
    const store = makeStore(true);
    await store.load();
    const v = makeView(store);
    v.update(1000, 0.016, hud());
    // A plain barrel, filled and outlined, so that shots do not come out of nothing.
    await new Promise((r) => setTimeout(r, 0));
    v.update(1000, 0.016, hud());
    expect(drawn(v, 1000)).toHaveLength(0);
    expect(screen.getContext('2d')?.ops).toBe(2);
    v.fire('blaster', 1000);
    v.update(1016, 0.016, hud());
    expect(drawn(v, 1016).length).toBeGreaterThan(0);
    const m = v.muzzle({ x: 0, y: 0 });
    expect(m.x).toBeGreaterThan(W / 2);
    expect(m.x).toBeLessThan(W);
    expect(m.y).toBeGreaterThan(H / 2);
    expect(m.y).toBeLessThan(H);
    // Even without a manifest.
    const bare = makeView(new GfxStore(new Map(), new Map(), async () => Promise.reject(new Error('no pictures'))));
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
