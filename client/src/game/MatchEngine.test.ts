// MatchEngine without a browser: fake clock, connection and ports; real store, tracker, identity, weapons.
// The order of every call in long runs is covered by GameController.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameSettings } from '../../../shared/constants';
import type { PlayerState, RoomSnapshot, ServerMessage } from '../../../shared/protocol';
import { RoomStore } from '../state/RoomStore';
import type { DetectedPose } from '../types';
import { ArView } from './arView';
import { BonusStage } from './bonusStage';
import { DroneStage } from './droneStage';
import { MatchEngine, type MatchOptions } from './MatchEngine';
import type { MatchPorts } from './matchPorts';
import { FakeConn, OUTFIT, fakePorts, person, picture, testRoom } from './test-helpers';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'], now: 1_000_000 });
  vi.advanceTimersByTime(1000);
});
afterEach(() => vi.useRealTimers());

const now = (): number => performance.now();
const settings = (p: Partial<GameSettings>): GameSettings => ({ ...testRoom().settings, place: 'private', bonuses: false, ...p });

function match(room: Partial<RoomSnapshot> | null, opts: Partial<MatchOptions> = {}, change: (ports: MatchPorts) => void = () => undefined) {
  // Nothing here may need a browser.
  expect(typeof window).toBe('undefined');
  const conn = new FakeConn(now);
  const store = new RoomStore(conn, { storage: null });
  if (room) conn.receive({ t: 'welcome', playerId: 'p1', token: 't', room: testRoom({ settings: settings({}), ...room }) } as ServerMessage);
  const { ports, state } = fakePorts(now, conn, store);
  const listenersBefore = conn.listeners;
  change(ports);
  const engine = new MatchEngine(ports, { mode: room ? 'online' : 'practice', bonus: false, seed: 4, ...opts });
  engine.setScreen(844, 390, 2);
  engine.start();
  let people: DetectedPose[] = [];
  let n = 0;
  const run = (ms: number): void => {
    for (let i = 0; i < ms / 16; i++) {
      vi.advanceTimersByTime(16);
      if (state.detecting && n++ % 6 === 0) engine.onDetection(picture(now() - 40, ...people));
      engine.frame(now());
    }
  };
  const shots = () => conn.sent.filter((m) => m.t === 'shot');
  const fire = (): void => {
    engine.fireDown();
    run(16);
    engine.fireUp();
  };
  const at = (): number => conn.serverNow();
  const answer = (hit: object | null, blocked: object | null = null): void =>
    conn.receive({
      t: 'shot', shooterId: 'p1', weapon: 'blaster', seq: shots()[shots().length - 1].seq, at: at(), blocked,
      hit: hit && { targetId: 'p2', zone: 'torso', damage: 20, health: 80, killed: false, anchor: null, ...hit },
    } as ServerMessage);
  const hurt = (hit: object): void =>
    conn.receive({
      t: 'shot', shooterId: 'p2', weapon: 'rifle', seq: 1, at: at(), blocked: null,
      hit: { targetId: 'p1', zone: 'torso', damage: 20, health: 80, killed: false, anchor: null, ...hit },
    } as ServerMessage);
  const push = (patch: Partial<RoomSnapshot>, me: Partial<PlayerState> = {}): void => {
    const r = store.room as RoomSnapshot;
    conn.receive({ t: 'room', room: { ...r, ...patch, players: r.players.map((p) => (p.id === 'p1' ? { ...p, ...me } : p)) } });
  };
  /** What happened since the last call. */
  const calls = (): string[] => state.calls.splice(0);
  return { engine, conn, listenersBefore, store, state, run, fire, shots, answer, hurt, push, calls, at, see: (...p: DetectedPose[]) => (people = p) };
}

/** Anna stands under the crosshair and has her name. */
function facingAnna(room: Partial<RoomSnapshot> = {}) {
  const m = match(room);
  m.see(person(0.5, OUTFIT.anna));
  m.run(1500);
  expect(m.state.drawn).toEqual(['Anna']);
  m.calls();
  return m;
}

describe('MatchEngine: shots', () => {
  it('sends a claim, then shows the answer: hit, headshot, kill, blocked, shield', () => {
    const m = facingAnna();
    m.fire();
    expect(m.shots()).toMatchObject([{ seq: 1, weapon: 'blaster', hit: { targetId: 'p2', zone: 'torso' } }]);
    expect(m.calls().slice(0, 3)).toEqual(['fx.fire', 'sfx.play shot_blaster', 'haptics.pulse shot']);
    m.answer({});
    expect(m.calls()).toEqual(['fx.confirmHit', 'sfx.play hit', 'haptics.pulse hit']);
    const next = (hit: object | null, blocked: object | null = null): string[] => {
      m.run(500);
      m.fire();
      m.calls();
      m.answer(hit, blocked);
      return m.calls();
    };
    expect(next({ zone: 'head' })).toContain('sfx.play headshot');
    expect(next(null, { targetId: 'p2', reason: 'protected', anchor: null })).toEqual(['fx.blocked', 'sfx.play blocked']);
    expect(next({ damage: 0, shielded: 20, shield: 5 })).toEqual(['fx.confirmHit', 'fx.shieldHit', 'sfx.play shield_hit', 'haptics.pulse hit']);
    expect(next({ killed: true, health: 0 })).toEqual(['fx.confirmHit', 'sfx.play kill', 'haptics.pulse kill', 'hud.addKill']);
    expect(m.engine.debug()).toMatchObject({ hitsConfirmed: 4, shotsFired: 5, pendingShots: 0 });
  });

  it('a shot past everybody is a miss', () => {
    const m = match({});
    m.run(100);
    m.fire();
    expect(m.shots()).toMatchObject([{ hit: null }]);
  });

  it('zooms the detector in with the scope', () => {
    const m = facingAnna();
    m.engine.scope();
    m.run(32);
    expect(m.state.zoom).toBe(1.5);
    expect(m.state.crops[m.state.crops.length - 1].w).toBeCloseTo(1 / 1.5, 3);
    m.engine.scope();
    m.run(32);
    expect(m.state.crops[m.state.crops.length - 1]).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    const { length } = m.state.crops;
    m.run(200);
    expect(m.state.crops).toHaveLength(length);
    m.engine.resendCrop();
    m.run(32);
    expect(m.state.crops).toHaveLength(length + 1);
  });

  it('nothing shoots while a menu covers the game', () => {
    const m = facingAnna();
    m.state.blocked = true;
    m.fire();
    m.run(100);
    expect(m.shots()).toEqual([]);
    expect(m.state.hud?.fireState).toBe('locked');
  });
});

describe('MatchEngine: my player', () => {
  it('dies, cannot shoot, and comes back', () => {
    const m = facingAnna();
    m.hurt({ damage: 100, health: 0, killed: true });
    expect(m.calls()).toEqual(expect.arrayContaining(['fx.damageTaken', 'sfx.play death', 'fx.death', 'releaseControls', 'hud.addKill']));
    m.run(100);
    m.fire();
    expect(m.shots()).toEqual([]);
    expect(m.state.hud).toMatchObject({ alive: false, fireState: 'dead' });
    expect(m.state.args.get('hud.setDeath')).toMatchObject([{ killerName: 'Anna' }]);
    m.calls();
    m.conn.receive({ t: 'respawn', playerId: 'p1', health: 100, protectedUntil: m.at() + 1000, at: m.at() } as ServerMessage);
    expect(m.calls()).toEqual(expect.arrayContaining(['fx.respawn', 'sfx.play respawn']));
    m.run(400);
    m.fire();
    expect(m.shots()).toHaveLength(1);
  });

  it('follows the snapshot after a lost connection', () => {
    const m = facingAnna();
    m.conn.setStatus('reconnecting');
    m.run(100);
    expect(m.state.hud).toMatchObject({ connectionLost: true, fireState: 'locked' });
    m.fire();
    expect(m.shots()).toEqual([]);
    m.conn.setStatus('open');
    m.push({}, { alive: false, health: 0, respawnAt: m.at() + 2000 });
    m.run(50);
    expect(m.calls()).toContain('fx.death');
    m.push({}, { alive: true, health: 100 });
    m.run(50);
    expect(m.calls()).toContain('fx.respawn');
  });

  it('gets the bonus weapon the server still holds after a resume, once', () => {
    const m = match({});
    m.run(50);
    m.push({}, { special: { weapon: 'nova', until: m.at() + 5000, charges: 3 } });
    m.run(50);
    expect(m.engine.debug()).toMatchObject({ weapon: 'nova', ammo: 3 });
    m.run(5200);
    expect(m.engine.debug().weapon).toBe('blaster');
  });
});

describe('MatchEngine: the course of a match', () => {
  it('counts down, starts, ends, and a new match starts fresh', () => {
    const m = match({ phase: 'countdown' });
    m.push({ phaseEndsAt: m.at() + 2900 });
    m.run(2950);
    expect(m.calls().filter((c) => c.startsWith('sfx'))).toEqual(['sfx.play countdown', 'sfx.play countdown', 'sfx.play countdown', 'sfx.play go']);
    m.push({ phase: 'playing', phaseEndsAt: m.at() + 60_000 });
    m.run(100);
    m.fire();
    expect(m.engine.debug()).toMatchObject({ ammo: 11, pendingShots: 1 });
    m.push({ phase: 'ended', phaseEndsAt: null });
    m.run(50);
    expect(m.state.args.get('hud.setCenterMessage')).toEqual(['MATCH OVER']);
    m.push({ phase: 'countdown', phaseEndsAt: m.at() + 3000 });
    m.run(50);
    expect(m.calls()).toEqual(expect.arrayContaining(['fx.clear', 'hud.clearTransient']));
    expect(m.engine.debug()).toMatchObject({ ammo: 12, pendingShots: 0, hitsConfirmed: 0 });
  });

  it('in the background: no sound, no vibration, no shots, no movement; afterwards people are new', () => {
    const m = facingAnna({ settings: settings({ place: 'private' }) });
    m.engine.fireDown();
    m.engine.pause();
    expect(m.calls()).toEqual(expect.arrayContaining(['releaseControls', 'sfx.setHeartbeat 0']));
    m.hurt({});
    m.hurt({ killed: true, health: 0 });
    expect(m.calls().filter((c) => c.startsWith('sfx.play') || c.startsWith('haptics'))).toEqual([]);
    const { frames } = m.engine.debug();
    m.run(200);
    expect(m.engine.debug().frames).toBe(frames);
    m.engine.resume();
    m.see();
    m.run(50);
    expect(m.calls()).toContain('fx.clear');
    expect(m.state.drawn).toEqual([]);
  });

  it('stop() lets everything go', () => {
    const m = match({ settings: settings({ place: 'public' }) });
    const before = m.conn.listeners;
    m.engine.stop();
    expect(m.conn.listeners).toBeLessThan(before);
    expect(vi.getTimerCount()).toBe(0);
    m.calls();
    m.hurt({});
    m.engine.fireDown();
    m.run(100);
    expect(m.calls()).toEqual([]);
  });
});

describe('MatchEngine: when a port fails to clean up', () => {
  it('stop() lets go of everything else', () => {
    const failed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const m = match({ settings: settings({ place: 'public', bonuses: true }) }, {}, (ports) => {
      const { onStatus } = ports.conn;
      ports.conn.onStatus = (cb) => {
        const off = onStatus.call(ports.conn, cb);
        return () => {
          off();
          throw new Error('unsubscribe');
        };
      };
      const { setHeartbeat } = ports.sfx;
      ports.sfx.setHeartbeat = (v) => {
        setHeartbeat(v);
        throw new Error('sound');
      };
    });
    const stopped = vi.spyOn(m.state.motion, 'stop');
    m.engine.stop();
    expect(failed.mock.calls.map((c) => (c[1] as Error).message)).toEqual(['unsubscribe', 'sound']);
    expect(m.conn.listeners).toBe(m.listenersBefore);
    expect(vi.getTimerCount()).toBe(0);
    expect(stopped).toHaveBeenCalledTimes(1);
    failed.mockRestore();
  });
});

describe('MatchEngine: public place', () => {
  const room = { settings: settings({ place: 'public' }) };

  it('FIRE shoots and gives no name; the shot counts for the player whom the outfit points to', () => {
    const m = match(room);
    m.see(person(0.5, OUTFIT.anna));
    m.run(1500);
    expect(m.state).toMatchObject({ drawn: [], crosshair: 'enemy' });
    expect(m.state.hud?.who).toEqual({ kind: 'who', name: 'Anna', choices: null });
    m.fire();
    m.run(200);
    expect(m.shots()).toMatchObject([{ hit: { targetId: 'p2', zone: 'torso' } }]);
    m.answer({});
    m.run(50);
    expect(m.engine.debug()).toMatchObject({ hitsConfirmed: 1, drawn: 0 });
  });

  it('WHO? gives the name, NOT ANNA takes it away', () => {
    const m = match(room);
    m.see(person(0.5, OUTFIT.anna));
    m.run(1500);
    m.engine.pressWho();
    expect(m.engine.pickWho('p2')).toBe(true);
    m.run(100);
    expect(m.state).toMatchObject({ drawn: ['Anna'], crosshair: 'enemy' });
    expect(m.state.hud?.who).toEqual({ kind: 'not', name: 'Anna', choices: null });
    m.engine.dismiss();
    m.run(100);
    expect(m.state).toMatchObject({ drawn: [], crosshair: 'unnamed' });
    m.fire();
    expect(m.shots()).toMatchObject([{ hit: null }]);
  });

  it('never hands a stranger to the drawing, and a shot at one is a miss', () => {
    const m = match(room);
    m.see(person(0.5, null), person(0.2, null));
    for (let i = 0; i < 20; i++) {
      m.run(100);
      expect(m.state.drawn).toEqual([]);
    }
    expect(m.engine.debug().targets).toHaveLength(2);
    m.fire();
    expect(m.shots()).toMatchObject([{ hit: null }]);
  });

  it('sends movement only during the match, and never after a refusal', () => {
    const m = match({ ...room, phase: 'lobby' });
    const turn = (ms: number): number => {
      const before = m.conn.sent.length;
      for (let t = 0; t < ms; t += 64) {
        m.state.motion.turn += 1;
        m.run(64);
      }
      return m.conn.sent.slice(before).filter((s) => s.t === 'motion').length;
    };
    expect(turn(1000)).toBe(0);
    m.push({ phase: 'playing' });
    expect(turn(1000)).toBeGreaterThan(1);
    m.state.refused = true;
    expect(turn(1000)).toBe(0);
    m.state.refused = false;
    m.engine.pause();
    expect(turn(1000)).toBe(0);
  });
});

describe('MatchEngine: practice', () => {
  it('shoots at people and drones by default', () => {
    const m = match(null, { drones: 1 });
    m.state.motion.state = 'unavailable';
    m.see(person(0.2, null));
    m.run(1000);
    expect([...m.state.drawn].sort()).toEqual(['DRONE 1', 'DUMMY 1']);
  });

  it('moves the view first, then the drones, then the bonus target', () => {
    const m = match(null, { drones: 1, bonus: { firstMs: 100 } });
    m.run(500);
    const order: string[] = [];
    const note = (name: string) => (): void => void order.push(name);
    const spies = [
      vi.spyOn(BonusStage.prototype, 'step').mockImplementation(note('bonus')),
      vi.spyOn(DroneStage.prototype, 'step').mockImplementation(note('drones')),
      vi.spyOn(ArView.prototype, 'update').mockImplementation(note('view')),
    ];
    m.engine.frame(now());
    for (const s of spies) s.mockRestore();
    expect(order).toEqual(['view', 'drones', 'bonus']);
  });

  it('drones only: people in the picture are nothing to aim at, and the detector is not needed', () => {
    const m = match(null, { drones: 1, practicePeople: false });
    m.state.motion.state = 'unavailable';
    m.see(person(0.5, null), person(0.2, null));
    m.run(1000);
    expect(m.state.drawn).toEqual(['DRONE 1']);
    m.state.detecting = false;
    m.run(500);
    for (let i = 0; i < 12 && m.engine.debug().kills === 0; i++) {
      const [d] = m.engine.debug().drones;
      if (Math.abs(d.x - 422) < d.size / 2) m.fire();
      m.run(400);
    }
    expect(m.engine.debug().kills).toBe(1);
    expect(m.engine.debug().tracks).toEqual([]);
    expect(m.state.crops).toEqual([]);
  });
});
