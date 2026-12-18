import { describe, expect, it } from 'vitest';
import type { WeaponId } from '../../../shared/constants';
import type { HudRenderState, LocalHitInfo, RenderTarget, TargetLabel } from '../types';
import { anchorToScreen } from './anchor';
import { FxEngine, fxScale } from './FxEngine';
import { MAX_PARTICLES } from './particles';
import { GLOW_SIZE } from './sprites';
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

function setup(w = 400, h = 800, dpr = 1) {
  const canvas = new MockCanvas();
  const engine = new FxEngine(canvas as unknown as HTMLCanvasElement, { createCanvas: mockCanvasFactory, seed: 1234 });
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

/** Draw calls of 64x64 sprites (glow / scorch sprites; text and gun sprites have other sizes). */
const glowCalls = (calls: DrawImageCall[]): DrawImageCall[] => calls.filter((c) => c.srcW === GLOW_SIZE && c.srcH === GLOW_SIZE);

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

  it('keeps scorch marks attached to the body as it moves and turns', () => {
    const { engine, run, frame } = setup();
    const body = makeBody({ x: 200, y: 300, scale: 100 });
    const target: RenderTarget = { trackId: 7, body, alpha: 1, label: null, aimed: false };
    run(FRAME, [target]);
    const hit: LocalHitInfo = { trackId: 7, anchor: { u: 0.1, v: 0.5 }, zone: 'torso' };
    engine.fire('blaster', { x: 200, y: 400 }, hit, '#00E5FF');
    // After 1 s only the scorch mark (1.5 s) remains of the impact.
    run(1000, [target]);
    // Scorch = dark burn + glow centred on the anchor, then 3 ember specks orbiting close to it.
    const expectScorchAt = (calls: DrawImageCall[], p: { x: number; y: number }): void => {
      expect(calls.length).toBe(5);
      for (const c of calls.slice(0, 2)) {
        expect(c.cx).toBeCloseTo(p.x, 6);
        expect(c.cy).toBeCloseTo(p.y, 6);
      }
      for (const c of calls.slice(2)) expect(Math.hypot(c.cx - p.x, c.cy - p.y)).toBeLessThan(20);
    };
    expectScorchAt(glowCalls(frame([target])), anchorToScreen(body, 0.1, 0.5, { x: 0, y: 0 }));
    const moved = makeBody({ x: 260, y: 340, scale: 120, angle: 0.5 });
    expectScorchAt(glowCalls(frame([{ ...target, body: moved }])), anchorToScreen(moved, 0.1, 0.5, { x: 0, y: 0 }));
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
    const visible = glowCalls(frame([target]));
    expect(visible.length).toBe(5); // scorch: burn + glow + 3 ember specks
    const p = anchorToScreen(body, -0.2, 0.6, { x: 0, y: 0 });
    // Track gone: still drawn at the last known position, but fading.
    const fading = glowCalls(frame([]));
    expect(fading.length).toBe(5);
    expect(fading[0].cx).toBeCloseTo(p.x, 6);
    expect(fading[0].alpha).toBeLessThan(visible[0].alpha);
    run(400, []);
    expect(glowCalls(frame([])).length).toBe(0);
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
    const texts = calls.filter((c) => c.srcW !== GLOW_SIZE && c.composite === 'source-over' && c.cy < p.y && Math.abs(c.cx - p.x) < 40);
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
    const calls = frame([target]).filter((c) => c.srcW !== GLOW_SIZE && c.composite === 'source-over');
    // Number + HEADSHOT caption beside the head; the only other sprite is the "?" pill of the
    // unlabelled target, centred above the head.
    const beside = calls.filter((c) => Math.abs(c.cx - body.head.c.x) > body.head.r);
    expect(beside.length).toBe(2);
    expect(calls.length - beside.length).toBe(1);
    // Kept below the head top, i.e. clear of the nameplate floating above it.
    for (const c of beside) expect(c.cy).toBeGreaterThan(body.head.c.y - body.head.r);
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
    expect(engine.particleCount).toBeGreaterThan(150);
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

  it('mirrors the first-person weapon to the bottom-left for left-handed players', () => {
    const W = 400;
    // Gun body sprite: large, drawn with normal compositing (its glow uses 'lighter').
    const gunBody = (calls: DrawImageCall[]): DrawImageCall[] => calls.filter((c) => c.srcW > 120 && c.composite === 'source-over');
    const shoot = (leftHanded: boolean): DrawImageCall[] => {
      const s = setup(W, 800);
      const state = hud({ showWeapon: true, leftHanded });
      s.run(600, [], state);
      return gunBody(s.frame([], state));
    };
    const right = shoot(false);
    const left = shoot(true);
    expect(right.length).toBe(1);
    expect(left.length).toBe(1);
    expect(right[0].cx).toBeGreaterThan(W / 2);
    expect(left[0].cx).toBeCloseTo(W - right[0].cx, 3);
    expect(left[0].cy).toBeCloseTo(right[0].cy, 3);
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
    const calls = frame([target]).filter((c) => c.composite === 'lighter');
    const atHand = calls.filter((c) => Math.abs(c.cx - 240) < 1e-6 && Math.abs(c.cy - 330) < 1e-6);
    expect(atHand.length).toBeGreaterThanOrEqual(2);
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

  it('blocked shots ripple on the target shield', () => {
    const { engine, run, frame } = setup();
    const body = makeBody({ x: 200, y: 300, scale: 100 });
    const target: RenderTarget = { trackId: 2, body, alpha: 1, label: label({ protected: true }), aimed: true };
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
