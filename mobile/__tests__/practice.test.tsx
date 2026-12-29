// Practice on the phone from Home to the way back, with a fake camera and a fake drawing library. The engine is the real one.

import { AccessibilityInfo, AppState, BackHandler, Linking, Platform, StyleSheet, type ViewStyle } from 'react-native';
import renderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
jest.mock('../modules/neontag-native/src', () => jest.requireActual('./helpers/nativeModules'));
jest.mock('../src/draw/skiaPackage', () => jest.requireActual('./helpers/fakeSkia'));

import App from '../App';
import { FakeSocket } from './helpers/fakeServer';
import { fake as drawing } from './helpers/fakeSkia';
import { NeonTagStorage, NeonTagVision as vision, buzzes } from './helpers/nativeModules';

const W = 667;
const H = 375;
let tree: ReactTestRenderer;
let hardwareBack: () => boolean | null | undefined;
let appState: Array<(s: string) => void>;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const run = async (fn: () => void): Promise<void> => {
  await act(async () => {
    fn();
    await flush();
  });
};
const find = (id: string): ReactTestInstance[] => tree.root.findAll((n) => n.props.testID === id && typeof n.type !== 'string');
const has = (id: string): boolean => find(id).length > 0;
const get = (id: string): ReactTestInstance => {
  const all = find(id);
  if (all.length === 0) throw new Error(`nothing with testID ${id} on screen: ${words()}`);
  return all[0];
};
/** The native view of a HUD part. */
const part = (id: string): ReactTestInstance => {
  const all = tree.root.findAll((n) => n.props.testID === id && typeof n.type === 'string');
  if (all.length !== 1) throw new Error(`${all.length} views with testID ${id}`);
  return all[0];
};
function words(node: unknown = tree.toJSON()): string {
  if (typeof node === 'string') return `${node} `;
  if (Array.isArray(node)) return node.map(words).join('');
  if (typeof node === 'object' && node !== null) return words((node as { children?: unknown }).children);
  return '';
}
const press = (id: string): Promise<void> => run(() => (get(id).props.onPress as () => void)());
const wait = (ms: number): Promise<void> => run(() => jest.advanceTimersByTime(ms));

/** The middle of a HUD part. */
const middle = (id: string): { pageX: number; pageY: number } => {
  const s = StyleSheet.flatten<ViewStyle>(part(id).props.style as ViewStyle) as unknown as { left: number; top: number; width: number; height: number };
  return { pageX: s.left + s.width / 2, pageY: s.top + s.height / 2 };
};
/** Fingers on the glass. As on Android, the events of every finger arrive at one view. */
let down: Map<number, { identifier: number; pageX: number; pageY: number }>;
const touch = (finger: number, id: string): Promise<void> => {
  const t = { identifier: finger, ...middle(id) };
  down.set(finger, t);
  return run(() => (get('hud').props.onTouchStart as (e: unknown) => void)({ nativeEvent: { changedTouches: [t], touches: [...down.values()] } }));
};
const lift = (finger: number, how: 'onTouchEnd' | 'onTouchCancel' = 'onTouchEnd'): Promise<void> => {
  const t = down.get(finger);
  down.delete(finger);
  return run(() => (get('hud').props[how] as (e: unknown) => void)({ nativeEvent: { changedTouches: [t], touches: [...down.values()] } }));
};

const ammo = (): number => Number(/(\d+) of/.exec(String(part('hud-weapon').props.accessibilityLabel))?.[1]);
const held = (): boolean => String((StyleSheet.flatten(part('hud-fire').props.style as ViewStyle) as ViewStyle).backgroundColor).includes('0.32');
const lastPicture = (): readonly string[] => drawing.shown[drawing.shown.length - 1].commands;

const openPractice = async (): Promise<void> => {
  await act(async () => {
    tree = renderer.create(<App />);
    await flush();
  });
  await press('home-practice');
  const layout = { nativeEvent: { layout: { x: 0, y: 0, width: W, height: H } } };
  await run(() => (get('screen-practice').props.onLayout as (e: unknown) => void)(layout));
  if (!has('match-drawing')) return;
  const canvas = tree.root.findAll((n) => n.props.testID === 'match-drawing' && n.props.onLayout)[0];
  await run(() => (canvas.props.onLayout as (e: unknown) => void)(layout));
  await wait(200);
};

const realSocket = globalThis.WebSocket;
beforeEach(() => {
  jest.useFakeTimers();
  NeonTagStorage.clear();
  drawing.reset();
  buzzes.length = 0;
  down = new Map();
  FakeSocket.all = [];
  Object.assign(globalThis, { WebSocket: FakeSocket });
  vision.permission = 'granted';
  vision.answer = 'granted';
  vision.calls.length = 0;
  appState = [];
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, cb) => {
    hardwareBack = () => cb({ timeStamp: 0 } as never);
    return { remove: () => undefined };
  });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, cb) => {
    const listener = cb as (s: string) => void;
    appState.push(listener);
    return { remove: () => void (appState = appState.filter((l) => l !== listener)) } as never;
  });
});
afterEach(async () => {
  await act(async () => tree.unmount());
  jest.restoreAllMocks();
  jest.useRealTimers();
  Object.assign(globalThis, { WebSocket: realSocket });
});

it('works without a connection, shows drones and never looks for people', async () => {
  await openPractice();
  expect(FakeSocket.last.readyState).toBe(0);
  expect(has('hud')).toBe(true);
  expect(words()).toContain('HITS 0   KILLS 0   ACC 0%');
  await wait(3000);
  expect(drawing.shown.length).toBeGreaterThan(100);
  expect(drawing.shown.some((s) => s.commands.some((c) => /^text (LOCKED · )?[A-Z]/.test(c)))).toBe(true);
  expect(vision.calls).toEqual(['startCamera environment']);
});

it('FIRE shoots while it is held and stops when it is let go', async () => {
  await openPractice();
  const full = ammo();
  await touch(1, 'hud-switch');
  await lift(1);
  await wait(1500);
  const rifle = ammo();
  expect(rifle).not.toBe(full);
  await touch(1, 'hud-fire');
  expect(held()).toBe(true);
  await wait(1000);
  const after = ammo();
  expect(after).toBeLessThan(rifle - 3);
  expect(buzzes).toContainEqual([12]);
  await lift(1);
  expect(held()).toBe(false);
  const rest = ammo();
  await wait(1000);
  expect(ammo()).toBe(rest);
});

it('hits a drone that is under the crosshair, and counts it', async () => {
  await openPractice();
  for (let i = 0; i < 6000 && !lastPicture().some((c) => c.startsWith('text LOCKED')); i++) await wait(16);
  expect(lastPicture().some((c) => c.startsWith('text LOCKED'))).toBe(true);
  await touch(1, 'hud-fire');
  await lift(1);
  await wait(200);
  expect(words()).toContain('HITS 1 ');
});

it('RELOAD works with another finger while FIRE is held', async () => {
  await openPractice();
  await touch(1, 'hud-fire');
  await wait(100);
  const full = ammo();
  await touch(2, 'hud-reload');
  await wait(200);
  expect(part('hud-reload').props.accessibilityState).toEqual({ disabled: false, selected: true });
  expect(words()).toContain('RELOAD');
  expect(held()).toBe(true);
  await lift(2);
  expect(held()).toBe(true);
  await lift(1, 'onTouchCancel');
  expect(held()).toBe(false);
  await wait(4000);
  expect(ammo()).toBeGreaterThan(full);
});

it('switches the weapon and looks through the scope', async () => {
  await openPractice();
  const before = String(part('hud-weapon').props.accessibilityLabel);
  await touch(1, 'hud-switch');
  await lift(1);
  await wait(200);
  expect(String(part('hud-weapon').props.accessibilityLabel)).not.toBe(before);
  const zoom = (): number => tree.root.findAll((n) => (n.type as unknown) === 'NeonTagCameraPreview')[0].props.zoom as number;
  expect(zoom()).toBe(1);
  await touch(1, 'hud-scope');
  await lift(1);
  await wait(200);
  expect(zoom()).toBeGreaterThan(1);
  expect(part('hud-scope').props.accessibilityState).toEqual({ disabled: false, selected: true });
  await touch(1, 'hud-scope');
  await lift(1);
  await wait(200);
  expect(zoom()).toBe(1);
});

it('the menu pauses, back closes and opens it, and leaving frees everything', async () => {
  await openPractice();
  await touch(1, 'hud-fire');
  await wait(200);
  await touch(2, 'hud-menu');
  expect(has('match-menu')).toBe(true);
  expect(words()).toContain('Practice paused');
  expect(held()).toBe(false);
  const rest = ammo();
  await wait(1000);
  expect(ammo()).toBe(rest);
  await run(() => void hardwareBack());
  expect(has('match-menu')).toBe(false);
  // The finger that was on FIRE all the time does not shoot again by itself.
  await wait(500);
  expect(ammo()).toBe(rest);
  let stays: boolean | null | undefined;
  await run(() => void (stays = hardwareBack()));
  expect([stays, has('match-menu')]).toEqual([true, true]);
  await press('menu-leave');
  expect(has('screen-home')).toBe(true);
  expect(vision.calls).toContain('stopCamera');
  expect(drawing.alive.size).toBe(0);
  const pictures = drawing.shown.length;
  await wait(1000);
  expect(drawing.shown).toHaveLength(pictures);
  // Back on Home belongs to the system again.
  await run(() => void (stays = hardwareBack()));
  expect(stays).toBe(false);
});

it('left-handed: FIRE changes the side, and the choice is kept', async () => {
  await openPractice();
  expect(middle('hud-fire').pageX).toBeGreaterThan(W / 2);
  await touch(1, 'hud-menu');
  await lift(1);
  await press('menu-hand-left');
  await press('menu-resume');
  expect(middle('hud-fire').pageX).toBeLessThan(W / 2);
  expect(middle('hud-weapon').pageX).toBeGreaterThan(W / 2);
  const full = ammo();
  await touch(1, 'hud-fire');
  await lift(1);
  await wait(200);
  expect(ammo()).toBe(full - 1);
  expect(JSON.parse(NeonTagStorage.getItem('neontag.settings') ?? '{}')).toMatchObject({ leftHanded: true });
});

it('vibration can be switched off', async () => {
  await openPractice();
  await touch(1, 'hud-menu');
  await lift(1);
  await press('menu-haptics-off');
  await press('menu-resume');
  buzzes.length = 0;
  await touch(1, 'hud-fire');
  await lift(1);
  await wait(300);
  expect(buzzes).toEqual([]);
});

it('going to the background lets FIRE go and stands still', async () => {
  await openPractice();
  await touch(1, 'hud-switch');
  await lift(1);
  await wait(1500);
  await touch(1, 'hud-fire');
  await wait(300);
  await run(() => [...appState].forEach((cb) => cb('background')));
  expect(held()).toBe(false);
  const rest = ammo();
  await wait(1000);
  await run(() => [...appState].forEach((cb) => cb('active')));
  await wait(500);
  expect(ammo()).toBe(rest);
  await lift(1);
  await touch(1, 'hud-fire');
  await wait(300);
  expect(ammo()).toBeLessThan(rest);
});

it('a screen reader can fire, reload and open the menu without a touch', async () => {
  await openPractice();
  for (const id of ['hud-fire', 'hud-reload', 'hud-scope', 'hud-switch', 'hud-menu']) {
    expect(part(id).props).toMatchObject({ accessible: true, accessibilityRole: 'button', accessibilityLabel: expect.stringMatching(/\w/) });
  }
  const full = ammo();
  const activate = (id: string): Promise<void> => run(() => (part(id).props.onAccessibilityTap as () => void)());
  await activate('hud-fire');
  await wait(200);
  expect(ammo()).toBe(full - 1);
  await activate('hud-reload');
  await wait(4000);
  expect(ammo()).toBe(full);
  await activate('hud-menu');
  expect(has('match-menu')).toBe(true);
});

it('Android screen readers use the action "activate"', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  await openPractice();
  const full = ammo();
  const { accessibilityActions, onAccessibilityAction, onAccessibilityTap } = part('hud-fire').props;
  expect([accessibilityActions, onAccessibilityTap]).toEqual([[{ name: 'activate' }], undefined]);
  await run(() => (onAccessibilityAction as () => void)());
  await wait(200);
  expect(ammo()).toBe(full - 1);
});

it('without the camera: says so, offers the settings, and back leads Home', async () => {
  vision.permission = 'denied';
  vision.answer = 'blocked';
  const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  await openPractice();
  expect(has('hud')).toBe(false);
  await press('open-settings');
  expect(settings).toHaveBeenCalled();
  await run(() => void hardwareBack());
  expect(has('screen-home')).toBe(true);
});

it('asks the system for less motion', async () => {
  const asked = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockRejectedValue(new Error('no'));
  await openPractice();
  expect(asked).toHaveBeenCalled();
  expect(has('hud')).toBe(true);
});

it('a drawing library that does not work gives a message instead of a dead screen', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const skia = jest.requireActual<{ Skia: { PictureRecorder: unknown } }>('./helpers/fakeSkia').Skia;
  const real = skia.PictureRecorder;
  skia.PictureRecorder = () => {
    throw new Error('no native part');
  };
  await openPractice();
  expect(words()).toContain('The targets cannot be drawn');
  expect(warn).toHaveBeenCalledWith('Practice drawing failed', expect.any(Error));
  skia.PictureRecorder = real;
  await press('retry');
  expect(has('hud')).toBe(true);
});
