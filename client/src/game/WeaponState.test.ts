import { describe, expect, it } from 'vitest';
import { WEAPON_SWITCH_MS, WEAPONS } from '../../../shared/constants';
import type { WeaponId } from '../../../shared/constants';
import { createShotBucket, takeShotToken } from '../../../shared/rules';
import { PRESS_BUFFER_MS, WeaponState, type WeaponEvent } from './WeaponState';

function shots(events: WeaponEvent[]): number {
  return events.filter((e) => e.type === 'shot').length;
}

function types(events: WeaponEvent[]): string[] {
  return events.map((e) => e.type);
}

/** Simulates holding the trigger from `t0` for `ms` at a given frame time; returns shot timestamps. */
/**
 * How many of these shots the server's shot rate check (shared token bucket, ADR-0019) accepts when each one
 * reaches it `delays[i % delays.length]` ms late (in order: a late shot holds up the ones behind it).
 */
function serverAccepted(times: readonly number[], weapon: WeaponId, delays: readonly number[] = [0]): number {
  const bucket = createShotBucket();
  let last = Number.NEGATIVE_INFINITY;
  let n = 0;
  for (let i = 0; i < times.length; i++) {
    const at = Math.max(last, times[i]! + delays[i % delays.length]!);
    last = at;
    if (takeShotToken(bucket, weapon, at)) n++;
  }
  return n;
}

/** Network delays of up to 200 ms. */
const JITTER = [0, 180, 20, 0, 200, 5, 90, 0, 150, 150, 0, 60, 200, 0, 0, 110, 30, 190, 0, 70];

function hold(w: WeaponState, t0: number, ms: number, frameMs = 1000 / 60): number[] {
  const times: number[] = [];
  const first = w.pressTrigger(t0);
  if (shots(first) > 0) times.push(t0);
  for (let t = t0 + frameMs; t <= t0 + ms; t += frameMs) {
    if (shots(w.update(t)) > 0) times.push(t);
  }
  w.releaseTrigger();
  return times;
}

describe('WeaponState basics', () => {
  it('starts with full magazines on the blaster and cycles weapons in order', () => {
    const w = new WeaponState();
    expect(w.weapon).toBe('blaster');
    expect(w.ammo('blaster')).toBe(WEAPONS.blaster.magazine);
    expect(w.ammo('rifle')).toBe(WEAPONS.rifle.magazine);
    expect(w.ammo('rail')).toBe(WEAPONS.rail.magazine);
    expect(w.nextWeapon()).toBe('rifle');
    expect(w.canFire(0)).toBe(true);
  });

  it('fires one shot per press for semi-automatic weapons and decrements ammo', () => {
    const w = new WeaponState();
    const ev = w.pressTrigger(1000);
    expect(ev).toEqual([{ type: 'shot', weapon: 'blaster', ammo: WEAPONS.blaster.magazine - 1 }]);
    // Holding does not fire again.
    for (let t = 1000; t < 3000; t += 16) expect(shots(w.update(t))).toBe(0);
    w.releaseTrigger();
    expect(shots(w.pressTrigger(3000))).toBe(1);
    expect(w.ammo()).toBe(WEAPONS.blaster.magazine - 2);
  });

  it('enforces the fire interval and buffers a press that arrives just before the weapon is ready', () => {
    const w = new WeaponState();
    const iv = WEAPONS.blaster.fireIntervalMs;
    expect(shots(w.pressTrigger(0))).toBe(1);
    w.releaseTrigger();
    // Too early (outside the buffer window): dropped, even once the weapon becomes ready.
    expect(shots(w.pressTrigger(iv - PRESS_BUFFER_MS - 50))).toBe(0);
    w.releaseTrigger();
    expect(shots(w.update(iv + 10))).toBe(0);
    // Inside the buffer window: fires as soon as ready, even after a quick release.
    const t1 = iv + 20;
    expect(shots(w.pressTrigger(t1))).toBe(1);
    w.releaseTrigger();
    expect(shots(w.pressTrigger(t1 + iv - 60))).toBe(0);
    w.releaseTrigger();
    expect(shots(w.update(t1 + iv - 1))).toBe(0);
    expect(shots(w.update(t1 + iv))).toBe(1);
    // And only once.
    expect(shots(w.update(t1 + iv * 3))).toBe(0);
  });

  it('keeps firing while an automatic trigger is held, at the nominal rate despite frame quantisation', () => {
    const w = new WeaponState({ weapon: 'rifle' });
    const iv = WEAPONS.rifle.fireIntervalMs;
    const times = hold(w, 0, 2000);
    // 0..2000 ms at 110 ms → 19 shots (0, 110, ..., 1980) when the schedule is kept exactly.
    expect(times.length).toBeGreaterThanOrEqual(18);
    expect(times.length).toBeLessThanOrEqual(Math.floor(2000 / iv) + 1);
    // The server accepts every shot, even with network jitter on the way.
    expect(serverAccepted(times, 'rifle')).toBe(times.length);
    expect(serverAccepted(times, 'rifle', JITTER)).toBe(times.length);
    expect(w.ammo()).toBe(WEAPONS.rifle.magazine - times.length);
  });

  it('keeps an automatic weapon within the rate limit at low frame rates', () => {
    const w = new WeaponState({ weapon: 'rifle' });
    const iv = WEAPONS.rifle.fireIntervalMs;
    const times = hold(w, 0, 2000, 100); // 10 fps
    expect(serverAccepted(times, 'rifle', JITTER)).toBe(times.length);
    // Average rate does not exceed the nominal rate by more than the catch-up allowance.
    const avg = (times[times.length - 1] - times[0]) / (times.length - 1);
    expect(avg).toBeGreaterThanOrEqual(iv - 30);
  });

  it('stops automatic fire on release', () => {
    const w = new WeaponState({ weapon: 'rifle' });
    w.pressTrigger(0);
    w.releaseTrigger();
    for (let t = 0; t < 1000; t += 16) expect(shots(w.update(t))).toBe(0);
  });
});

describe('WeaponState reload', () => {
  it('dry-clicks and reloads automatically when firing an empty magazine', () => {
    const w = new WeaponState({ weapon: 'rail' });
    const iv = WEAPONS.rail.fireIntervalMs;
    let t = 0;
    for (let i = 0; i < WEAPONS.rail.magazine; i++) {
      expect(shots(w.pressTrigger(t))).toBe(1);
      w.releaseTrigger();
      t += iv;
    }
    expect(w.ammo()).toBe(0);
    const ev = w.pressTrigger(t);
    expect(types(ev)).toEqual(['empty', 'reload_start']);
    expect(ev[1]).toEqual({ type: 'reload_start', weapon: 'rail', durationMs: WEAPONS.rail.reloadMs });
    w.releaseTrigger();
    expect(w.isReloading(t + 10)).toBe(true);
    expect(w.reloadProgress(t + WEAPONS.rail.reloadMs / 2)).toBeCloseTo(0.5);
    // No firing during the reload.
    expect(shots(w.pressTrigger(t + 100))).toBe(0);
    w.releaseTrigger();
    const done = w.update(t + WEAPONS.rail.reloadMs);
    expect(types(done)).toEqual(['reload_done']);
    expect(w.ammo()).toBe(WEAPONS.rail.magazine);
    expect(w.reloadProgress(t + WEAPONS.rail.reloadMs)).toBeNull();
  });

  it('resumes automatic fire after the auto-reload while the trigger is still held', () => {
    const w = new WeaponState({ weapon: 'rifle' });
    const def = WEAPONS.rifle;
    const all: WeaponEvent[] = [...w.pressTrigger(0)];
    let t = 0;
    const end = def.magazine * def.fireIntervalMs + def.reloadMs + 1000;
    for (t = 16; t < end; t += 16) all.push(...w.update(t));
    const kinds = types(all);
    expect(kinds.filter((k) => k === 'empty')).toHaveLength(1);
    expect(kinds).toContain('reload_start');
    expect(kinds).toContain('reload_done');
    const firstReloadDone = kinds.indexOf('reload_done');
    expect(shots(all.slice(firstReloadDone))).toBeGreaterThan(0);
  });

  it('manual reload only when not full, and not twice', () => {
    const w = new WeaponState();
    expect(w.reload(0)).toEqual([]);
    w.pressTrigger(0);
    w.releaseTrigger();
    expect(types(w.reload(10))).toEqual(['reload_start']);
    expect(w.reload(20)).toEqual([]);
    expect(types(w.update(10 + WEAPONS.blaster.reloadMs))).toEqual(['reload_done']);
    expect(w.ammo()).toBe(WEAPONS.blaster.magazine);
  });
});

describe('WeaponState switching', () => {
  it('switches with a delay, blocks firing meanwhile and keeps per-weapon ammo', () => {
    const w = new WeaponState();
    w.pressTrigger(0);
    w.releaseTrigger();
    const ev = w.switchTo(undefined, 1000);
    expect(ev).toEqual([{ type: 'switch_start', from: 'blaster', to: 'rifle', durationMs: WEAPON_SWITCH_MS }]);
    expect(w.weapon).toBe('rifle');
    expect(w.switchProgress(1000 + WEAPON_SWITCH_MS / 2)).toBeCloseTo(0.5);
    expect(shots(w.pressTrigger(1100))).toBe(0);
    w.releaseTrigger();
    expect(types(w.update(1000 + WEAPON_SWITCH_MS))).toEqual(['switch_done']);
    expect(shots(w.pressTrigger(1000 + WEAPON_SWITCH_MS))).toBe(1);
    w.releaseTrigger();
    expect(w.ammo('blaster')).toBe(WEAPONS.blaster.magazine - 1);
    expect(w.ammo('rifle')).toBe(WEAPONS.rifle.magazine - 1);
  });

  it('cancels a reload when switching (the magazine stays as it was)', () => {
    const w = new WeaponState();
    w.pressTrigger(0);
    w.releaseTrigger();
    w.reload(10);
    const ev = w.switchTo('rail', 100);
    expect(types(ev)).toEqual(['reload_cancel', 'switch_start']);
    expect(w.isReloading(200)).toBe(false);
    expect(w.ammo('blaster')).toBe(WEAPONS.blaster.magazine - 1);
  });

  it('applies the new weapon interval measured from the previous shot of any weapon (server rate rule)', () => {
    const w = new WeaponState();
    w.pressTrigger(0);
    w.releaseTrigger();
    w.switchTo('rail', 10);
    w.update(10 + WEAPON_SWITCH_MS);
    // The rail needs 1100 ms since the blaster shot.
    expect(shots(w.pressTrigger(500))).toBe(0);
    w.releaseTrigger();
    expect(shots(w.pressTrigger(WEAPONS.rail.fireIntervalMs))).toBe(1);
  });

  it('ignores switching to the current or an unknown weapon', () => {
    const w = new WeaponState();
    expect(w.switchTo('blaster', 0)).toEqual([]);
    expect(w.switchTo('laser' as WeaponId, 0)).toEqual([]);
  });
});

describe('WeaponState death, respawn and enabling', () => {
  it('cannot fire, reload or switch while dead; respawn refills every magazine', () => {
    const w = new WeaponState({ weapon: 'rifle' });
    w.pressTrigger(0);
    w.update(200);
    w.reload(300);
    const ev = w.setAlive(false, 400);
    expect(types(ev)).toEqual(['reload_cancel']);
    expect(w.triggerHeld).toBe(false);
    expect(shots(w.pressTrigger(1000))).toBe(0);
    expect(w.reload(1000)).toEqual([]);
    expect(w.switchTo(undefined, 1000)).toEqual([]);
    w.releaseTrigger();
    w.setAlive(true, 5000);
    expect(w.ammo('rifle')).toBe(WEAPONS.rifle.magazine);
    expect(w.ammo('blaster')).toBe(WEAPONS.blaster.magazine);
    expect(shots(w.pressTrigger(5000))).toBe(1);
  });

  it('does not fire while disabled; a held automatic trigger fires once re-enabled', () => {
    const w = new WeaponState({ weapon: 'rifle' });
    w.setEnabled(false);
    expect(shots(w.pressTrigger(0))).toBe(0);
    expect(shots(w.update(500))).toBe(0);
    w.setEnabled(true);
    expect(shots(w.update(516))).toBe(1);
  });

  it('drops a semi-automatic press made while disabled', () => {
    const w = new WeaponState();
    w.setEnabled(false);
    w.pressTrigger(0);
    w.releaseTrigger();
    w.setEnabled(true);
    expect(shots(w.update(16))).toBe(0);
  });
});

describe('WeaponState and the server shot rate check (ADR-0019)', () => {
  it('every shot of a mixed session with weapon switches passes the shared token bucket despite 0-180 ms jitter', () => {
    for (let seed = 1; seed <= 100; seed++) {
      let x = (seed * 2654435761) >>> 0;
      const rnd = () => {
        x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
        return x / 2 ** 32;
      };
      const w = new WeaponState({ weapon: 'rifle' });
      const fired: { t: number; w: WeaponId }[] = [];
      let t = 0;
      for (const weapon of ['rifle', 'rail', 'blaster', 'rifle', 'blaster', 'rail', 'rifle'] as WeaponId[]) {
        if (weapon !== w.weapon) w.switchTo(weapon, t);
        w.refill();
        const end = t + 400 + rnd() * 2500;
        let held = false;
        // Irregular frames (10-40 ms); semi-automatic weapons are tapped every frame.
        for (; t < end; t += 10 + rnd() * 30) {
          const events = held ? w.update(t) : w.pressTrigger(t);
          held = true;
          if (!WEAPONS[weapon].automatic) {
            w.releaseTrigger();
            held = false;
          }
          for (const e of events) if (e.type === 'shot') fired.push({ t, w: e.weapon });
        }
        w.releaseTrigger();
      }
      const bucket = createShotBucket();
      let last = Number.NEGATIVE_INFINITY;
      let accepted = 0;
      for (const s of fired) {
        // Jitter tolerance for the rifle: (SHOT_BURST - 1) * 110 = 220 ms minus the client's catch-up (<= 30 ms).
        const at = Math.max(last, s.t + rnd() * 180);
        last = at;
        if (takeShotToken(bucket, s.w, at)) accepted++;
      }
      expect(fired.length).toBeGreaterThan(20);
      expect(accepted).toBe(fired.length);
    }
  });
});
