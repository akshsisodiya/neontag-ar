import { describe, expect, it } from 'vitest';
import type { WeaponId } from '../../../shared/constants';
import type { GfxStore } from './gfx';
import type { HudRenderState, LocalHitInfo, RenderTarget, TargetLabel } from '../types';
import { anchorToScreen } from './anchor';
import { FxEngine, fxScale } from './FxEngine';
import { MAX_PARTICLES } from './particles';
import { MARK_SIZE } from './sprites';
import { emptyStore, loadedStore } from './sprites.fixture';
import { MockCanvas, mockCanvasFactory, makeBody } from './test-helpers';
import type { DrawImageCall, MockContext2D } from './test-helpers';

const FRAME = 1000 / 60;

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

function label(patch: Partial<TargetLabel> = {}): TargetLabel {
  return {
    playerId: 'p2',
    name: 'Bob',
    color: '#FF2BD6',
    health: 100,
    maxHealth: 100,
    alive: true,
    protected: false,
    respawnInMs: null,
    relation: 'enemy',
    confidence: 0.9,
    ...patch,
  };
}

function setup(w = 400, h = 800, dpr = 1, gfx?: GfxStore) {
  const canvas = new MockCanvas();
  const engine = new FxEngine(canvas as unknown as HTMLCanvasElement, { createCanvas: mockCanvasFactory, seed: 1234, gfx: gfx ?? emptyStore() });
  engine.resize(w, h, dpr);
  const ctx = canvas.getContext('2d') as MockContext2D;
  let t = 10_000;
  const run = (ms: number, targets: RenderTarget[], state: HudRenderState = hud()): void => {
    const end = t + ms;
    while (t < end - 1e-9) {
      t = Math.min(end, t + FRAME);
      engine.render(t, targets, state);
    }
  };
  const frame = (targets: RenderTarget[], state: HudRenderState = hud()): DrawImageCall[] => {
    ctx.clearImages();
    t += FRAME;
    engine.render(t, targets, state);
    return ctx.images.slice();
  };
  return { canvas, engine, ctx, run, frame, now: () => t };
}

/** Draw calls of 64x64 sprites (hit marks / pops; text and gun sprites have other sizes). */
const markCalls = (calls: DrawImageCall[]): DrawImageCall[] => calls.filter((c) => c.srcW === MARK_SIZE && c.srcH === MARK_SIZE);

describe('FxEngine', () => {
  it('sizes the backing store by DPR (capped at 2) and keeps CSS size', () => {
    const { canvas, engine } = setup(390, 844, 3);
    expect(canvas.width).toBe(780);
    expect(canvas.height).toBe(1688);
    expect(canvas.style.width).toBe('390px');
    engine.resize(390, 844, 1);
    expect(canvas.width).toBe(390);
  });

  it('renders every HUD state without throwing and restores the canvas state', () => {
    const { engine, ctx, run } = setup();
    const body = makeBody({ x: 200, y: 300, scale: 90 });
    const targets: RenderTarget[] = [
      { trackId: 1, body, alpha: 1, label: label(), aimed: true },
      { trackId: 2, body: makeBody({ x: 330, y: 320, scale: 60 }), alpha: 0.6, label: null, aimed: false },
      { trackId: 3, body: makeBody({ x: 80, y: 330, scale: 70 }), alpha: 1, label: label({ playerId: 'p3', relation: 'ally', name: 'Ann' }), aimed: false },
    ];
    const states: HudRenderState[] = [
      hud({ showWeapon: true, crosshair: 'enemy' }),
      hud({ showWeapon: true, weapon: 'rifle', reloading: 0.4, crosshair: 'ally' }),
      hud({ showWeapon: true, weapon: 'rail', zoom: 3, crosshair: 'unknown' }),
      hud({ showWeapon: true, switching: 0.3, crosshair: 'blocked' }),
      hud({ lowHealth: 0.8, protected: true, showSkeleton: true }),
      hud({ dead: true, showWeapon: true }),
    ];
    engine.damageTaken(30, '#FF2BD6');
    engine.respawn();
    for (const s of states) {
      run(200, targets, s);
      expect(ctx.globalAlpha).toBe(1);
      expect(ctx.globalCompositeOperation).toBe('source-over');
    }
    targets[0].label = label({ alive: false, health: 0, respawnInMs: 3200 });
    targets[1].label = label({ playerId: 'p4', protected: true });
    run(300, targets, hud());
  });

  it('draws everything matte: no additive blending and no shadow blur in any frame or baked sprite (Graphite)', () => {
    const created: MockCanvas[] = [];
    const factory = (w: number, h: number): HTMLCanvasElement => {
      const c = new MockCanvas(Math.max(1, Math.ceil(w)), Math.max(1, Math.ceil(h)));
      created.push(c);
      return c as unknown as HTMLCanvasElement;
    };
    const canvas = new MockCanvas();
    const engine = new FxEngine(canvas as unknown as HTMLCanvasElement, { createCanvas: factory, seed: 5, gfx: emptyStore() });
    engine.resize(844, 390, 2);
    const ctx = canvas.getContext('2d') as MockContext2D;
    const body = makeBody({ x: 420, y: 160, scale: 80 });
    const targets: RenderTarget[] = [
      { trackId: 1, body, alpha: 1, label: label({ shield: { frac: 0.5, timeFrac: 0.8 } }), aimed: true },
      { trackId: 2, body: makeBody({ x: 650, y: 170, scale: 60 }), alpha: 1, label: label({ playerId: 'p3', protected: true }), aimed: false },
    ];
    let t = 1000;
    const hit: LocalHitInfo = { trackId: 1, anchor: { u: 0, v: 0.5 }, zone: 'torso' };
    for (const weapon of ['blaster', 'rifle', 'rail'] as const) {
      engine.switchWeapon(weapon);
      for (let i = 0; i < 30; i++) {
        if (i === 25) {
          engine.fire(weapon, { x: 422, y: 195 }, hit, '#E2A9C8');
          engine.confirmHit(hit, 20, weapon === 'rail');
          engine.remoteFire(2, '#B9D58A');
          engine.remoteImpact(1, null, 'head', '#B9D58A', false);
          engine.damageTaken(25, '#E2A9C8');
          engine.blocked(2, null);
        }
        t += FRAME;
        engine.render(t, targets, hud({ showWeapon: true, weapon, crosshair: 'enemy', reloading: i < 10 ? i / 10 : null, lowHealth: 0.5, protected: true, shield: 0.5 }));
      }
    }
    expect([...ctx.composites]).toEqual(['source-over']);
    expect(ctx.shadowBlur).toBe(0);
    expect(ctx.getLineDash()).toEqual([]);
    for (const c of created) {
      const g = c.getContext('2d') as MockContext2D;
      expect(g.shadowBlur).toBe(0);
      expect(g.composites.has('lighter')).toBe(false);
    }
  });

  it('keeps hit marks attached to the body as it moves and turns', () => {
    const { engine, run, frame } = setup();
    const body = makeBody({ x: 200, y: 300, scale: 100 });
    const target: RenderTarget = { trackId: 7, body, alpha: 1, label: null, aimed: false };
    run(FRAME, [target]);
    const hit: LocalHitInfo = { trackId: 7, anchor: { u: 0.1, v: 0.5 }, zone: 'torso' };
    engine.fire('blaster', { x: 200, y: 400 }, hit, '#00E5FF');
    // After 1 s only the hit mark (1.5 s) remains of the impact.
    run(1000, [target]);
    // Hit mark = one crisp ring + dot sprite centred on the anchor, matte (no additive blending).
    const expectScorchAt = (calls: DrawImageCall[], p: { x: number; y: number }): void => {
      expect(calls.length).toBe(1);
      expect(calls[0].cx).toBeCloseTo(p.x, 6);
      expect(calls[0].cy).toBeCloseTo(p.y, 6);
      expect(calls[0].composite).toBe('source-over');
    };
    expectScorchAt(markCalls(frame([target])), anchorToScreen(body, 0.1, 0.5, { x: 0, y: 0 }));
    const moved = makeBody({ x: 260, y: 340, scale: 120, angle: 0.5 });
    expectScorchAt(markCalls(frame([{ ...target, body: moved }])), anchorToScreen(moved, 0.1, 0.5, { x: 0, y: 0 }));
    // All transient effects are gone after the scorch has faded.
    run(800, [{ ...target, body: moved }]);
    expect(engine.effectCount).toBe(0);
    expect(engine.particleCount).toBe(0);
  });

  it('keeps the last known body for a vanished track and fades its effects out', () => {
    const { engine, run, frame } = setup();
    const body = makeBody({ x: 150, y: 250, scale: 80 });
    const target: RenderTarget = { trackId: 3, body, alpha: 1, label: label(), aimed: false };
    run(FRAME, [target]);
    engine.fire('blaster', { x: 150, y: 300 }, { trackId: 3, anchor: { u: -0.2, v: 0.6 }, zone: 'torso' }, '#00E5FF');
    run(1000, [target]);
    const visible = markCalls(frame([target]));
    expect(visible.length).toBe(1); // the hit mark
    const p = anchorToScreen(body, -0.2, 0.6, { x: 0, y: 0 });
    // Track gone: still drawn at the last known position, but fading.
    const fading = markCalls(frame([]));
    expect(fading.length).toBe(1);
    expect(fading[0].cx).toBeCloseTo(p.x, 6);
    expect(fading[0].alpha).toBeLessThan(visible[0].alpha);
    run(400, []);
    expect(markCalls(frame([])).length).toBe(0);
  });

  it('confirmHit adds a floating damage number above the impact point', () => {
    const { engine, run, frame } = setup();
    const body = makeBody({ x: 200, y: 300, scale: 90 });
    const target: RenderTarget = { trackId: 1, body, alpha: 1, label: null, aimed: false };
    run(FRAME, [target]);
    const hit: LocalHitInfo = { trackId: 1, anchor: { u: 0, v: 0.6 }, zone: 'torso' };
    engine.fire('blaster', { x: 200, y: 354 }, hit, '#00E5FF');
    run(300, [target]);
    const before = engine.effectCount;
    engine.confirmHit(hit, 20, false);
    const calls = frame([target]);
    expect(engine.effectCount).toBeGreaterThan(before - 1);
    const p = anchorToScreen(body, 0, 0.6, { x: 0, y: 0 });
    const texts = calls.filter((c) => c.srcW !== MARK_SIZE && c.composite === 'source-over' && c.cy < p.y && Math.abs(c.cx - p.x) < 40);
    expect(texts.length).toBeGreaterThan(0);
    run(900, [target]);
  });

  it('rapid body hits add up into one number; headshot numbers sit beside the head', () => {
    const { engine, run, frame } = setup();
    const body = makeBody({ x: 200, y: 300, scale: 90 });
    const target: RenderTarget = { trackId: 1, body, alpha: 1, label: null, aimed: false };
    run(FRAME, [target]);
    const torso: LocalHitInfo = { trackId: 1, anchor: { u: 0, v: 0.6 }, zone: 'torso' };
    const head: LocalHitInfo = { trackId: 1, anchor: { u: 0.1, v: -0.85 }, zone: 'head' };
    engine.fire('rifle', { x: 200, y: 354 }, torso, '#B6FF00');
    run(1600, [target]);
    expect(engine.effectCount).toBe(0);
    engine.confirmHit(torso, 10, false);
    frame([target]);
    expect(engine.effectCount).toBe(1);
    run(110, [target]);
    engine.confirmHit(torso, 10, false);
    frame([target]);
    expect(engine.effectCount).toBe(1);
    // Outside the merge window a new number starts.
    run(400, [target]);
    engine.confirmHit(torso, 10, false);
    frame([target]);
    expect(engine.effectCount).toBe(2);
    run(1000, [target]);
    expect(engine.effectCount).toBe(0);

    engine.confirmHit(head, 18, false);
    run(110, [target]);
    engine.confirmHit(head, 18, false); // merges into the first headshot number
    run(100, [target]);
    expect(engine.effectCount).toBe(1);
    const calls = frame([target]).filter((c) => c.srcW !== MARK_SIZE && c.composite === 'source-over');
    // Number + HEADSHOT caption beside the head; the only other sprite is the "?" pill of the
    // unlabelled target, centred above the head.
    const beside = calls.filter((c) => Math.abs(c.cx - body.head.c.x) > body.head.r);
    expect(beside.length).toBe(2);
    expect(calls.length - beside.length).toBe(1);
    // Kept below the head top, i.e. clear of the nameplate floating above it.
    for (const c of beside) expect(c.cy).toBeGreaterThan(body.head.c.y - body.head.r);
  });

  it('tints the pictures of a shot ahead of it, one per frame, so firing creates none', async () => {
    let made = 0;
    const engine = new FxEngine(new MockCanvas() as unknown as HTMLCanvasElement, {
      createCanvas: (w, h) => {
        made++;
        return mockCanvasFactory(w, h);
      },
      gfx: await loadedStore(),
    });
    engine.resize(844, 390, 1);
    engine.prepare('#8FD3CA');
    const target: RenderTarget = { trackId: 1, body: makeBody({ x: 420, y: 120, scale: 60 }), alpha: 1, label: label(), aimed: false };
    const state = hud({ showWeapon: true });
    let t = 1000;
    for (let i = 0; i < 60; i++) {
      const before = made;
      engine.render((t += FRAME), [target], state);
      if (i > 0) expect(made - before).toBeLessThanOrEqual(1);
    }
    const before = made;
    const hit: LocalHitInfo = { trackId: 1, anchor: { u: 0, v: 0.5 }, zone: 'torso' };
    engine.fire('blaster', { x: 420, y: 160 }, hit, '#8FD3CA');
    engine.remoteFire(1, '#FF2BD6');
    for (let i = 0; i < 20; i++) engine.render((t += FRAME), [target], state);
    expect(made).toBe(before);
    // Asked for again (turned phone): nothing to do.
    engine.prepare('#8FD3CA');
    engine.render((t += FRAME), [target], state);
    expect(made).toBe(before);
  });

  it('muzzle vapour stays on the gun and goes away with the weapon', async () => {
    const engine = new FxEngine(new MockCanvas() as unknown as HTMLCanvasElement, { createCanvas: mockCanvasFactory, seed: 3, gfx: await loadedStore() });
    engine.resize(844, 390, 1);
    const rail = hud({ weapon: 'rail', showWeapon: true });
    let t = 0;
    const run = (ms: number, state: HudRenderState): void => {
      for (const end = t + ms; t < end; ) engine.render((t += FRAME), [], state);
    };
    run(100, rail);
    engine.fire('rail', { x: 422, y: 195 }, null, '#8FD3CA');
    run(FRAME, rail);
    const all = engine.particleCount;
    run(FRAME, hud({ weapon: 'blaster', showWeapon: true }));
    run(400, hud({ weapon: 'blaster', showWeapon: true }));
    expect(all).toBeGreaterThan(3);
    expect(engine.particleCount).toBeLessThanOrEqual(all - 3);
  });

  it('kills dissolve the body into particles, capped at MAX_PARTICLES', () => {
    const { engine, run } = setup();
    const body = makeBody({ x: 200, y: 300, scale: 110 });
    const target: RenderTarget = { trackId: 1, body, alpha: 1, label: label(), aimed: true };
    run(FRAME, [target]);
    const hit: LocalHitInfo = { trackId: 1, anchor: { u: 0, v: -0.85 }, zone: 'head' };
    engine.fire('rail', { x: 200, y: 215 }, hit, '#FF2BD6');
    engine.confirmHit(hit, 100, true);
    run(FRAME, [target]);
    expect(engine.particleCount).toBeGreaterThan(100);
    for (let i = 0; i < 12; i++) {
      engine.fire('rifle', { x: 200, y: 300 }, hit, '#B6FF00');
      engine.remoteImpact(1, null, 'torso', '#FFB300', true);
      engine.confirmHit(hit, 18, true);
      run(FRAME, [target]);
      expect(engine.particleCount).toBeLessThanOrEqual(MAX_PARTICLES);
    }
    expect(engine.particleCount).toBe(MAX_PARTICLES);
    run(3000, [target]);
    expect(engine.particleCount).toBe(0);
    expect(engine.effectCount).toBe(0);
  });

  it('plain: a slow phone gets fewer particles, and everything still happens', () => {
    const count = (plain: boolean): number => {
      const { engine, run } = setup();
      engine.plain = plain;
      const target: RenderTarget = { trackId: 1, body: makeBody({ x: 200, y: 300, scale: 110 }), alpha: 1, label: label(), aimed: true };
      const hit: LocalHitInfo = { trackId: 1, anchor: { u: 0, v: 0 }, zone: 'torso' };
      run(FRAME, [target]);
      engine.fire('rail', { x: 200, y: 215 }, hit, '#FF2BD6');
      engine.confirmHit(hit, 100, true);
      run(FRAME, [target]);
      expect(engine.effectCount).toBeGreaterThan(0);
      return engine.particleCount;
    };
    expect(count(true)).toBeGreaterThan(30);
    expect(count(true)).toBeLessThan(0.7 * count(false));
  });

  it('mirrors the first-person weapon to the bottom-left for left-handed players', async () => {
    const W = 400;
    const stores = [await loadedStore(), await loadedStore()]; // a gun takes its images out of the store
    // Gun sprites: large, drawn with normal compositing.
    const gunBody = (calls: DrawImageCall[]): DrawImageCall[] => calls.filter((c) => c.srcW > 120 && c.composite === 'source-over');
    const shoot = (leftHanded: boolean): DrawImageCall[] => {
      const s = setup(W, 800, 1, stores[leftHanded ? 1 : 0]);
      const state = hud({ showWeapon: true, leftHanded });
      s.run(600, [], state);
      return gunBody(s.frame([], state));
    };
    const right = shoot(false);
    const left = shoot(true);
    expect(right.length).toBeGreaterThan(0);
    expect(left.length).toBe(right.length);
    for (let i = 0; i < right.length; i++) {
      expect(right[i].cx).toBeGreaterThan(W / 2);
      expect(left[i].cx).toBeCloseTo(W - right[i].cx, 3);
      expect(left[i].cy).toBeCloseTo(right[i].cy, 3);
    }
  });

  it('flashes remote muzzle fire at the opponent hand', () => {
    const { engine, run, frame } = setup();
    const body = makeBody({ x: 200, y: 300, scale: 100 });
    body.hands = [
      { x: 240, y: 330 },
      { x: 150, y: 420 },
    ];
    const target: RenderTarget = { trackId: 5, body, alpha: 1, label: label(), aimed: false };
    run(FRAME, [target]);
    engine.remoteFire(5, '#FFB300');
    const calls = frame([target]);
    const atHand = markCalls(calls).filter((c) => Math.abs(c.cx - 240) < 1e-6 && Math.abs(c.cy - 330) < 1e-6);
    expect(atHand.length).toBe(1);
    // Graphite: nothing is drawn with additive blending.
    expect(calls.some((c) => c.composite === 'lighter')).toBe(false);
  });

  it('survives bad input: unknown tracks, NaN numbers, non-usable bodies, events before render', () => {
    const { engine, run } = setup();
    engine.fire('blaster', { x: Number.NaN, y: 10 }, { trackId: 99, anchor: { u: 0, v: 0 }, zone: 'torso' }, 'bogus');
    engine.confirmHit({ trackId: 99, anchor: { u: 0, v: 0 }, zone: 'head' }, Number.NaN, true);
    engine.blocked(42, null);
    engine.blocked(null, null);
    engine.remoteFire(77, '#fff');
    engine.remoteImpact(77, { u: Number.NaN, v: 1 }, 'limb', '#fff', true);
    engine.damageTaken(Number.POSITIVE_INFINITY, '#FF0000');
    engine.reload('rail', Number.NaN);
    engine.switchWeapon('rifle');
    const broken = makeBody({ x: 100, y: 100, scale: 50 });
    broken.origin.x = Number.NaN;
    run(500, [{ trackId: 1, body: broken, alpha: 1, label: null, aimed: false }], hud({ showWeapon: true }));
    engine.render(Number.NaN, [], hud());
    // Unknown weapon ids (e.g. from an unvalidated network message) fall back to the blaster.
    const bogus = 'laser-sword' as unknown as WeaponId;
    engine.fire(bogus, { x: 10, y: 10 }, null, '#00E5FF');
    engine.reload(bogus, 500);
    engine.switchWeapon(bogus);
    run(400, [], hud({ showWeapon: true, weapon: bogus }));
  });

  it('blocked shots show at the hit point when the target has no shell (with one, its plates light up: shield.test.ts)', () => {
    const { engine, run, frame } = setup();
    const body = makeBody({ x: 200, y: 300, scale: 100 });
    const target: RenderTarget = { trackId: 2, body, alpha: 1, label: label(), aimed: true };
    run(FRAME, [target]);
    engine.blocked(2, { u: 0.2, v: 0.3 });
    const calls = frame([target]);
    const p = anchorToScreen(body, 0.2, 0.3, { x: 0, y: 0 });
    expect(calls.some((c) => Math.abs(c.cx - p.x) < 1e-6 && Math.abs(c.cy - p.y) < 1e-6)).toBe(true);
    expect(engine.particleCount).toBeGreaterThan(0);
  });

  it('clear() removes all transient effects', () => {
    const { engine, run } = setup();
    const body = makeBody({ x: 200, y: 300, scale: 100 });
    const target: RenderTarget = { trackId: 1, body, alpha: 1, label: label(), aimed: true };
    run(FRAME, [target]);
    engine.fire('blaster', { x: 200, y: 300 }, { trackId: 1, anchor: { u: 0, v: 0.5 }, zone: 'torso' }, '#00E5FF');
    engine.confirmHit({ trackId: 1, anchor: { u: 0, v: 0.5 }, zone: 'torso' }, 100, true);
    run(50, [target]);
    expect(engine.effectCount).toBeGreaterThan(0);
    engine.clear();
    expect(engine.effectCount).toBe(0);
    expect(engine.particleCount).toBe(0);
    run(50, [target]);
  });

  it('fxScale shrinks effects for far-away people', () => {
    expect(fxScale(90)).toBe(1);
    expect(fxScale(20)).toBe(0.45);
    expect(fxScale(400)).toBe(1.6);
  });
});
