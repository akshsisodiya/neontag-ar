// A recorded run of the game screen (issue #79). Scripted matches play against a fake clock, connection, camera, detector and
// sensors, with the real store, tracker, identity, weapons and practice rules. Everything the game does to the outside is written
// down in order and compared with client/src/game/recordings/*.txt, which were recorded before the match logic moved out of
// GameController.
//
// A difference means that players get something else than before. If that is wanted: `npx vitest run GameController -u`, and
// look at the difference of the recording.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { quatFromEuler, type Quat } from '../ar/devicePose';
import type { AppContext, CropRect, DetectedPose, DetectionFrame, MotionState, RenderTarget } from '../types';
import type { GameSettings } from '../../../shared/constants';
import type { PlayerState, RoomSnapshot, ServerMessage } from '../../../shared/protocol';
import { RoomStore } from '../state/RoomStore';
import { FakeConn, OUTFIT, SERVER_OFFSET, person, picture, testRoom } from './test-helpers';

/** What the mocked browser parts write to. `game`: what the match itself does; `shell`: camera, detector, page. */
const rec = vi.hoisted(() => {
  const round = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;
  const text = (v: unknown): string =>
    JSON.stringify(v, (_k, x: unknown) => {
      if (typeof x === 'number') return Number.isFinite(x) ? round(x) : String(x);
      if (x && typeof x === 'object' && !Array.isArray(x)) {
        const o = x as Record<string, unknown>;
        return Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
      }
      return x;
    }) ?? 'undefined';
  const hash = (s: string): string => {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(16).padStart(8, '0');
  };
  const r = {
    game: [] as string[],
    shell: [] as string[],
    frame: 0,
    /** Per frame: what only matters as a whole (drawing, sensor readings). */
    frameData: [] as string[],
    targets: [] as unknown[],
    hudState: null as unknown,
    hud: null as null | { cb: Record<string, () => void>; held: boolean },
    menuItems: [] as Array<{ id: string; label: string; onSelect: () => void }>,
    confirmAnswer: true,
    view: {} as Record<string, unknown>,
    text,
    hash,
    log(name: string, ...args: unknown[]): void {
      r.game.push(`${r.frame} ${name}(${args.map(text).join(', ')})`);
    },
    logShell(name: string, ...args: unknown[]): void {
      r.shell.push(`${r.frame} ${name}(${args.map(text).join(', ')})`);
    },
    /** An object that writes down every method call. */
    recorder(prefix: string, own: Record<string, unknown> = {}): object {
      return new Proxy(own, {
        get(o, key) {
          if (typeof key !== 'string' || key in o || key === 'then') return Reflect.get(o, key) as unknown;
          return (...args: unknown[]) => r.log(`${prefix}.${key}`, ...args);
        },
      });
    },
    element(tag: string): unknown {
      const el = Object.assign(new EventTarget(), {
        tagName: tag.toUpperCase(),
        style: {} as Record<string, string>,
        dataset: {} as Record<string, string>,
        classList: { add: () => undefined, remove: () => undefined },
        append: () => undefined,
        remove: () => undefined,
        getBoundingClientRect: () => ({ width: innerWidth, height: innerHeight }),
      });
      return el;
    },
  };
  return r;
});

vi.mock('../fx/FxEngine', () => ({
  FxEngine: class {
    constructor() {
      return rec.recorder('fx', {
        render: (now: number, targets: RenderTarget[], hud: unknown) => {
          rec.frameData.push(rec.text({ now, targets, hud }));
          rec.targets = targets;
          rec.hudState = hud;
        },
      });
    }
  },
}));
vi.mock('../ui/fonts', () => ({ fontsReady: () => Promise.resolve(true) }));
vi.mock('./dom', async (original) => ({ ...(await original<object>()), h: (tag: string) => rec.element(tag) }));
vi.mock('./Hud', () => ({
  Hud: class {
    constructor(mode: string, cb: Record<string, () => void>) {
      rec.view = {};
      const state = { cb, held: false };
      rec.hud = state;
      rec.log('hud.new', mode);
      const release = (): void => {
        if (state.held) rec.log('hud.releaseFire');
        state.held = false;
      };
      return rec.recorder('hud', {
        el: rec.element('div'),
        releaseFire: release,
        dispose: () => undefined,
        tick: (now: number) => rec.frameData.push(`tick ${now}`),
        // Only what changed since the last update.
        update: (v: Record<string, unknown>) => {
          const changed = Object.keys(v).filter((k) => rec.text(v[k]) !== rec.text(rec.view[k])).sort();
          if (changed.some((k) => k !== 'timerMs')) rec.log('hud.update', Object.fromEntries(changed.map((k) => [k, v[k] ?? null])));
          else rec.frameData.push(`update ${rec.text(v)}`);
          rec.view = { ...v };
        },
        setMotion: (v: unknown) => rec.frameData.push(`motion ${rec.text(v)}`),
        setDeath: (v: unknown) => rec.frameData.push(`death ${rec.text(v)}`),
        setCountdown: (t: unknown, tilt: unknown) => rec.frameData.push(`countdown ${rec.text([t, tilt])}`),
      });
    }
  },
}));
vi.mock('./overlays', () => {
  class Overlay {
    el = rec.element('div');
    kind: string | null = null;
    visible = false;
    isOpen = false;
    show(v?: { kind: string }): void {
      if (v) {
        this.kind = v.kind;
        rec.logShell('error.show', v.kind);
      }
      this.visible = true;
    }
    hide(): void {
      this.kind = null;
      this.visible = false;
    }
    set(): void {}
    open(items: typeof rec.menuItems): void {
      rec.menuItems = items;
      this.isOpen = true;
      rec.logShell('menu.open', items.map((i) => i.id));
    }
    close(): void {
      this.isOpen = false;
    }
    dismiss(): void {
      this.isOpen = false;
    }
    ask(title: string): Promise<boolean> {
      rec.logShell('confirm.ask', title);
      return Promise.resolve(rec.confirmAnswer);
    }
    dispose(): void {}
  }
  return { ConfirmDialog: Overlay, ErrorOverlay: Overlay, LoadingOverlay: Overlay, MenuSheet: Overlay };
});

import type { MatchEngine } from './MatchEngine';
import { GameController } from './GameController';

const FRAME_MS = 16;
let raf: Map<number, (now: number) => void>;
let rafId = 0;

class FakeWindow extends EventTarget {
  devicePixelRatio = 3;
  __neontag?: Record<string, unknown>;
  live = 0;
  override addEventListener(...a: Parameters<EventTarget['addEventListener']>): void {
    this.live++;
    super.addEventListener(...a);
  }
  override removeEventListener(...a: Parameters<EventTarget['removeEventListener']>): void {
    this.live--;
    super.removeEventListener(...a);
  }
}
let win: FakeWindow;
let doc: EventTarget & { hidden: boolean };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'], now: 50_000 });
  vi.advanceTimersByTime(1000);
  // The practice schedule draws from Math.random: the same numbers each time, and the order of the draws counts.
  let seed = 7;
  vi.spyOn(Math, 'random').mockImplementation(() => (seed = (seed * 16807) % 2147483647) / 2147483647);
  raf = new Map();
  rafId = 0;
  win = new FakeWindow();
  doc = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('innerWidth', 844);
  vi.stubGlobal('innerHeight', 390);
  vi.stubGlobal('location', { search: '' });
  vi.stubGlobal('navigator', { userAgent: 'Android', maxTouchPoints: 5 });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('requestAnimationFrame', (cb: (now: number) => void) => (raf.set(++rafId, cb), rafId));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => raf.delete(id));
  rec.game = [];
  rec.shell = [];
  rec.frame = 0;
  rec.frameData = [];
  rec.menuItems = [];
  rec.confirmAnswer = true;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Debug = Record<string, unknown> & { targets: Array<{ playerId: string; trackId: number; aimed: boolean }>; renderErrors: number };

function setup(mode: 'online' | 'practice', room: RoomSnapshot | null = null) {
  const conn = new FakeConn(() => performance.now());
  conn.onSend = (m) => rec.log('send', m);
  const store = new RoomStore(conn, { storage: null });
  const push = (r: RoomSnapshot): void => conn.receive({ t: 'room', room: r });
  if (room) conn.receive({ t: 'welcome', playerId: 'p1', token: 't', room } as ServerMessage);
  const sensor = { state: 'active' as MotionState, needsGesture: false, permission: 'not_needed', turn: 0, tilt: 0, angle: 90 };
  const motion = rec.recorder('motion', {
    askedByGame: false,
    get state() {
      return sensor.state;
    },
    get needsGesture() {
      return sensor.needsGesture;
    },
    get permission() {
      return sensor.permission;
    },
    screenAngle: () => sensor.angle,
    request: () => (rec.log('motion.request'), Promise.resolve(sensor.state)),
    readPose: (at: number, out: Quat) => {
      rec.frameData.push(`pose ${at}`);
      quatFromEuler(sensor.turn, sensor.tilt, -90, out);
      return true;
    },
  });
  const camera = {
    video: rec.element('video'),
    facing: 'environment',
    active: false,
    videoWidth: 1280,
    videoHeight: 720,
    start(facing: string) {
      rec.logShell('camera.start', facing);
      camera.active = true;
      return Promise.resolve();
    },
    stop() {
      rec.logShell('camera.stop');
      camera.active = false;
    },
  };
  let onFrame: ((f: DetectionFrame) => void) | null = null;
  const pipeline = {
    stats: { fps: 10, inferenceMs: 20, latencyMs: 30 },
    init: () => Promise.resolve({ delegate: 'CPU', inWorker: true, model: 'lite' }),
    start: () => rec.logShell('pipeline.start'),
    stop: () => rec.logShell('pipeline.stop'),
    setCrop: (c: CropRect) => rec.log('pipeline.setCrop', c),
    onFrame: (cb: (f: DetectionFrame) => void) => {
      onFrame = cb;
      return () => (onFrame = null);
    },
    onError: () => () => undefined,
  };
  const orientation = { blocked: false, cbs: new Set<(b: boolean) => void>() };
  const settings = { name: 'Me', model: 'lite', muted: false, haptics: true, showSkeleton: false, leftHanded: false, motionRefused: false, testerReport: false };
  const ctx = {
    conn,
    store,
    camera,
    motion,
    clock: { ready: true, errorMs: 7.4, toServer: (t: number) => t + SERVER_OFFSET },
    orientation: {
      get blocked() {
        return orientation.blocked;
      },
      onChange: (cb: (b: boolean) => void) => (orientation.cbs.add(cb), () => orientation.cbs.delete(cb)),
    },
    ensureVision: () => Promise.resolve(pipeline),
    sfx: rec.recorder('sfx', { muted: false, unlock: () => Promise.resolve() }),
    haptics: rec.recorder('haptics'),
    settings,
    saveSettings: (p: object) => void Object.assign(settings, p),
    navigate: (r: unknown) => rec.logShell('navigate', r),
    toast: () => undefined,
  } as unknown as AppContext;

  const game = new GameController(ctx, mode);
  let people: () => DetectedPose[] = () => [];
  let sinceDetection = 0;
  const debug = (): Debug => (win.__neontag?.debug as () => Debug)();

  /** Runs pictures for `ms`; the detector delivers every sixth one. `each` runs before each. */
  const run = async (ms: number, each?: (i: number) => void): Promise<void> => {
    for (let i = 0; i < Math.round(ms / FRAME_MS); i++) {
      vi.advanceTimersByTime(FRAME_MS);
      each?.(i);
      if (onFrame && ++sinceDetection >= 6) {
        sinceDetection = 0;
        onFrame(picture(performance.now() - 40, ...people()));
      }
      const due = [...raf.values()];
      raf.clear();
      rec.frame++;
      for (const cb of due) cb(performance.now());
      if (rec.frameData.length) rec.game.push(`${rec.frame} = ${rec.hash(rec.frameData.join('\n'))}`);
      rec.frameData = [];
      await Promise.resolve();
    }
  };
  /** A line that tells what the script does, and the whole debug state. */
  const mark = (what: string): void => {
    rec.game.push(`--- ${what}: ${rec.text(debug())}`);
  };
  const press = (what: string): void => rec.hud?.cb[what]();
  const fire = async (holdMs = 32): Promise<void> => {
    if (rec.hud) rec.hud.held = true;
    press('fireDown');
    await run(holdMs);
    if (rec.hud?.held) {
      rec.hud.held = false;
      press('fireUp');
    }
  };
  const key = (type: string, code: string): void => void win.dispatchEvent(Object.assign(new Event(type), { code, repeat: false }));
  const lastSeq = (): number => {
    const shots = conn.sent.filter((m) => m.t === 'shot');
    return shots.length ? (shots[shots.length - 1] as { seq: number }).seq : 0;
  };
  const room2 = (patch: Partial<RoomSnapshot>, players: Partial<Record<string, Partial<PlayerState>>> = {}): void => {
    const cur = store.room as RoomSnapshot;
    push({ ...cur, ...patch, players: cur.players.map((p) => ({ ...p, ...players[p.id] })) });
  };
  const start = async (): Promise<void> => {
    game.mount(rec.element('main') as HTMLElement);
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  const finish = (): string => {
    const errors = debug().renderErrors;
    expect(errors).toBe(0);
    game.unmount();
    // Nothing stays behind.
    expect(win.live).toBe(0);
    expect(raf.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(orientation.cbs.size).toBe(0);
    expect(win.__neontag?.debug).toBeUndefined();
    return `${rec.game.join('\n')}\n=== camera, detector, page\n${rec.shell.join('\n')}\n`;
  };
  return {
    game, conn, store, sensor, camera, orientation, settings, run, mark, press, fire, key, lastSeq, start, finish, debug,
    room: room2,
    see: (f: () => DetectedPose[]) => (people = f),
    hide: (hidden: boolean) => {
      doc.hidden = hidden;
      doc.dispatchEvent(new Event('visibilitychange'));
    },
  };
}
type Game = ReturnType<typeof setup>;

const at = (g: Game): number => g.conn.serverNow();
const pickWho = (g: Game, id: string): boolean => (g.game as unknown as { engine: MatchEngine }).engine.pickWho(id);
/** The server's answer to my last shot. */
function answer(g: Game, targetId: string, zone: 'head' | 'torso' | 'limb', damage: number, extra: object = {}): void {
  const claim = [...g.conn.sent].reverse().find((m) => m.t === 'shot') as { hit: { anchor?: unknown } | null } | undefined;
  g.conn.receive({
    t: 'shot', shooterId: 'p1', weapon: 'blaster', seq: g.lastSeq(), at: at(g), blocked: null,
    hit: { targetId, zone, damage, health: 60, killed: false, anchor: claim?.hit?.anchor ?? null, ...extra },
  } as ServerMessage);
}
function shotBy(g: Game, shooterId: string, targetId: string | null, damage: number, extra: object = {}): void {
  g.conn.receive({
    t: 'shot', shooterId, weapon: 'rifle', seq: 5, at: at(g), blocked: null,
    hit: targetId ? { targetId, zone: 'torso', damage, health: 100 - damage, killed: false, anchor: { u: 0.2, v: 0.5 }, ...extra } : null,
  } as ServerMessage);
}
const settings = (p: Partial<GameSettings>): GameSettings => ({ ...testRoom().settings, ...p });

describe('GameController recordings', () => {
  it('public place: WHO?, hits, death, bonus targets, pause, end and a new match', async () => {
    const start = performance.now() + SERVER_OFFSET;
    const g = setup('online', testRoom({ phase: 'countdown', phaseEndsAt: start + 3000, settings: settings({ place: 'public', bonuses: true }) }));
    g.see(() => [person(0.5, OUTFIT.anna), person(0.8, OUTFIT.bo)]);
    await g.start();
    await g.run(2400, (i) => (g.sensor.turn = Math.sin(i / 9) * 6));
    g.mark('WHO? is offered');
    expect(g.debug().who).toMatchObject({ kind: 'who', name: 'Anna', choices: null });
    g.key('keydown', 'KeyX');
    await g.run(200);
    expect((g.debug().who as { choices: { name: string }[] }).choices.map((c) => c.name)).toEqual(['Anna', 'Bo']);
    pickWho(g, 'p2');
    await g.run(700);
    g.mark('picked');
    g.room({ phase: 'playing', phaseEndsAt: at(g) + 120_000 });
    await g.run(1200);

    await g.fire();
    answer(g, 'p2', 'torso', 20);
    await g.run(400);
    g.see(() => [person(0.5, OUTFIT.anna, 'head'), person(0.8, OUTFIT.bo)]);
    await g.run(600);
    await g.fire();
    answer(g, 'p2', 'head', 40);
    await g.run(300);
    await g.fire();
    g.conn.receive({ t: 'shot', shooterId: 'p1', weapon: 'blaster', seq: g.lastSeq(), at: at(g), hit: null, blocked: { targetId: 'p2', reason: 'protected', anchor: { u: 0, v: 0.2 } } } as ServerMessage);
    await g.run(300);
    await g.fire();
    answer(g, 'p2', 'torso', 5, { shielded: 15, shield: 5 });
    await g.fire(200);
    answer(g, 'p2', 'torso', 0, { shielded: 5, shield: 0 });
    await g.run(200);
    await g.fire();
    answer(g, 'p2', 'torso', 20, { killed: true, health: 0 });
    g.room({}, { p2: { alive: false, health: 0, respawnAt: at(g) + 5000 }, p1: { kills: 1 } });
    await g.run(500);
    g.mark('Anna is out');
    g.conn.receive({ t: 'respawn', playerId: 'p2', health: 100, protectedUntil: at(g) + 2000, at: at(g) } as ServerMessage);
    g.see(() => [person(0.5, OUTFIT.anna), person(0.8, OUTFIT.bo)]);
    await g.run(3400);
    g.mark('the name can be taken away');

    // Weapons and scope.
    g.press('switchWeapon');
    await g.run(700);
    await g.fire(900);
    g.press('scope');
    await g.run(300);
    g.mark('rifle, scoped');
    g.press('reload');
    await g.run(2600);
    g.press('scope');
    await g.run(100);

    // Bo is picked too: from now on both have a name.
    let pan = 0;
    g.see(() => [person(0.5 - pan, OUTFIT.anna), person(0.8 - pan, OUTFIT.bo)]);
    await g.run(1600, () => (pan = Math.min(0.3, pan + 0.004)));
    expect(g.debug().who).toMatchObject({ kind: 'who', name: 'Bo' });
    g.key('keydown', 'KeyX');
    await g.run(500);
    pickWho(g, 'p3');
    await g.run(1600, () => (pan = Math.max(0, pan - 0.004)));
    g.mark('both have a name');

    // The others.
    shotBy(g, 'p2', 'p1', 20);
    shotBy(g, 'p3', 'p1', 25);
    await g.run(100);
    shotBy(g, 'p2', 'p3', 25);
    shotBy(g, 'p3', 'p2', 0, { shielded: 20, shield: 0 });
    shotBy(g, 'p2', 'p3', 100, { killed: true, health: 0 });
    shotBy(g, 'p2', null, 0);
    shotBy(g, 'p2', 'p1', 0, { shielded: 20, shield: 30 });
    shotBy(g, 'p2', 'p1', 3, { shielded: 30, shield: 0 });
    g.room({}, { p1: { health: 15 } });
    await g.run(400);
    g.mark('low health');
    await g.fire(100);
    shotBy(g, 'p2', 'p1', 15, { killed: true, health: 0 });
    g.room({}, { p1: { health: 0, alive: false, respawnAt: at(g) + 3000 } });
    await g.fire();
    g.press('reload');
    g.press('switchWeapon');
    g.press('scope');
    await g.run(600);
    g.mark('I am out');
    g.conn.receive({ t: 'respawn', playerId: 'p1', health: 100, protectedUntil: at(g) + 1500, at: at(g) } as ServerMessage);
    await g.run(500);

    // Bonus target: beside the view, then under the crosshair.
    g.see(() => [person(0.85, OUTFIT.bo)]);
    let id = 1;
    const spawn = (): void => g.conn.receive({ t: 'bonus_spawn', id: ++id, at: at(g), expiresAt: at(g) + 8000 } as ServerMessage);
    spawn();
    await g.run(800, () => (g.sensor.turn += 0.5));
    g.mark('bonus target beside the view');
    const turnToBonus = async (): Promise<void> => {
      g.sensor.state = 'unavailable';
      await g.run(100);
      (win.__neontag?.centerBonus as () => boolean)();
      await g.run(600);
    };
    await turnToBonus();
    g.mark('bonus target under the crosshair');
    await g.fire();
    await g.run(800); // no answer: the claim is repeated
    await g.fire();
    g.conn.receive({ t: 'bonus_claimed', playerId: 'p1', id, reward: { kind: 'weapon', weapon: 'nova', until: at(g) + 4000, charges: 6 }, points: 25, bonusPoints: 25, at: at(g) } as ServerMessage);
    await g.run(500);
    g.mark('nova');
    await g.fire();
    await g.run(700);
    await g.fire();
    await g.run(4000);
    g.conn.receive({ t: 'reward_end', playerId: 'p1', kind: 'weapon', reason: 'expired', at: at(g) } as ServerMessage);
    spawn();
    await turnToBonus();
    g.conn.receive({ t: 'bonus_claimed', playerId: 'p1', id, reward: { kind: 'shield', hp: 50, max: 50, until: at(g) + 5000 }, points: 25, bonusPoints: 50, at: at(g) } as ServerMessage);
    await g.run(300);
    g.conn.receive({ t: 'reward_end', playerId: 'p1', kind: 'shield', reason: 'depleted', at: at(g) } as ServerMessage);
    g.conn.receive({ t: 'bonus_claimed', playerId: 'p1', id: 99, reward: { kind: 'heal', amount: 40, health: 100 }, points: 25, bonusPoints: 75, at: at(g) } as ServerMessage);
    g.conn.receive({ t: 'bonus_claimed', playerId: 'p3', id: 1, reward: { kind: 'shield', hp: 50, max: 50, until: at(g) + 5000 }, points: 25, bonusPoints: 25, at: at(g) } as ServerMessage);
    spawn();
    await g.run(600);
    g.conn.receive({ t: 'bonus_end', id, reason: 'expired' } as ServerMessage);
    await g.run(500);
    spawn();
    await turnToBonus();
    for (let i = 0; i < 4; i++) {
      await g.fire();
      await g.run(800);
    }
    g.mark('claims without an answer');
    spawn();
    await g.run(8600);

    // Connection, movement of the others, rotate prompt, keyboard, menu, page hidden.
    g.sensor.state = 'active';
    g.conn.setStatus('reconnecting');
    await g.run(300);
    await g.fire();
    g.conn.setStatus('open');
    const batches = g.conn.sent.filter((m) => m.t === 'motion');
    expect(batches.length).toBeGreaterThan(10);
    const { t: _t, ...batch } = batches[batches.length - 1] as { t: string };
    g.conn.receive({ t: 'motions', from: [{ id: 'p2', ...batch }, { id: 'gone', ...batch }] } as unknown as ServerMessage);
    g.see(() => [person(0.5, OUTFIT.anna)]);
    await g.run(1500);
    g.key('keydown', 'Space');
    await g.run(100);
    g.orientation.blocked = true;
    for (const cb of g.orientation.cbs) cb(true);
    await g.run(200);
    g.key('keydown', 'KeyR');
    g.orientation.blocked = false;
    for (const code of ['KeyQ', 'KeyE', 'KeyX', 'KeyR']) {
      g.key('keydown', code);
      await g.run(100);
    }
    g.key('keydown', 'Escape');
    await g.run(100);
    await g.fire();
    expect(rec.menuItems.map((i) => i.id)).toContain('end');
    g.key('keydown', 'Escape');
    g.mark('before the page is hidden');
    g.key('keydown', 'Space');
    g.hide(true);
    shotBy(g, 'p2', 'p1', 20);
    await g.run(500);
    g.camera.active = false;
    g.hide(false);
    await g.run(1500);
    g.mark('back on the page');
    g.camera.active = false; // taken by another app
    await g.run(2500);
    vi.stubGlobal('innerWidth', 740);
    win.dispatchEvent(new Event('resize'));
    await g.run(100);

    // Out while a bonus weapon is held, seen only in the snapshot; the end; a new match.
    g.room({}, { p1: { special: { weapon: 'nova', until: at(g) + 9000, charges: 3 } } });
    await g.run(200);
    g.mark('bonus weapon from the snapshot');
    g.room({}, { p1: { alive: false, health: 0, special: null } });
    await g.run(200);
    g.room({}, { p1: { alive: true, health: 100 } });
    await g.run(200);
    g.room({ phase: 'ended', phaseEndsAt: null });
    await g.run(300);
    g.room({ phase: 'countdown', phaseEndsAt: at(g) + 1500, settings: settings({ place: 'private', bonuses: false }) });
    await g.run(1700);
    g.room({ phase: 'playing', phaseEndsAt: at(g) + 60_000 });
    await g.run(1500);
    g.mark('new match, private place');
    await g.fire();
    await g.run(100);

    const text = g.finish();
    for (const s of ['fx.confirmHit', 'fx.blocked', 'fx.shieldHit', 'fx.shieldTaken', 'fx.damageTaken', 'fx.death', 'fx.respawn', 'fx.remoteFire', 'fx.remoteImpact', 'fx.bonusClaimed', 'fx.reload', 'fx.switchWeapon', '"headshot"', '"kill"', '"bonus_fizzle"', '"shot_nova"', '"heal"', 'hud.addKill', '"t":"motion"', 'pipeline.setCrop']) {
      expect(text, s).toContain(s);
    }
    await expect(text).toMatchFileSnapshot('./recordings/public.txt');
  });

  it('leaves nothing of the match running when the camera fails to stop', async () => {
    const g = setup('online', testRoom({ settings: settings({ place: 'public', bonuses: true }) }));
    const before = g.conn.listeners;
    await g.start();
    await g.run(500);
    expect(g.conn.listeners).toBeGreaterThan(before);
    expect(win.live).toBeGreaterThan(0);
    g.camera.stop = () => {
      throw new Error('camera');
    };
    expect(() => g.game.unmount()).toThrow('camera');
    expect(g.conn.listeners).toBe(before);
    expect(win.live).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('teams in a private place, seen by the front camera', async () => {
    const room = testRoom({ settings: settings({ place: 'private', mode: 'teams', bonuses: false }), teamScores: [1, 2] });
    room.players = room.players.map((p, i) => ({ ...p, team: i === 1 ? 1 : 0 }));
    const g = setup('online', room);
    g.camera.facing = 'user';
    g.sensor.state = 'idle';
    g.see(() => [person(0.52, OUTFIT.anna), person(0.2, OUTFIT.bo), person(0.8, null)]);
    await g.start();
    await g.run(1500);
    await g.fire();
    expect(g.conn.sent.filter((m) => m.t === 'shot')).toMatchObject([{ hit: { targetId: 'p2' } }]);
    answer(g, 'p2', 'torso', 20);
    shotBy(g, 'p2', 'p3', 25);
    await g.run(400);
    g.mark('enemy');
    g.see(() => [person(0.2, OUTFIT.anna), person(0.5, OUTFIT.bo)]);
    await g.run(2500);
    await g.fire();
    g.mark('team mate');
    g.see(() => []);
    await g.run(1500);
    shotBy(g, 'p2', 'p3', 25);
    g.press('menu');
    rec.menuItems.find((i) => i.id === 'lefthand')?.onSelect();
    rec.menuItems.find((i) => i.id === 'skeleton')?.onSelect();
    await g.run(100);
    rec.menuItems.find((i) => i.id === 'leave')?.onSelect();
    await g.run(100);
    await expect(g.finish()).toMatchFileSnapshot('./recordings/teams.txt');
  });

  it('practice: drones and people with sensors, then without', async () => {
    win.__neontag = { practiceOptions: { seed: 4, bonus: { firstMs: 3000, intervalMs: 2500, lifetimeMs: 4000 } } };
    const p = setup('practice');
    p.see(() => [person(0.25, null), person(0.7, null)]);
    p.sensor.state = 'pending';
    await p.start();
    await p.run(300);
    p.sensor.state = 'active';
    await p.run(1000);
    p.mark('drones');
    for (let i = 0; i < 8; i++) {
      await p.fire();
      await p.run(320);
    }
    p.mark('shot at the first drone');
    await p.run(1500, () => (p.sensor.turn += 0.6));
    p.sensor.angle = 270;
    await p.run(600);
    p.sensor.angle = 90;
    await p.run(9500);
    p.mark('drones are lost');
    p.press('recenter');
    await p.run(400);
    p.press('scope');
    await p.fire(400);
    p.press('menu');
    expect(rec.menuItems.map((i) => i.id)).toContain('recenter');
    p.key('keydown', 'Escape');
    p.hide(true);
    await p.run(100);
    p.hide(false);
    p.see(() => [person(0.5, null)]);
    p.sensor.state = 'unavailable';
    await p.run(1200);
    await p.fire();
    p.see(() => []);
    await p.run(1500);
    for (let i = 0; i < 12; i++) {
      (win.__neontag?.centerBonus as () => boolean)();
      await p.run(350);
      await p.fire();
    }
    p.mark('without sensors');
    p.sensor.state = 'pending';
    p.sensor.needsGesture = true;
    await p.run(200);
    p.press('motion');
    p.sensor.state = 'denied';
    await p.run(5000);
    p.mark('sensors refused');
    p.press('exit');
    const text = p.finish();
    for (const s of ['"kill"', '"bonus_claim"', 'DRONE', 'DUMMY', 'motion.request']) expect(text, s).toContain(s);
    await expect(text).toMatchFileSnapshot('./recordings/practice.txt');
  });
});
