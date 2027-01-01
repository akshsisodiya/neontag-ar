import { type ReactElement } from 'react';
import { StyleSheet, type ViewStyle } from 'react-native';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
jest.mock('../modules/neontag-native/src', () => jest.requireActual('./helpers/nativeModules'));

import { HudStore, useHud } from '../src/app/hudStore';
import type { HudView } from '../src/logic';
import { edgePlaces, hudLayout, listCells, overlap, topPanels, type ControlId, type HudLayout, type Rect } from '../src/screens/match/layout';
import { ActionButtons, Banner, Clock, FireButton, Notices, Status, WeaponPanel } from '../src/screens/match/parts';
import { TouchPad } from '../src/screens/match/TouchPad';

const NONE = { top: 0, bottom: 0, left: 0, right: 0 };
const NOTCH = { top: 0, bottom: 21, left: 59, right: 59 };
const SCREENS = [
  [568, 320, NONE],
  [640, 360, NONE],
  [667, 375, NONE],
  [780, 360, { ...NONE, left: 32 }],
  [844, 390, NOTCH],
  [932, 430, NOTCH],
  [1180, 820, NONE],
] as const;

const rects = (l: HudLayout): Array<[string, Rect]> => [...Object.entries(l.controls), ['weapon', l.weapon], ['status', l.status], ['practice', l.practice], ['clock', l.clock], ['notices', l.notices], ['ping', l.ping], ['feed', l.feed], ['hint', l.hint]];
/** Texts without a touch of their own. */
const LOW: Record<string, number> = { clock: 32 };

const ONE_OF = [
  ['status', 'practice'],
  ['clock', 'practice'],
  ['exit', 'ping'],
  ['motion', 'hint'],
  ['motion', 'who'],
  ['motion', 'missed'],
];

describe.each(SCREENS)('HUD on %i x %i', (w, h, safe) => {
  it.each([false, true])('fits with left-handed %s: inside the safe area, nothing on something else, the middle free', (left) => {
    const all = rects(hudLayout(w, h, safe, left, true));
    for (const [name, r] of all) {
      expect({ name, ok: r.x >= safe.left && r.x + r.w <= w - safe.right && r.y >= safe.top && r.y + r.h <= h - safe.bottom }).toEqual({ name, ok: true });
      expect({ name, big: r.w > 40 && r.h >= (LOW[name] ?? 40) }).toEqual({ name, big: true });
      // The crosshair with its caption: 160 wide, from 40 above to 55 below the middle.
      const off = r.x >= w / 2 + 60 || r.x + r.w <= w / 2 - 60 || r.y >= h / 2 + 55 || r.y + r.h <= h / 2 - (name === 'hint' ? 34 : 40);
      expect({ name, off }).toEqual({ name, off: true });
    }
    for (const [i, [a, p]] of all.entries()) {
      for (const [b, q] of all.slice(i + 1)) {
        // Never shown together: practice has its own numbers and EXIT, where a match has health and the connection.
        if (ONE_OF.some((pair) => pair.includes(a) && pair.includes(b))) continue;
        const apart = p.x + p.w <= q.x || q.x + q.w <= p.x || p.y + p.h <= q.y || q.y + q.h <= p.y;
        expect({ a, b, apart }).toEqual({ a, b, apart: true });
      }
    }
  });
});

describe.each(SCREENS)('on %i x %i', (w, h, safe) => {
  it.each([false, true])('left-handed %s: WHO? is beside the crosshair; its list has room for everybody and leaves FIRE and the weapon free', (left) => {
    const l = hudLayout(w, h, safe, left, true);
    const { who } = l.controls;
    expect(Math.min(who.w, who.h)).toBeGreaterThanOrEqual(44);
    expect(who.y <= h / 2 && who.y + who.h >= h / 2).toBe(true);
    for (let players = 1; players <= 7; players++) {
      const cells = listCells(l, players);
      expect(cells).toHaveLength(players + 1);
      for (const [i, c] of cells.entries()) {
        expect({ players, i, big: c.h >= 44 && c.w >= 68 }).toEqual({ players, i, big: true });
        expect({ players, i, inside: c.x >= w / 2 + 44 && c.x + c.w <= w - safe.right && c.y >= 0 }).toEqual({ players, i, inside: true });
        for (const r of [l.controls.fire, l.controls.menu, l.controls.reload, l.controls.missed, l.weapon, l.status, ...cells.slice(i + 1)]) expect(overlap(c, r)).toBe(false);
      }
    }
  });

  it.each([false, true])('left-handed %s: FIRE, weapon and menu are kept from the back gesture, within what Android allows', (left) => {
    const l = hudLayout(w, h, safe, left);
    const places = edgePlaces(l, w);
    const at = [0, 4, 8].map((i) => ({ x: places[i], y: places[i + 1], w: places[i + 2], h: places[i + 3] }));
    for (const [i, r] of [l.controls.fire, l.weapon, l.controls.menu].entries()) {
      const p = at[i];
      expect([p.x <= r.x, p.y <= r.y, p.x + p.w >= r.x + r.w, p.y + p.h >= r.y + r.h]).toEqual([true, true, true, true]);
      expect(p.x === 0 || p.x + p.w === w).toBe(true);
    }
    for (const side of [at.filter((p) => p.x === 0), at.filter((p) => p.x > 0)]) expect(side.reduce((sum, p) => sum + p.h, 0)).toBeLessThanOrEqual(200);
  });
});

it('tells the drawing about everything at the top', () => {
  const l = hudLayout(844, 390, NONE, false);
  const covers = (rects: Rect[], r: Rect): boolean => rects.some((p) => p.x <= r.x && p.y <= r.y && p.x + p.w >= r.x + r.w && p.y + p.h >= r.y + r.h);
  const practice = topPanels(l, false, false, false, false);
  for (const r of [l.practice, l.controls.exit, l.controls.menu]) expect(covers(practice, r)).toBe(true);
  const match = topPanels(l, true, true, true, true);
  for (const r of [l.status, l.ping, l.controls.menu]) expect(covers(match, r)).toBe(true);
  // Clock, teams and "RECONNECTING…" hang below each other.
  expect(match.slice(2).map((r) => r.y - l.clock.y)).toEqual([0, 38, 72]);
});

describe('TouchPad', () => {
  const layout = hudLayout(844, 390, NONE, false);
  let log: string[];
  let pad: TouchPad;
  let shown: boolean;
  let lit: string | null;
  const finger = (identifier: number, id: ControlId | null): { identifier: number; pageX: number; pageY: number } => {
    const r = id ? layout.controls[id] : { x: 420, y: 190, w: 2, h: 2 };
    return { identifier, pageX: r.x + r.w / 2, pageY: r.y + r.h / 2 };
  };
  const event = (changed: object[], all: object[]): never => ({ nativeEvent: { changedTouches: changed, touches: all } }) as never;
  beforeEach(() => {
    log = [];
    shown = true;
    lit = null;
    pad = new TouchPad({ fire: (d) => log.push(d ? 'down' : 'up'), press: (id) => log.push(id), light: (id) => (lit = id), shown: () => shown });
    pad.layout = layout;
  });

  it('two fingers on FIRE are one press, over when both are gone', () => {
    const [a, b] = [finger(1, 'fire'), finger(2, 'fire')];
    pad.start(event([a], [a]));
    pad.start(event([b], [a, b]));
    pad.end(event([a], [b]));
    expect(log).toEqual(['down']);
    pad.end(event([b], []));
    expect(log).toEqual(['down', 'up']);
  });

  it('a finger with the number of one whose end was lost is a new press', () => {
    pad.start(event([finger(0, 'who')], [finger(0, 'who')]));
    pad.start(event([finger(0, 'fire')], [finger(0, 'fire')]));
    expect(log).toEqual(['who', 'down']);
    pad.start(event([finger(0, 'fire')], [finger(0, 'fire')]));
    expect(log).toEqual(['who', 'down', 'up', 'down']);
    pad.end(event([finger(0, 'fire')], []));
    expect(log).toEqual(['who', 'down', 'up', 'down', 'up']);
  });

  it('FIRE goes on when the finger slides off, and starts only on the button', () => {
    pad.start(event([finger(1, null)], [finger(1, null)]));
    expect(log).toEqual([]);
    pad.start(event([finger(2, 'fire')], [finger(1, null), finger(2, 'fire')]));
    pad.end(event([finger(2, null)], [finger(1, null)]));
    expect(log).toEqual(['down', 'up']);
  });

  it('says which button is touched, until the finger is gone', () => {
    pad.start(event([finger(1, 'fire')], [finger(1, 'fire')]));
    expect(lit).toBeNull();
    pad.start(event([finger(2, 'reload')], [finger(1, 'fire'), finger(2, 'reload')]));
    expect(lit).toBe('reload');
    pad.end(event([finger(1, 'fire')], [finger(2, 'reload')]));
    expect(lit).toBe('reload');
    pad.end(event([finger(2, 'reload')], []));
    expect(lit).toBeNull();
    pad.start(event([finger(3, 'scope')], [finger(3, 'scope')]));
    pad.release();
    expect(lit).toBeNull();
  });

  it('an open list takes the finger before the buttons below it', () => {
    const cell = { ...layout.controls.scope, x: layout.controls.scope.x - 20 };
    pad = new TouchPad({ fire: () => undefined, press: (id) => log.push(id), light: () => undefined, shown: () => true, list: () => [['pick:bo', cell]] });
    pad.layout = layout;
    pad.start(event([finger(1, 'scope')], [finger(1, 'scope')]));
    pad.start(event([finger(2, 'reload')], [finger(1, 'scope'), finger(2, 'reload')]));
    expect(log).toEqual(['pick:bo', 'reload']);
  });

  it('a lost finger does not hold FIRE for ever', () => {
    pad.start(event([finger(1, 'fire')], [finger(1, 'fire')]));
    pad.start(event([finger(2, 'reload')], [finger(2, 'reload')]));
    expect(log).toEqual(['down', 'up', 'reload']);
  });

  it('after a release the finger counts again only when it comes anew; hidden buttons do not react', () => {
    const a = finger(1, 'fire');
    pad.start(event([a], [a]));
    pad.release();
    pad.end(event([a], []));
    expect(log).toEqual(['down', 'up']);
    shown = false;
    pad.start(event([finger(3, 'motion')], [finger(3, 'motion')]));
    expect(log).toEqual(['down', 'up']);
  });
});

// What the online match will need too.
const view = (part: Partial<HudView> = {}): HudView => ({
  health: 100,
  maxHealth: 100,
  alive: true,
  protectedMs: 0,
  weapon: 'blaster',
  ammo: 12,
  magazine: 12,
  reload: null,
  nextWeapon: 'rifle',
  zoom: 1,
  scopeZoom: 1.5,
  kills: 2,
  deaths: 1,
  timerMs: 95_000,
  teamScores: null,
  myTeam: null,
  pingMs: 40,
  connectionLost: false,
  practice: null,
  fireState: 'ready',
  ...part,
});

describe('HUD parts of a match', () => {
  let tree: ReactTestRenderer;
  const R: Rect = { x: 0, y: 0, w: 100, h: 100 };
  const actions = { fire: jest.fn(), press: jest.fn() };
  const show = (el: ReactElement): void => {
    act(() => {
      tree = renderer.create(el);
    });
  };
  const update = (hud: HudStore, v: HudView): void => {
    act(() => {
      hud.update(v);
      hud.flush();
    });
  };
  const host = (id: string) => tree.root.findAll((n) => typeof n.type === 'string' && n.props?.testID === id)[0];
  const words = (): string => JSON.stringify(tree.toJSON());
  afterEach(() => act(() => tree.unmount()));

  it('shows health, score, protection, time and teams', () => {
    const hud = new HudStore();
    show(
      <>
        <Status hud={hud} rect={R} practice={R} />
        <Clock hud={hud} rect={R} />
      </>,
    );
    update(hud, view({ health: 34.6, teamScores: [3, 5], protectedMs: 1500 }));
    expect(host('hud-vitals').props.accessibilityLabel).toBe('Health 35 of 100, 2 tags, tagged 1 times');
    expect(StyleSheet.flatten(host('hud-health').props.style)).toMatchObject({ width: '35%' });
    for (const text of ['1:35', 'SHIELD 1.5s', '"RED"', '"3"', '"5"', '"BLUE"']) expect(words()).toContain(text);
  });

  it('shows ammunition, reload and a bonus weapon', () => {
    const hud = new HudStore();
    show(<WeaponPanel hud={hud} rect={R} />);
    const fill = (): unknown => StyleSheet.flatten(host('hud-ammo').props.style).width;
    /** Lit cells of the magazine; ten is the most. */
    const lit = (): number => {
      const widths = host('hud-ammo').findAll((n) => typeof n.type === 'string').map((n) => (StyleSheet.flatten(n.props.style as ViewStyle) as ViewStyle | undefined)?.width);
      return widths.filter((v) => typeof v === 'string').reduce((sum, v) => sum + parseFloat(String(v)), 0) / 100;
    };
    update(hud, view({ ammo: 6 }));
    expect([host('hud-ammo').children.length, lit()]).toEqual([10, 5]);
    update(hud, view({ ammo: 0, reload: { id: 1, durationMs: 1000, elapsedMs: 260 } }));
    expect(lit()).toBe(2.5);
    expect(host('hud-weapon').props.accessibilityLabel).toMatch(/0 of 12 rounds, reloading$/);
    update(hud, view({ weapon: 'nova', ammo: 2, magazine: 3, special: { weapon: 'nova', msLeft: 5000, totalMs: 20_000, charges: 2, maxCharges: 3, selected: true } }));
    expect(fill()).toBe('25%');
  });

  it('switches the buttons off while the player is out, and still shoots while a name is unsure', () => {
    const hud = new HudStore();
    show(
      <>
        <FireButton hud={hud} rect={R} actions={actions} />
        <ActionButtons hud={hud} scope={R} reload={R} change={R} actions={actions} />
      </>,
    );
    update(hud, view({ fireState: 'dead' }));
    for (const id of ['hud-fire', 'hud-reload', 'hud-scope', 'hud-switch']) expect(host(id).props.accessibilityState.disabled).toBe(true);
    (host('hud-fire').props.onAccessibilityTap as () => void)();
    expect(actions.fire).not.toHaveBeenCalled();
    update(hud, view({ who: { kind: 'who', name: 'Anna', choices: null } }));
    expect(words()).toContain('"FIRE"');
    expect(host('hud-fire').props.accessibilityLabel).toBe('Fire');
  });

  it('shows hits, rewards, the countdown and who got the player', () => {
    const hud = new HudStore();
    show(
      <>
        <Notices hud={hud} rect={R} end={false} />
        <Banner hud={hud} w={844} h={390} />
      </>,
    );
    act(() => {
      hud.addHitNotice('Bob', '#fff', 20, 0);
      hud.addHitNotice('Bob', '#fff', 20, 100);
      hud.addRewardNotice('◆ +25', 'reward', 100);
      hud.setCountdown('3');
      hud.flush();
    });
    for (const text of ['"HIT BY "', '"BOB"', '−40', '◆ +25', '"3"', 'GET READY']) expect(words()).toContain(text);
    act(() => {
      hud.tick(5000);
      hud.setCountdown(null);
      hud.setDeath({ killerName: 'Bob', killerColor: '#fff', respawnInMs: 2100, respawnTotalMs: 5000 });
      hud.flush();
    });
    expect(words()).not.toContain('HIT BY');
    for (const text of ['"BY "', '"BOB"', 'RESPAWN IN 3']) expect(words()).toContain(text);
  });

  it('tells React once per frame, and a part only when its own text changed', () => {
    const hud = new HudStore();
    const heard = jest.fn();
    hud.subscribe(heard);
    let renders = 0;
    const Ammo = () => {
      renders++;
      return <>{useHud(hud, (s) => s.view?.ammo ?? 0)}</>;
    };
    show(<Ammo />);
    for (let i = 0; i < 10; i++) {
      act(() => {
        hud.update(view({ timerMs: 1000 * i }));
        hud.set('zoom', 1);
        hud.tick(i);
        hud.flush();
        hud.flush();
      });
    }
    expect(heard).toHaveBeenCalledTimes(10);
    expect(renders).toBe(2);
  });
});
