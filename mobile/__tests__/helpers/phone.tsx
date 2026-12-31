// The whole app on a pretended phone: fake camera, drawing library and server; screens are used through what they show. The test file
// itself has to mock react-native-safe-area-context, modules/neontag-native/src and src/draw/skiaPackage.

import { AppState, BackHandler, StyleSheet, type ViewStyle } from 'react-native';
import renderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import App from '../../App';
import { closeLobbyPictures } from '../../src/draw/lobbyPictures';
import { firstPicturesReady, preloadMatchGraphics, resetMatchGraphics } from '../../src/draw/matchGraphics';
import { FakeSocket } from './fakeServer';
import { fake as drawing } from './fakeSkia';
import { NeonTagStorage, NeonTagVision as vision, buzzes, sounds } from './nativeModules';

export const W = 667;
export const H = 375;
export let tree: ReactTestRenderer;
/** The system's back button. */
export let hardwareBack: () => boolean | null | undefined;
/** Who listens to the app going to the background and back. */
export let appState: Array<(s: string) => void>;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
export const run = async (fn: () => void): Promise<void> => {
  await act(async () => {
    fn();
    await flush();
  });
};
const find = (id: string): ReactTestInstance[] => tree.root.findAll((n) => n.props.testID === id && typeof n.type !== 'string');
export const has = (id: string): boolean => find(id).length > 0;
export const get = (id: string): ReactTestInstance => {
  const all = find(id);
  if (all.length === 0) throw new Error(`nothing with testID ${id} on screen: ${words()}`);
  return all[0];
};
/** Of a switch, as a screen reader hears it. */
export const checked = (id: string): boolean => part(id).props.accessibilityState.checked;
/** The native view of a HUD part. */
export const part = (id: string): ReactTestInstance => {
  const all = tree.root.findAll((n) => n.props.testID === id && typeof n.type === 'string');
  if (all.length !== 1) throw new Error(`${all.length} views with testID ${id}`);
  return all[0];
};
export function words(node: unknown = tree.toJSON()): string {
  if (typeof node === 'string') return `${node} `;
  if (Array.isArray(node)) return node.map(words).join('');
  if (typeof node === 'object' && node !== null) return words((node as { children?: unknown }).children);
  return '';
}
export const press = (id: string): Promise<void> => run(() => ((find(id).find((n) => n.props.onPress) ?? get(id)).props.onPress as () => void)());
export const wait = (ms: number): Promise<void> => run(() => jest.advanceTimersByTime(ms));

/** The middle of a HUD part. */
export const middle = (id: string): { pageX: number; pageY: number } => {
  const s = StyleSheet.flatten<ViewStyle>(part(id).props.style as ViewStyle) as unknown as { left: number; top: number; width: number; height: number };
  return { pageX: s.left + s.width / 2, pageY: s.top + s.height / 2 };
};
/** Fingers on the glass. The events of every finger arrive at one view, because no touch can go to a view inside it. */
let down: Map<number, { identifier: number; pageX: number; pageY: number }>;
export const touch = (finger: number, id: string): Promise<void> => {
  // Otherwise a finger on a button that goes away would never be reported as lifted.
  expect(part('hud').props.pointerEvents).toBe('box-only');
  const t = { identifier: finger, ...middle(id) };
  down.set(finger, t);
  return run(() => (get('hud').props.onTouchStart as (e: unknown) => void)({ nativeEvent: { changedTouches: [t], touches: [...down.values()] } }));
};
export const lift = (finger: number, how: 'onTouchEnd' | 'onTouchCancel' = 'onTouchEnd'): Promise<void> => {
  const t = down.get(finger);
  down.delete(finger);
  return run(() => (get('hud').props[how] as (e: unknown) => void)({ nativeEvent: { changedTouches: [t], touches: [...down.values()] } }));
};


export const held = (): boolean => String((StyleSheet.flatten(part('hud-fire').props.style as ViewStyle) as ViewStyle).backgroundColor).includes('54, 77, 76');
export const startApp = async (): Promise<void> => {
  // As on a phone where the player looks at Home for a moment.
  preloadMatchGraphics();
  for (let i = 0; i < 100 && !firstPicturesReady(); i++) await wait(10);
  await act(async () => {
    tree = renderer.create(<App />);
    await flush();
  });
};
/** Tells the screen and the canvas their size, as the first layout does. */
export const layOut = async (screen: string): Promise<void> => {
  const layout = { nativeEvent: { layout: { x: 0, y: 0, width: W, height: H } } };
  await run(() => (get(screen).props.onLayout as (e: unknown) => void)(layout));
  if (!has('match-drawing')) return;
  const canvas = tree.root.findAll((n) => n.props.testID === 'match-drawing' && n.props.onLayout)[0];
  await run(() => (canvas.props.onLayout as (e: unknown) => void)(layout));
  await wait(200);
};
const realSocket = globalThis.WebSocket;
/** Before each test. */
export function setUp(): void {
  jest.useFakeTimers();
  NeonTagStorage.clear();
  drawing.reset();
  buzzes.length = 0;
  sounds.length = 0;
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
}

/** After each test. */
export async function tearDown(): Promise<void> {
  await act(async () => tree.unmount());
  // They live as long as the app.
  resetMatchGraphics();
  closeLobbyPictures();
  jest.restoreAllMocks();
  jest.useRealTimers();
  Object.assign(globalThis, { WebSocket: realSocket });
}
