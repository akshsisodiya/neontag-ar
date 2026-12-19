import { describe, expect, it } from 'vitest';
import { buildDroneBody, createDroneBody } from '../game/droneBody';
import type { DroneVisual, HudRenderState, RenderTarget, ScreenPointer, TargetLabel } from '../types';
import { ColorTable } from './color';
import { DRONE_LARGE_FROM, DRONE_SPRITE, DRONE_SPRITE_LARGE, DroneRenderer } from './drone';
import { FxEngine } from './FxEngine';
import { SpriteCache } from './sprites';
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
    const r = new DroneRenderer(mockCanvasFactory, colors, new SpriteCache(mockCanvasFactory));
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
    const r = new DroneRenderer(mockCanvasFactory, colors, new SpriteCache(mockCanvasFactory));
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
    const r = new DroneRenderer(mockCanvasFactory, colors, new SpriteCache(mockCanvasFactory));
    const person = { ...droneTarget(1, 100, 200), drone: null };
    r.draw(ctx as unknown as CanvasRenderingContext2D, [person], 0, 1, 0, 0);
    r.drawPointers(ctx as unknown as CanvasRenderingContext2D, [pointer({ active: false })], 0, 1, 0, 0);
    expect(ctx.images).toHaveLength(0);
    r.drawPointers(ctx as unknown as CanvasRenderingContext2D, [pointer(), pointer({ x: 10, angle: Math.PI })], 0, 1, 0, 0);
    expect(ctx.images.length).toBe(4); // glow + chevron each
    expect(r.created).toBe(1); // one chevron for the colour
  });
});

describe('FxEngine with practice drones', () => {
  function setup() {
    const canvas = new MockCanvas();
    const engine = new FxEngine(canvas as unknown as HTMLCanvasElement, { createCanvas: mockCanvasFactory, seed: 99 });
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
