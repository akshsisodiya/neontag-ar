import { describe, expect, it } from 'vitest';
import { buildDroneBody, createDroneBody } from '../game/droneBody';
import type { DroneVisual, HudRenderState, RenderTarget, ScreenPointer, TargetLabel } from '../types';
import { ColorTable } from './color';
import { DRONE_LARGE_FROM, DRONE_SPRITE, DRONE_SPRITE_LARGE, DroneRenderer, gazeFrame, LEAN_MAX, leanOf, poseOf } from './drone';
import { FxEngine } from './FxEngine';
import { ARM_R, ARM_TO, HULL_HALF_H, HULL_HALF_W } from '../game/droneBody';
import { GfxStore, type GfxImage } from './gfx';
import { GFX_MANIFESTS, GFX_URLS } from './gfxFiles';
import { emptyStore, loadedStore } from './sprites.fixture';
import { MockCanvas, mockCanvasFactory } from './test-helpers';
import type { MockContext2D } from './test-helpers';

const FRAME = 1000 / 60;

function label(patch: Partial<TargetLabel> = {}): TargetLabel {
  return {
    playerId: 'drone-1',
    name: 'DRONE 1',
    color: '#FF7A1A',
    health: 60,
    maxHealth: 60,
    alive: true,
    protected: false,
    respawnInMs: null,
    relation: 'dummy',
    confidence: 1,
    ...patch,
  };
}

function droneTarget(trackId: number, x: number, y: number, visual: Partial<DroneVisual> = {}, lbl: Partial<TargetLabel> = {}): RenderTarget {
  const body = buildDroneBody(x, y, 80, visual.bank ?? 0, createDroneBody());
  return { trackId, body, alpha: 1, label: label(lbl), aimed: false, drone: { bank: 0, warp: 1, damage: 0, ...visual } };
}

function hud(patch: Partial<HudRenderState> = {}): HudRenderState {
  return {
    crosshair: 'idle',
    weapon: 'blaster',
    zoom: 1,
    reloading: null,
    switching: null,
    lowHealth: 0,
    dead: false,
    protected: false,
    showSkeleton: false,
    showWeapon: false,
    ...patch,
  };
}

function pointer(patch: Partial<ScreenPointer> = {}): ScreenPointer {
  return { active: true, x: 380, y: 400, angle: 0, color: '#FF7A1A', alpha: 1, ...patch };
}

describe('DroneRenderer', () => {
  it('draws a drone with cached sprites (one hull per colour) and restores the context', () => {
    const colors = new ColorTable();
    const canvas = new MockCanvas(400, 800);
    const ctx = canvas.getContext('2d') as MockContext2D;
    const r = new DroneRenderer(mockCanvasFactory, colors);
    const targets = [droneTarget(1, 100, 200), droneTarget(2, 300, 200), droneTarget(3, 200, 500, { warp: 0.3 }, { color: '#00E5FF' })];
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    for (let i = 0; i < 10; i++) r.draw(ctx as unknown as CanvasRenderingContext2D, targets, 1000 + i * FRAME, 2, 0, 0);
    // 2 colours → 2 hulls + 1 shared rotor sprite, created once.
    expect(r.created).toBe(3);
    const hulls = ctx.images.filter((c) => c.srcW === DRONE_SPRITE);
    expect(hulls).toHaveLength(30);
    // The hull is centred on the drone (device px = 2 × CSS px).
    expect(hulls[0].cx).toBeCloseTo(200, 6);
    expect(hulls[0].cy).toBeCloseTo(400, 6);
    expect(ctx.globalAlpha).toBe(1);
    expect(ctx.globalCompositeOperation).toBe('source-over');
    expect(ctx.shadowBlur).toBe(0);
  });

  it('uses the large hull sprite for drones drawn big (built once), the small one otherwise', () => {
    const colors = new ColorTable();
    const canvas = new MockCanvas(400, 800);
    const ctx = canvas.getContext('2d') as MockContext2D;
    const r = new DroneRenderer(mockCanvasFactory, colors);
    const big: RenderTarget = { ...droneTarget(1, 200, 400), body: buildDroneBody(200, 400, 300, 0, createDroneBody()) };
    const small = droneTarget(2, 100, 200);
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    for (let i = 0; i < 5; i++) r.draw(ctx as unknown as CanvasRenderingContext2D, [small, big], 1000 + i * FRAME, 2, 0, 0);
    expect(ctx.images.filter((c) => c.srcW === DRONE_SPRITE)).toHaveLength(5);
    expect(ctx.images.filter((c) => c.srcW === DRONE_SPRITE_LARGE)).toHaveLength(5);
    expect(r.created).toBe(3); // small hull + large hull + rotor
    // The large sprite is never magnified much: 300 CSS px hull × 1.9 span × dpr 2 = 1140 device px from 512.
    expect(DRONE_SPRITE_LARGE).toBeGreaterThan(DRONE_LARGE_FROM);
  });

  it('skips people (targets without a drone) and inactive pointers', () => {
    const colors = new ColorTable();
    const canvas = new MockCanvas(400, 800);
    const ctx = canvas.getContext('2d') as MockContext2D;
    const r = new DroneRenderer(mockCanvasFactory, colors);
    const person = { ...droneTarget(1, 100, 200), drone: null };
    r.draw(ctx as unknown as CanvasRenderingContext2D, [person], 0, 1, 0, 0);
    r.drawPointers(ctx as unknown as CanvasRenderingContext2D, [pointer({ active: false })], 0, 1, 0, 0);
    expect(ctx.images).toHaveLength(0);
    r.drawPointers(ctx as unknown as CanvasRenderingContext2D, [pointer(), pointer({ x: 10, angle: Math.PI })], 0, 1, 0, 0);
    expect(ctx.images.length).toBe(2); // one chevron sprite each (no glow)
    expect(ctx.images.every((c) => c.composite === 'source-over')).toBe(true);
    expect(r.created).toBe(1); // one chevron for the colour
  });
});

describe('DroneRenderer with the rendered drone (#66)', () => {
  const manifest = GFX_MANIFESTS.get('drone')!;
  const layer = (n: string) => manifest.layers.find((l) => l.name === n)!;

  it('the picture covers the hit shapes', () => {
    const h = layer('hull');
    expect(-h.x).toBeGreaterThanOrEqual(ARM_TO.u + ARM_R);
    expect(h.x + h.w).toBeGreaterThanOrEqual(ARM_TO.u + ARM_R);
    expect(-h.y).toBeGreaterThanOrEqual(HULL_HALF_H);
    expect(h.y + h.h).toBeGreaterThanOrEqual(HULL_HALF_H);
    expect(HULL_HALF_W).toBeLessThan(ARM_TO.u);
    // ... and no solid part lies outside them by more than about 2 px at a 100 px hull: a shot through it would miss.
    for (const solid of [h, layer('tint')]) {
      expect(Math.max(-solid.x, solid.x + solid.w)).toBeLessThan(ARM_TO.u + ARM_R + 0.025);
      expect(Math.max(-solid.y, solid.y + solid.h)).toBeLessThan(ARM_TO.v + ARM_R + 0.015);
    }
    // The eye sits in the core circle, the rotors over the arm tips.
    const e = layer('eye');
    expect(e.x + e.w / 2).toBeCloseTo(0, 1);
    expect(e.y + e.h / 2).toBeCloseTo(0, 1);
    for (const [n, sv] of [['rotor_top', -1], ['rotor_low', 1]] as const) {
      const r = layer(n);
      expect(Math.abs(r.x + r.w / 2 - ARM_TO.u)).toBeLessThan(0.03);
      expect(Math.abs(r.y + r.h / 2 - sv * ARM_TO.v)).toBeLessThan(0.05);
      // Only the see-through blur of the blades reaches further out.
      expect(r.x + r.w - (ARM_TO.u + ARM_R)).toBeLessThan(0.08);
    }
  });

  it('the eye looks towards the motion', () => {
    expect(gazeFrame(0, 5)).toBe(2);
    expect(gazeFrame(-1, 5)).toBe(0);
    expect(gazeFrame(1, 5)).toBe(4);
    expect(gazeFrame(NaN, 5)).toBe(2);
  });

  it('hangs differently per drone, with the arm tips still inside their hit capsules', () => {
    const base = 2 ** 30;
    const ids = [0, 1, 2].map((slot) => base + slot * 4096);
    const rest = ids.map((id) => leanOf(id, 0));
    for (let i = 0; i < 3; i++) for (let j = 0; j < i; j++) expect(Math.abs(rest[i] - rest[j])).toBeGreaterThan(0.015);
    for (const id of [...ids, base + 5 * 4096 + 77, 1, 0]) {
      expect(Math.abs(poseOf(id, 0.6))).toBeLessThanOrEqual(1);
      for (let t = 0; t < 20; t += 0.7) {
        const lean = leanOf(id, t);
        expect(Math.abs(lean)).toBeLessThanOrEqual(LEAN_MAX);
        expect(Math.hypot(ARM_TO.u, ARM_TO.v) * Math.abs(lean)).toBeLessThan(ARM_R);
      }
    }
  });

  it('replaces the line art once decoded and caches one hull and eye per colour and size', async () => {
    const store = new GfxStore(new Map([['drone', manifest]]), GFX_URLS, async () => ({ width: 8, height: 8 }) as GfxImage);
    const ctx = new MockCanvas(400, 800).getContext('2d') as MockContext2D;
    const c = ctx as unknown as CanvasRenderingContext2D;
    const colors = new ColorTable();
    let canvases = 0;
    const r = new DroneRenderer((w, h) => (canvases++, mockCanvasFactory(w, h)), colors, store);
    const targets = [droneTarget(1, 100, 200), { ...droneTarget(2, 300, 200), aimed: true }];
    r.draw(c, targets, 0, 2, 0, 0);
    expect(ctx.images[0].srcW).toBe(DRONE_SPRITE);
    await store.load();
    ctx.clearImages();
    const before = r.created;
    r.draw(c, targets, 0, 2, 0, 0);
    expect(r.created - before).toBe(3); // one hull, the eye in the drone colour and in the lock accent
    // Per drone: hull, eye (two cross-faded pictures: each looks its own way), 4 rotors.
    expect(ctx.images).toHaveLength(14);
    const h = layer('hull');
    expect(Math.abs(ctx.images[0].cx - (200 + (h.x + h.w / 2) * 160))).toBeLessThan(2);
    const made = canvases;
    for (let i = 0; i < 20; i++) r.draw(c, targets, i * FRAME, 2, 0, 0);
    expect(canvases).toBe(made);
    // Scoped: the full-size pictures, again once per colour.
    const big: RenderTarget = { ...droneTarget(3, 200, 400), body: buildDroneBody(200, 400, 200, 0.1, createDroneBody()) };
    r.draw(c, [big], 0, 2, 0, 0);
    expect(r.created - before).toBe(5);
    expect(ctx.globalAlpha).toBe(1);
    expect(ctx.shadowBlur).toBe(0);
  });
});

describe('FxEngine with practice drones', () => {
  it('makes the pictures of a drone ahead of the first one, at most two canvases per frame', async () => {
    // Names are drawn as text on small canvases: they do not count.
    let made = 0;
    const store = await loadedStore();
    const engine = new FxEngine(new MockCanvas() as unknown as HTMLCanvasElement, { createCanvas: (w, h) => ((made += w * h > 10_000 ? 1 : 0), mockCanvasFactory(w, h)), gfx: store });
    engine.resize(844, 390, 2);
    engine.prepare('#8FD3CA', '#FF7A1A');
    engine.prepare('#8FD3CA', '#FF7A1A');
    let t = 1000;
    for (let i = 0; i < 60; i++) {
      const before = made;
      engine.render((t += FRAME), [], hud());
      if (i > 0) expect(made - before).toBeLessThanOrEqual(2);
    }
    const near: RenderTarget = { ...droneTarget(1, 200, 150), body: buildDroneBody(200, 150, 160, 0, createDroneBody()) };
    const before = made;
    engine.render((t += FRAME), [near, { ...near, trackId: 2, aimed: true }, { ...droneTarget(3, 500, 150), aimed: true }], hud());
    // Only the next picture of the queue (the kill effect in the drone's colour), after the frame.
    expect(made - before).toBeLessThanOrEqual(1);
    engine.releaseSprites();
    expect(store.ready('drone')).toBe(false);
  });

  function setup() {
    const canvas = new MockCanvas();
    const engine = new FxEngine(canvas as unknown as HTMLCanvasElement, { createCanvas: mockCanvasFactory, seed: 99, gfx: emptyStore() });
    engine.resize(400, 800, 1);
    const ctx = canvas.getContext('2d') as MockContext2D;
    let t = 10_000;
    const run = (ms: number, targets: RenderTarget[], state: HudRenderState = hud()): void => {
      const end = t + ms;
      while (t < end - 1e-9) {
        t = Math.min(end, t + FRAME);
        engine.render(t, targets, state);
      }
    };
    return { engine, ctx, run };
  }

  it('renders drones, pointers, hits and a kill without throwing', () => {
    const { engine, ctx, run } = setup();
    const d = droneTarget(2 ** 30, 200, 400);
    const pointers = [pointer(), pointer({ active: false })];
    run(200, [d], hud({ pointers }));
    expect(ctx.images.some((c) => c.srcW === DRONE_SPRITE)).toBe(true);
    engine.fire('blaster', { x: 200, y: 400 }, { trackId: d.trackId, anchor: { u: 0, v: 0 }, zone: 'head' }, '#00E5FF');
    engine.confirmHit({ trackId: d.trackId, anchor: { u: 0, v: 0 }, zone: 'head' }, 34, false);
    d.drone!.damage = 0.6;
    run(500, [d], hud({ pointers }));
    expect(engine.particleCount).toBeGreaterThan(0); // impact + damage sparks / smoke
    engine.confirmHit({ trackId: d.trackId, anchor: { u: 0, v: 0 }, zone: 'head' }, 34, true);
    run(100, [d], hud({ pointers }));
    // The drone is gone after the kill; its effects fade on the last known body.
    run(600, [], hud({ pointers }));
    expect(ctx.globalAlpha).toBe(1);
    expect(ctx.globalCompositeOperation).toBe('source-over');
  });
});
