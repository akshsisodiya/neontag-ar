// ArView, DroneStage and BonusStage with a fake clock and a fake sensor.

import { describe, expect, it, vi } from 'vitest';
import { buildBody } from '../ar/BodyModel';
import { wrapDeg } from '../ar/devicePose';
import { Viewport } from '../ar/Viewport';
import type { ActiveBonus, GameAuthority } from '../types';
import { ArView, type Scene } from './arView';
import { BONUS_CLAIM_TIMEOUT_MS } from './bonusClaim';
import { BonusStage } from './bonusStage';
import { DroneStage } from './droneStage';
import { PracticeAuthority } from './PracticeAuthority';
import { pickAimedTarget } from './targeting';
import { FakeSensor, person } from './test-helpers';

const W = 844;
const H = 390;

function view() {
  const viewport = new Viewport();
  const sensor = new FakeSensor();
  const ar = new ArView(viewport, sensor);
  const scene: Scene = { targets: [], bodies: [], layers: [] };
  const zoom = (z: number): void => viewport.configure({ screenW: W, screenH: H, videoW: 1280, videoH: 720, zoom: z, mirror: false });
  zoom(1);
  const clear = (): void => {
    scene.targets.length = scene.bodies.length = scene.layers.length = 0;
  };
  const addPerson = (cx: number): void => {
    const body = buildBody(person(cx, null).landmarks, viewport);
    if (!body) throw new Error('no body');
    scene.targets.push({ trackId: 1, body, alpha: 1, label: null, aimed: false });
    scene.bodies.push(body);
    scene.layers.push(0);
  };
  return { viewport, sensor, ar, scene, zoom, clear, addPerson };
}

describe('ArView', () => {
  it('follows the phone with sensors, and stands still without them or with the front camera', () => {
    const { ar, sensor } = view();
    ar.update(1000, W, H, 'environment');
    expect(ar.world).toBe(true);
    const az = ar.view.headingAz;
    sensor.turn = -30;
    ar.update(1016, W, H, 'environment');
    expect(ar.view.headingAz - az).toBeCloseTo(30, 3);
    ar.update(1032, W, H, 'user');
    expect([ar.world, ar.view.headingAz, ar.view.headingEl]).toEqual([false, 0, 0]);
    sensor.state = 'unavailable';
    ar.update(1048, W, H, 'environment');
    expect(ar.world).toBe(false);
  });

  it('takes the scope into the focal length but not into the field of view', () => {
    const { ar, zoom } = view();
    ar.update(1000, W, H, 'environment');
    const { focal } = ar;
    const { halfX } = ar.view;
    zoom(2);
    ar.update(1016, W, H, 'environment');
    expect(ar.focal).toBeCloseTo(2 * focal, 6);
    expect(ar.view.halfX).toBeCloseTo(halfX, 6);
  });

  it('hides the drones for a moment after the screen turned, not at the start', () => {
    const { ar, sensor } = view();
    ar.update(1000, W, H, 'environment');
    expect(ar.hiddenUntil).toBe(0);
    sensor.angle = 270;
    ar.update(1016, W, H, 'environment');
    expect(ar.hiddenUntil).toBe(1266);
  });
});

describe('DroneStage', () => {
  function drones(world: boolean) {
    const v = view();
    if (!world) v.sensor.state = 'unavailable';
    let now = 1000;
    const practice = new PracticeAuthority({ now: () => now, bonus: false, respawnMs: 500 });
    v.ar.update(now, W, H, 'environment');
    const stage = new DroneStage(v.ar, v.scene, practice, now, { count: 3, seed: 4 });
    const step = (ms = 16): void => {
      now += ms;
      v.clear();
      v.ar.update(now, W, H, 'environment');
      stage.step(now, W, H, now);
      practice.update();
    };
    return { ...v, practice, stage, step, now: () => now };
  }

  it('without sensors: every drone is in view, the nearest last, and can be aimed at', () => {
    const { stage, scene, step } = drones(false);
    for (let i = 0; i < 60; i++) step();
    expect(stage.slots.map((s) => s.onScreen)).toEqual([true, true, true]);
    const sizes = scene.targets.map((t) => t.body.scale);
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
    expect(scene.layers).toEqual([1, 1, 1]);
    scene.targets.forEach((t, i) => expect(scene.bodies[i]).toBe(t.body));
    const first = stage.slots[0];
    const hit = pickAimedTarget(scene.bodies, { x: first.x, y: first.y }, 0, scene.layers);
    expect(hit && scene.targets[hit.index]).toBe(first.target);
    expect(stage.trackOf('drone-1')).toBe(first.target.trackId);
  });

  it('with sensors: drones stay in the room, pointers show where, recenter brings them back', () => {
    const { stage, sensor, scene, step, now } = drones(true);
    for (let i = 0; i < 60; i++) step();
    const x = stage.slots[0].x;
    sensor.turn = 5; // to the left: things move right
    step();
    expect(stage.slots[0].x).toBeGreaterThan(x + 40);
    const seen = now();
    sensor.turn = 180;
    step();
    expect(scene.targets).toHaveLength(0);
    expect(stage.slots.every((s) => s.pointer.active)).toBe(true);
    expect(stage.lastSeenAt).toBe(seen);
    expect(stage.trackOf('drone-1')).toBeNull();
    stage.recenter(now());
    expect(stage.lastSeenAt).toBe(now());
    step();
    expect(stage.slots[0].onScreen).toBe(true);
  });

  it('a destroyed drone is gone and comes back as a new one, hittable only after its warp-in', () => {
    const { stage, practice, scene, step } = drones(false);
    for (let i = 0; i < 60; i++) step();
    const track = stage.trackOf('drone-1');
    let seq = 0;
    while (practice.dummy('drone-1')?.alive) {
      practice.sendShot(++seq, 'blaster', { targetId: 'drone-1', zone: 'head', anchor: null });
      step(400);
    }
    step();
    expect(stage.slots[0].onScreen).toBe(false);
    while (!practice.dummy('drone-1')?.alive) step();
    step();
    const i = scene.targets.indexOf(stage.slots[0].target);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(scene.bodies[i]).toBeNull();
    expect(stage.trackOf('drone-1')).not.toBe(track);
  });
});

describe('BonusStage', () => {
  function bonus(world: boolean) {
    const v = view();
    if (!world) v.sensor.state = 'unavailable';
    let now = 1000;
    let active: ActiveBonus | null = null;
    const sent: number[] = [];
    const authority = { bonus: () => active, onBonus: () => () => undefined, sendShot: (_s, _w, _h, id) => void sent.push(id ?? 0) } as GameAuthority;
    const play = vi.fn();
    const stage = new BonusStage(v.ar, v.scene, authority, play);
    const step = (frames = 1): void => {
      for (let i = 0; i < frames; i++) {
        now += 16;
        v.ar.update(now, W, H, 'environment');
        stage.step(now, W, H, now);
      }
    };
    const aim = (person: number | null = null, off = false): boolean => {
      stage.aim(W, H, now, 20, person, off);
      return stage.aimed;
    };
    const spawn = (id: number, life = 8000): void => void (active = { id, spawnAt: now, expiresAt: now + life });
    return { ...v, stage, step, aim, spawn, sent, play, withdraw: () => void (active = null), now: () => now };
  }

  it('with sensors it stays in the room: a pointer while the camera looks elsewhere', () => {
    const { ar, stage, step, spawn, sensor } = bonus(true);
    spawn(1);
    step(5);
    const ahead = ar.view.headingAz;
    const off = (): number => wrapDeg(stage.field.az - ahead);
    const side = Math.sign(off());
    expect(stage.field.mode).toBe('world');
    expect(Math.abs(off())).toBeGreaterThan(15);
    sensor.turn = side * 60; // away from it
    step();
    expect([stage.onScreen, stage.visual.active, stage.pointer.active]).toEqual([false, false, true]);
    expect(Math.sign(stage.pointer.x - W / 2)).toBe(side);
    sensor.turn = -off();
    step();
    expect([stage.onScreen, stage.visual.active, stage.pointer.active]).toEqual([true, true, false]);
    expect(Math.abs(stage.visual.x - W / 2)).toBeLessThan(30);
  });

  it('a person or drone under the crosshair, being dead or a target that is too new wins over it', () => {
    const { stage, step, aim, spawn } = bonus(false);
    spawn(1);
    step();
    stage.field.centre();
    step();
    expect(aim()).toBe(false); // just appeared
    step(60);
    expect(aim()).toBe(true);
    expect(aim(0)).toBe(false);
    expect(aim(15)).toBe(true); // further away than the bonus target
    expect(aim(null, true)).toBe(false);
    expect(stage.visual.aimed).toBe(false);
  });

  it('repeats a claim without an answer, one at a time, then gives up', () => {
    const { stage, step, spawn, sent, play, now } = bonus(false);
    spawn(7, 60_000);
    step(60);
    const wait = Math.ceil(BONUS_CLAIM_TIMEOUT_MS / 16) + 1;
    for (let i = 1; i <= 3; i++) {
      expect(stage.claim(i, 'blaster', now())).toBe(true);
      expect(stage.visual.state).toBe('claiming');
      expect(stage.claim(9, 'blaster', now())).toBe(false);
      step(wait);
    }
    expect(sent).toEqual([7, 7, 7]);
    expect(stage.visual.state).toBe('fizzle');
    expect(play.mock.calls).toEqual([['bonus_fizzle', 0.8]]);
    step(30);
    expect(stage.field.active).toBe(false); // and never again, although the authority still lists it
  });

  it('fizzles at its expiry, and vanishes silently when it is withdrawn', () => {
    const { stage, step, spawn, withdraw, play } = bonus(false);
    spawn(1, 500);
    step(33);
    expect(stage.visual.state).toBe('fizzle');
    step(30);
    expect(stage.field.active).toBe(false);
    spawn(2);
    step(5);
    expect(stage.field.active).toBe(true);
    withdraw();
    step();
    expect(stage.field.active).toBe(false);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('without sensors it keeps away from people', () => {
    const free = bonus(false);
    const crowded = bonus(false);
    crowded.addPerson(0.5);
    for (const b of [free, crowded]) {
      b.spawn(3);
      b.step(200);
    }
    expect(crowded.stage.visual.x).not.toBeCloseTo(free.stage.visual.x, 0);
  });
});
