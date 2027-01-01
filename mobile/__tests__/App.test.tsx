import type { ReactElement } from 'react';
import { AccessibilityInfo, AppState, BackHandler, Linking, Platform, Share, StyleSheet } from 'react-native';
import renderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
jest.mock('../modules/neontag-native/src', () => jest.requireActual('./helpers/nativeModules'));
jest.mock('../src/draw/skiaPackage', () => jest.requireActual('./helpers/fakeSkia'));

import { uprightPose, wear } from '../../client/src/ar/test-helpers';
import { closeLobbyPictures } from '../src/draw/lobbyPictures';
import { resetMatchGraphics } from '../src/draw/matchGraphics';
import App from '../App';
import { CLOSE_SERVER_RESTART, DESCRIPTOR_LENGTH, LM, RELAUNCH_STAMP_MS, loadSavedSignature, saveSignature, type RoomSnapshot } from '../src/logic';
import type { FakePose } from './helpers/fakeVision';
import { Skeleton } from '../src/ui/Skeleton';
import type { Bone } from '../src/ui/poseOverlay';
import { FakeSocket, player, room } from './helpers/fakeServer';
import { Skia, fake as drawing } from './helpers/fakeSkia';
import { NeonTagMotion, NeonTagSound, NeonTagStorage, NeonTagVision } from './helpers/nativeModules';

const vision = NeonTagVision;
const motion = NeonTagMotion;
let tree: ReactTestRenderer;
let hardwareBack: () => boolean | null | undefined;
let appState: Array<(s: string) => void>;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const find = (id: string): ReactTestInstance[] => tree.root.findAll((n) => n.props.testID === id && typeof n.type !== 'string');
const has = (id: string): boolean => find(id).length > 0;
const get = (id: string): ReactTestInstance => {
  const all = find(id);
  if (all.length === 0) throw new Error(`nothing with testID ${id} on screen: ${words()}`);
  return all[0];
};
/** Everything readable on screen. */
function words(node: unknown = tree.toJSON()): string {
  if (typeof node === 'string') return `${node} `;
  if (Array.isArray(node)) return node.map(words).join('');
  if (typeof node === 'object' && node !== null) return words((node as { children?: unknown }).children);
  return '';
}
const press = async (id: string): Promise<void> => {
  const target = find(id).find((n) => n.props.onPress) ?? get(id);
  if (target.props.disabled) throw new Error(`${id} is disabled`);
  await act(async () => {
    (target.props.onPress as () => void)();
    await flush();
  });
};
/** Of a switch, as a screen reader hears it. */
const checked = (id: string): boolean => tree.root.findAll((n) => n.props.testID === id && n.props.accessibilityRole === 'switch')[0].props.accessibilityState.checked;
/** Settings → Advanced → AR check. */
const openArCheck = async (): Promise<void> => {
  await press('home-settings');
  await press('settings-advanced');
  await press('settings-archeck');
};
const type = async (id: string, value: string): Promise<void> => {
  await act(async () => (get(id).props.onChangeText as (v: string) => void)(value));
};
const run = async (fn: () => void): Promise<void> => {
  await act(async () => {
    fn();
    await flush();
  });
};
const start = async (): Promise<void> => {
  await act(async () => {
    tree = renderer.create(<App />);
    await flush();
  });
};
/** The app is closed and started again. */
const relaunch = async (): Promise<void> => {
  await act(async () => tree.unmount());
  await start();
};
const online = async (): Promise<void> => {
  // Between two attempts there is no socket to open.
  while (FakeSocket.last.readyState !== 0) await run(() => jest.advanceTimersByTime(500));
  await run(() => FakeSocket.last.open());
};
/** Nothing is painted here, because no canvas gets a size: after a while the lobby shows the names all the same. */
const names = (): Promise<void> => run(() => jest.advanceTimersByTime(2600));
const enter = async (r: RoomSnapshot, id = 'me'): Promise<void> =>
  run(() => FakeSocket.last.deliver({ t: 'welcome', playerId: id, token: 'tok', room: r }));
const update = async (r: RoomSnapshot): Promise<void> => run(() => FakeSocket.last.deliver({ t: 'room', room: r }));

const landmarks = uprightPose({ cx: 0.5, shoulderY: 0.35, shoulderW: 0.12, torsoH: 0.25, thighH: 0.2 });
const descriptor = Array.from({ length: DESCRIPTOR_LENGTH }, (_, i) => (i === 3 || i === 30 ? 1 : 0));
const person: FakePose = { landmarks, kind: 1, descriptor };

const clothes = wear({ top: [190, 30, 40], middle: [230, 230, 225], legs: [70, 90, 130] });
type Side = 'front' | 'left' | 'back' | 'right';
/** The same person, turned on the spot. */
const turned = (side: Side): FakePose => {
  const across = { front: 1, left: 0.1, back: -1, right: 0.1 }[side];
  const ahead = { front: 0, left: -0.02, back: 0, right: 0.02 }[side];
  return { ...person, outfit: clothes.outfit, light: 0.5, landmarks: landmarks.map((l, i) => ({ ...l, x: 0.5 + (l.x - 0.5) * across + (i === LM.NOSE ? ahead : 0) })) };
};
const look = async (poses: FakePose[], ms: number): Promise<void> => {
  for (let t = 0; t < ms; t += 50) {
    await run(() => {
      jest.advanceTimersByTime(50);
      vision.clock += 50;
      vision.publish({ poses });
    });
  }
};

const realSocket = globalThis.WebSocket;
beforeEach(() => {
  jest.useFakeTimers();
  NeonTagStorage.clear();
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
  resetMatchGraphics();
  closeLobbyPictures();
  jest.restoreAllMocks();
  jest.useRealTimers();
  Object.assign(globalThis, { WebSocket: realSocket });
});

it('connects to the public server, shows the connection and cleans up', async () => {
  await start();
  expect(FakeSocket.all.map((s) => s.url)).toEqual(['wss://neontag-ar.onrender.com/ws']);
  expect(words()).toContain('Connecting…');
  await online();
  expect(words()).toContain('Online');
  await run(() => FakeSocket.last.drop());
  expect(words()).toContain('Reconnecting…');
});

it('says that the server is updating, goes Home when the room is gone, and offers no way back into it', async () => {
  await start();
  await press('home-create');
  await online();
  await enter(room());
  await run(() => FakeSocket.last.drop(CLOSE_SERVER_RESTART));
  expect(words()).toContain('The server is updating');
  expect(has('screen-lobby')).toBe(true);
  await online();
  await run(() => FakeSocket.last.deliver({ t: 'error', code: 'SESSION_EXPIRED', message: 'x' }));
  expect(has('screen-home')).toBe(true);
  expect(words()).toContain('The server was updated and room K7QX has ended');
  expect(get('home-code').props.value).toBe('');
});

it('creates a room with the stored callsign, shares it and starts the match', async () => {
  await start();
  await type('home-name', 'Asha the very long name');
  expect(get('home-name').props.value).toBe('Asha the very lo');
  await press('home-create');
  expect(words()).toContain('Connecting…');
  await online();
  expect(FakeSocket.last.requests).toEqual([expect.objectContaining({ t: 'create', name: 'Asha the very lo' })]);
  await enter(room());
  expect(has('screen-lobby')).toBe(true);
  expect(words()).toContain('K7QX');
  expect(get('lobby-start').props.disabled).toBe(true);
  expect(words()).toContain('Waiting for 1 more player');

  const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction', activityType: undefined });
  await press('lobby-share');
  expect(share.mock.calls[0][0]).toMatchObject({ message: expect.stringContaining('https://neontag-ar.onrender.com/?room=K7QX') });

  await press('lobby-length-120');
  expect(FakeSocket.last.requests).toContainEqual({ t: 'settings', settings: { durationSec: 120 } });
  expect(get('lobby-length-120').props.checked).toBe(true);

  const players = [player('me'), player('bob', { name: '<b>Bob</b>', ready: true })];
  await update(room({ players }));
  await names();
  // Names are plain text, whatever is in them.
  expect(words()).toContain('<b>Bob</b>');
  expect(words()).toContain('2/8');
  expect(words()).toContain('1 of 1 ready');
  await press('lobby-start');
  await press('dialog-ok');
  expect(FakeSocket.last.requests).toContainEqual({ t: 'start' });
  expect(get('lobby-start').props.disabled).toBe(true);
});

describe('the lobby', () => {
  const bob = player('bob', { name: 'Bob', ready: true, look: 3 });
  const requests = (t: string): unknown[] => FakeSocket.last.requests.filter((m) => m.t === t);
  const tapPlayer = async (label: string): Promise<void> => {
    const node = find('lobby-player').find((n) => n.props.onPress && String(n.props.accessibilityLabel).startsWith(label));
    if (!node) throw new Error(`no player ${label}`);
    await run(() => (node.props.onPress as () => void)());
  };
  const enterLobby = async (r: RoomSnapshot): Promise<void> => {
    await start();
    await online();
    await enter(r);
  };

  it('has every setting for the host, and only facts for the others', async () => {
    await enterLobby(room({ players: [player('me'), bob] }));
    await press('lobby-settings-edit');
    for (const [id, patch] of [
      ['durationSec-600', { durationSec: 600 }],
      ['place-private', { place: 'private' }],
      ['mode-teams', { mode: 'teams' }],
      ['killLimit-0', { killLimit: 0 }],
      ['maxHealth-200', { maxHealth: 200 }],
      ['respawnSec-8', { respawnSec: 8 }],
      ['bonuses-false', { bonuses: false }],
    ] as const) {
      await press(`lobby-setting-${id}`);
      expect(requests('settings')).toContainEqual({ t: 'settings', settings: patch });
    }
    await press('lobby-settings-close');
    await update(room({ hostId: 'bob', players: [player('me'), bob] }));
    await press('lobby-settings-edit');
    expect(words()).toContain('Only Bob, the host, can change them');
    expect(has('lobby-setting-mode')).toBe(false);
  });

  it('changes the team', async () => {
    const teams = { ...room().settings, mode: 'teams' as const };
    await enterLobby(room({ settings: teams, players: [player('me', { team: 0 }), { ...bob, team: 1 }] }));
    await press('lobby-team-0');
    expect(requests('team')).toEqual([]);
    await press('lobby-team-1');
    expect(requests('team')).toEqual([{ t: 'team', team: 1 }]);
  });

  it('removes a player after a tap on the character; only the host can', async () => {
    await enterLobby(room({ players: [player('me'), bob] }));
    await tapPlayer('Bob');
    await press('lobby-kick');
    expect(requests('kick')).toEqual([]);
    await press('lobby-kick');
    expect(requests('kick')).toEqual([{ t: 'kick', playerId: 'bob' }]);
    expect(has('lobby-player-sheet')).toBe(false);
    await update(room({ hostId: 'bob', players: [player('me'), bob] }));
    await tapPlayer('Bob');
    expect(has('lobby-kick')).toBe(false);
    // Somebody who leaves takes the sheet along.
    await update(room({ hostId: 'me', players: [player('me')] }));
    expect(has('lobby-player-sheet')).toBe(false);
  });

  it('keeps the chosen character for the next room', async () => {
    await enterLobby(room({ players: [player('me', { look: 0 }), bob] }));
    await tapPlayer('me');
    await press('lobby-look-6');
    expect(requests('name')).toContainEqual({ t: 'name', name: 'me', look: 6 });
    await relaunch();
    await online();
    await enter(room({ players: [player('me', { look: 0 })] }));
    expect(requests('name')).toContainEqual({ t: 'name', name: 'me', look: 6 });
  });

  it('shows the invitation large, and back closes it before it leaves the room', async () => {
    await enterLobby(room());
    await press('lobby-qr');
    expect(get('lobby-invite-sheet')).toBeTruthy();
    await run(() => hardwareBack());
    expect([has('lobby-invite-sheet'), has('dialog'), has('screen-lobby')]).toEqual([false, false, true]);
    // A full room has no place for the QR code on its stage.
    await update(room({ players: [player('me'), ...['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => player(id))] }));
    await names();
    expect([has('lobby-qr'), find('lobby-player-name').length > 0]).toEqual([false, true]);
  });
});

it('joins with a code, gets ready, and explains a wrong code', async () => {
  await start();
  await online();
  expect(get('home-join').props.disabled).toBe(true);
  await type('home-code', 'k7 qx9');
  expect(get('home-code').props.value).toBe('K7QX');
  await press('home-join');
  await run(() => FakeSocket.last.deliver({ t: 'error', code: 'ROOM_NOT_FOUND', message: '' }));
  expect(words()).toContain('No room with that code');
  await press('home-join');
  await enter(room({ hostId: 'bob', players: [player('bob'), player('me')] }));
  expect(has('lobby-start')).toBe(false);
  expect(has('lobby-length')).toBe(false);
  expect(words()).toContain('5 min');
  await press('lobby-ready');
  await press('dialog-ok');
  expect(FakeSocket.last.requests).toContainEqual({ t: 'ready', ready: true });
});

describe('movement in a public place', () => {
  const lobby = (patch: Partial<RoomSnapshot> = {}, me = player('me')): RoomSnapshot => room({ hostId: 'bo', players: [me, player('bo')], ...patch });
  const privately = { ...room().settings, place: 'private' as const };
  const reports = (): unknown[] => FakeSocket.last.requests.filter((m) => m.t === 'ready');
  /** In small steps, so that the answers to pings arrive. */
  const pass = async (ms: number): Promise<void> => {
    for (let t = 0; t < ms; t += 500) await run(() => jest.advanceTimersByTime(Math.min(500, ms - t)));
  };
  const enterLobby = async (r = lobby()): Promise<void> => {
    await start();
    await online();
    await enter(r);
  };
  beforeEach(() => {
    jest.spyOn(vision, 'nowMs').mockImplementation(() => performance.now() + 7000);
    motion.nowMs = () => vision.nowMs();
    motion.steady = { x: 0, y: 0, z: 0, w: 1 };
    motion.calls.length = 0;
  });
  afterEach(() => {
    motion.steady = null;
    motion.exists = true;
  });

  it('asks before Ready, and runs and tells nothing before the answer', async () => {
    await enterLobby();
    await pass(5000);
    expect([motion.calls, reports()]).toEqual([[], []]);
    await press('lobby-ready');
    expect(words()).toContain('Share your movement?');
    expect(words()).toContain('never stored');
    expect(reports()).toEqual([]);
    // The back button is no answer: nothing happens, and the next tap asks again.
    await run(() => hardwareBack());
    await pass(1000);
    expect([motion.calls, reports(), has('screen-lobby')]).toEqual([[], [], true]);
    await press('lobby-ready');
    await press('dialog-ok');
    expect(reports()).toEqual([{ t: 'ready', ready: true }]);
    await pass(1000);
    expect(reports()).toEqual([{ t: 'ready', ready: true }, { t: 'ready', ready: true, motion: true }]);
    await update(lobby({}, player('me', { ready: true, motion: 'ok' })));
    await pass(10_000);
    expect(reports()).toHaveLength(2);
    await press('lobby-motion');
    expect(words()).toContain('Shared in the match');
    await run(() => hardwareBack());
    expect(has('lobby-motion-sheet')).toBe(false);
    // Leaving the screen stops the sensor.
    expect(motion.running).toBe(true);
    await press('lobby-scan');
    expect(motion.running).toBe(false);
  });

  it('remembers a no over a restart, never asks again and never starts the sensor', async () => {
    await enterLobby();
    await press('lobby-ready');
    await press('dialog-cancel');
    expect(reports()).toEqual([{ t: 'ready', ready: true, motion: false }]);
    await pass(5000);
    await relaunch();
    await online();
    await enter(lobby());
    await press('lobby-ready');
    expect(has('dialog')).toBe(false);
    expect(reports()).toEqual([{ t: 'ready', ready: true, motion: false }]);
    await pass(5000);
    expect(motion.calls).toEqual([]);
    await press('lobby-motion');
    expect(words()).toContain('This phone shares no movement');
  });

  it('takes a yes back at once, in the lobby and in the settings', async () => {
    await enterLobby();
    await press('lobby-motion');
    await press('lobby-movement-allow');
    await pass(1000);
    await update(lobby({}, player('me', { motion: 'ok' })));
    await pass(3000);
    await press('lobby-motion');
    await press('lobby-movement-deny');
    await pass(300);
    expect([motion.running, reports()[reports().length - 1]]).toEqual([false, { t: 'ready', ready: false, motion: false }]);
    await run(() => FakeSocket.last.deliver({ t: 'left', reason: 'left' }));
    await press('home-settings');
    expect(checked('settings-movement')).toBe(false);
    await press('settings-movement');
    expect(checked('settings-movement')).toBe(true);
    await relaunch();
    await press('home-settings');
    expect(checked('settings-movement')).toBe(true);
  });

  it('tells the room that a phone has no sensors, although the player said yes', async () => {
    motion.exists = false;
    await enterLobby();
    await press('lobby-ready');
    await press('dialog-ok');
    expect(reports()).toEqual([{ t: 'ready', ready: true, motion: false }]);
    await press('lobby-motion');
    expect(words()).toContain('No movement seen from this phone yet');
  });

  it('rests in the background', async () => {
    await enterLobby();
    await press('lobby-motion');
    await press('lobby-movement-allow');
    await pass(500);
    await run(() => appState.forEach((cb) => cb('background')));
    await pass(3000);
    expect(motion.running).toBe(false);
    await run(() => appState.forEach((cb) => cb('active')));
    expect(motion.running).toBe(true);
  });

  it('neither asks nor starts anything among players only; the host changes the place, the others see it', async () => {
    await enterLobby(lobby({ settings: privately }));
    expect(words()).toContain('Normal');
    expect(has('lobby-motion')).toBe(false);
    await press('lobby-ready');
    expect(has('dialog')).toBe(false);
    await pass(5000);
    expect([motion.calls, reports()]).toEqual([[], [{ t: 'ready', ready: true }]]);
    // This player hosts now.
    await update(lobby({ hostId: 'me', settings: privately }));
    await press('lobby-settings-edit');
    await press('lobby-setting-place-public');
    expect(FakeSocket.last.requests).toContainEqual({ t: 'settings', settings: { place: 'public' } });
    expect(get('lobby-setting-place').props.value).toBe('public');
    await pass(3000);
    expect(get('lobby-setting-place').props.value).toBe('private');
  });

  it('asks the host at Start, and marks who has to be confirmed by tap', async () => {
    await enterLobby(room({ players: [player('me', { protocol: 3 }), player('bo', { ready: true }), player('cy', { ready: true, motion: 'ok' }), player('di')] }));
    const marked = (): string[] => find('lobby-player').map((n) => n.props.accessibilityLabel as string).filter((l) => l?.includes('confirm by tap')).map((l) => l.split(',')[0]);
    expect([...new Set(marked())]).toEqual(['bo', 'di']);
    await pass(4100);
    expect([...new Set(marked())]).toEqual(['bo', 'di']);
    await press('lobby-start');
    expect(FakeSocket.last.requests).not.toContainEqual({ t: 'start' });
    await press('dialog-cancel');
    expect(FakeSocket.last.requests).toContainEqual({ t: 'start' });
  });

  it('shows turn, tilt and roll on the AR check screen without asking or sending', async () => {
    await start();
    await online();
    await openArCheck();
    await pass(1000);
    expect(words()).toMatch(/Turn \d+° · tilt -90°/);
    await run(() => hardwareBack());
    expect([motion.running, reports()]).toEqual([false, []]);
  });
});

it('waits for a server that is waking up, and creates the room once it answers', async () => {
  await start();
  await press('home-create');
  expect(has('home-waking')).toBe(false);
  await run(() => jest.advanceTimersByTime(60_000));
  expect(words()).toContain('may be waking up');
  await online();
  expect(has('home-waking')).toBe(false);
  expect(FakeSocket.last.requests).toEqual([expect.objectContaining({ t: 'create' })]);
});

it('gives up a request without a connection, or when the player cancels it', async () => {
  await start();
  await press('home-create');
  await run(() => jest.advanceTimersByTime(6_000));
  await press('home-cancel');
  expect(has('home-waking')).toBe(false);
  await press('home-create');
  await run(() => jest.advanceTimersByTime(74_000));
  expect(get('home-create').props.disabled).toBe(true);
  await run(() => jest.advanceTimersByTime(1_500));
  expect(words()).toContain('Cannot reach the game server');
  expect(get('home-create').props.disabled).toBe(false);
  await online();
  expect(FakeSocket.last.requests).toEqual([]);
});

it('closes a socket that opens after it was given up', async () => {
  await start();
  const late = FakeSocket.last;
  await run(() => jest.advanceTimersByTime(12_000));
  expect(FakeSocket.all.length).toBeGreaterThan(1);
  await online();
  await run(() => late.open());
  expect(late.closed).toBe(true);
  expect(late.sent).toEqual([]);
  expect(FakeSocket.last.closed).toBe(false);
  expect(words()).toContain('Online');
});

it('keeps the callsign and the detection model for the next start', async () => {
  await start();
  await type('home-name', 'Asha');
  await press('home-settings');
  await press('settings-model-full');
  await press('back');
  await openArCheck();
  expect(vision.calls).toContain('init full');
  await relaunch();
  expect(get('home-name').props.value).toBe('Asha');
  vision.calls.length = 0;
  await openArCheck();
  expect(vision.calls).toContain('init full');
});

it('gives a scan saved earlier to the room', async () => {
  saveSignature({ signature: descriptor, swatch: '#aabbcc' }, NeonTagStorage as never);
  await start();
  await online();
  await press('home-create');
  await enter(room());
  expect(FakeSocket.last.requests).toContainEqual({ t: 'signature', signature: descriptor, swatch: '#aabbcc', outfit: null });
});

describe('a scan of another day', () => {
  const HOUR = 3_600_000;
  const sent = (): unknown[] => FakeSocket.last.requests.filter((m) => m.t === 'signature');
  const old = (hours: number): void => void NeonTagStorage.setItem('neontag.signature', JSON.stringify({ signature: descriptor, swatch: '#aabbcc', savedAt: Date.now() - hours * HOUR }));
  const create = async (): Promise<void> => {
    await start();
    await online();
    await press('home-create');
    await enter(room());
  };

  it('is used only after a yes, and then counts as new', async () => {
    old(20);
    await create();
    expect(words()).toContain('Still wearing this?');
    expect([has('dialog-swatch'), sent()]).toEqual([true, []]);
    await press('dialog-ok');
    expect(sent()).toEqual([{ t: 'signature', signature: descriptor, swatch: '#aabbcc', outfit: null }]);
    expect(loadSavedSignature(NeonTagStorage as never)?.savedAt).toBeGreaterThan(Date.now() - HOUR);
  });

  it('a no leads to a new scan; the question comes again only from the button', async () => {
    old(20);
    await create();
    await press('dialog-cancel');
    expect([has('screen-scan'), sent()]).toEqual([true, []]);
    await press('back');
    expect([has('screen-lobby'), has('dialog')]).toEqual([true, false]);
    await press('lobby-scan');
    expect(words()).toContain('Still wearing this?');
  });

  it('is not asked about within 12 hours', async () => {
    old(11);
    await create();
    expect([has('dialog'), sent().length]).toEqual([false, 1]);
  });
});

it('a scan made without a connection replaces the one in the room after the way back', async () => {
  const before = descriptor.map((v) => (v > 0.5 ? v - 0.25 : v + 0.25));
  saveSignature({ signature: before, swatch: '#aabbcc' }, NeonTagStorage as never);
  await start();
  await online();
  await press('home-create');
  await enter(room({ players: [player('me', { signature: before, swatch: '#aabbcc' })] }));
  expect(FakeSocket.last.requests.filter((m) => m.t === 'signature')).toEqual([]);
  await run(() => FakeSocket.last.drop());
  saveSignature({ signature: descriptor, swatch: '#ddeeff' }, NeonTagStorage as never);
  for (let i = 0; i < 100 && FakeSocket.last.readyState !== 0; i++) await run(() => jest.advanceTimersByTime(100));
  await run(() => FakeSocket.last.open());
  await enter(room({ players: [player('me', { signature: before, swatch: '#aabbcc' })] }));
  expect(FakeSocket.last.requests).toContainEqual({ t: 'signature', signature: descriptor, swatch: '#ddeeff', outfit: null });
});

it('the report for testers is off at first; Settings switch it on, and share it', async () => {
  const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction', activityType: undefined });
  await start();
  await press('home-settings');
  await press('settings-advanced');
  expect(has('settings-report-share')).toBe(false);
  await press('settings-report');
  await press('settings-report-share');
  expect((share.mock.calls[0][0] as { message: string }).message).toContain('Light Ops recognition report');
  await press('settings-report');
  expect(has('settings-report-share')).toBe(false);
});

it('notes the time when the app goes to the background, for the way back into the room', async () => {
  const stored = (): number => (JSON.parse(NeonTagStorage.getItem('neontag.session.last') ?? '{}') as { lastConnectedAt: number }).lastConnectedAt;
  await start();
  await online();
  await enter(room());
  // Less than the time between two regular stamps.
  await run(() => jest.advanceTimersByTime(RELAUNCH_STAMP_MS - 1000));
  await update(room());
  expect(stored()).toBeLessThan(Date.now());
  await run(() => appState.forEach((cb) => cb('background')));
  expect(stored()).toBe(Date.now());
});

it('asks before the back button leaves a room, and closes the app only from Home', async () => {
  await start();
  await online();
  expect(hardwareBack()).toBe(false);
  await press('home-settings');
  await run(() => expect(hardwareBack()).toBe(true));
  expect(has('screen-home')).toBe(true);
  await enter(room());
  await run(() => expect(hardwareBack()).toBe(true));
  expect(words()).toContain('Leave the room?');
  await run(() => expect(hardwareBack()).toBe(true));
  expect(has('dialog')).toBe(false);
  expect(FakeSocket.last.requests).not.toContainEqual({ t: 'leave' });
  await run(() => expect(hardwareBack()).toBe(true));
  await press('dialog-ok');
  expect(FakeSocket.last.requests).toContainEqual({ t: 'leave' });
  expect(has('screen-home')).toBe(true);
  // The way back in.
  expect(get('home-code').props.value).toBe('K7QX');
});

it('a tap on the code of the last room starts a new one, and the old one comes back when nothing is typed', async () => {
  await start();
  await online();
  await type('home-code', 'K7QX');
  const field = (name: 'onFocus' | 'onBlur'): Promise<void> => run(() => (get('home-code').props[name] as () => void)());
  await field('onFocus');
  expect(get('home-code').props.value).toBe('');
  await field('onBlur');
  expect(get('home-code').props.value).toBe('K7QX');
  await field('onFocus');
  await type('home-code', 'WX');
  // The cursor cannot be seen: typing goes on at the end wherever the finger was.
  expect(get('home-code').props.selection).toEqual({ start: 2, end: 2 });
  await field('onBlur');
  await field('onFocus');
  await type('home-code', 'WXYZ');
  await press('home-join');
  expect(FakeSocket.last.requests).toContainEqual(expect.objectContaining({ t: 'join', code: 'WXYZ' }));
});

it('pings at once when the app comes to the front', async () => {
  await start();
  await online();
  const pings = FakeSocket.last.sent.length;
  await run(() => appState.forEach((cb) => cb('active')));
  expect(FakeSocket.last.sent.length).toBe(pings + 1);
});

it('shows the version that the native side gives', async () => {
  await start();
  await press('home-settings');
  expect(has('settings-version')).toBe(false);
  await act(async () => tree.unmount());
  await act(async () => {
    tree = renderer.create(<App versionName="1.0.7" versionCode={7} />);
    await flush();
  });
  await press('home-settings');
  expect(words()).toContain('App version 1.0.7');
});

it('opens the privacy and the support page in the browser', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValueOnce(undefined as never).mockRejectedValueOnce(new Error('no browser'));
  await start();
  await press('home-settings');
  await press('settings-privacy');
  await press('settings-support');
  expect(open.mock.calls).toEqual([['https://neontag-ar.onrender.com/privacy/'], ['https://neontag-ar.onrender.com/support/']]);
  expect(words()).toContain('Open https://neontag-ar.onrender.com/support/ in your browser');
});

it('changes the server and stores it', async () => {
  await start();
  await press('home-settings');
  await press('settings-advanced');
  await type('settings-server', 'http://');
  expect(get('settings-server-save').props.disabled).toBe(true);
  await type('settings-server', 'http://192.168.1.20:8787');
  const old = FakeSocket.last;
  await press('settings-server-save');
  expect(old.closed).toBe(true);
  expect(FakeSocket.last.url).toBe('ws://192.168.1.20:8787/ws');
  expect(NeonTagStorage.getItem('neontag.server')).toBe('http://192.168.1.20:8787');
  await press('home-settings');
  await press('settings-advanced');
  await press('settings-server-default');
  expect(FakeSocket.last.url).toBe('wss://neontag-ar.onrender.com/ws');
  expect(NeonTagStorage.getItem('neontag.server')).toBeNull();
});

it('forgets the room before it goes to another server', async () => {
  await start();
  await online();
  await enter(room());
  await relaunch();
  expect(has('home-rejoin')).toBe(true);
  await press('home-settings');
  await press('back');
  await press('home-settings');
  await press('settings-advanced');
  await type('settings-server', 'https://other.example.com');
  await press('settings-server-save');
  expect(FakeSocket.last.url).toBe('wss://other.example.com/ws');
  await online();
  expect(FakeSocket.last.requests).toEqual([]);
  expect(NeonTagStorage.getItem('neontag.session.last')).toBeNull();
  expect(has('home-rejoin')).toBe(false);
});

it('reads changing messages out on iOS, where live regions do nothing', async () => {
  const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockClear();
  const os = Platform.OS;
  Platform.OS = 'ios';
  try {
    await start();
    await press('home-settings');
    await press('settings-advanced');
    expect(say).not.toHaveBeenCalled();
    await type('settings-server', 'x y');
    await type('settings-server', 'x y z');
    expect(say.mock.calls).toEqual([[expect.stringContaining('Enter an address like')]]);
    await press('back');
    await press('home-scan');
    expect(say).toHaveBeenLastCalledWith('Face the camera');
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await run(() => vision.detectorError.emit({ code: 'detector_failed', message: 'x' }));
    expect(say).toHaveBeenLastCalledWith(expect.stringMatching(/^Person detection stopped\. Try again/));
    await press('back');
    await online();
    await enter(room());
    await relaunch();
    expect(say).toHaveBeenLastCalledWith('Rejoining room K7QX…');
  } finally {
    Platform.OS = os;
  }
});

const layout = async (): Promise<void> => {
  await run(() => (get('ar-picture').props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { x: 0, y: 0, width: 844, height: 390 } } }));
};

it('AR check draws every tracked person and the speed, and stops the camera when left', async () => {
  await start();
  await openArCheck();
  await layout();
  expect(vision.calls).toContain('startCamera environment');
  for (let i = 0; i < 4; i++) {
    await run(() => {
      jest.advanceTimersByTime(50);
      vision.clock += 50;
      vision.publish({ poses: [person] });
    });
  }
  expect(has('ar-person')).toBe(true);
  expect(words()).toContain('1 person in view');
  await run(() => jest.advanceTimersByTime(600));
  expect(words()).toMatch(/fps · .* ms behind · detection 20 ms · Lite model/);
  await press('flip');
  expect(vision.calls).toContain('startCamera user');
  expect(has('ar-person')).toBe(false);
  vision.calls.length = 0;
  await press('back');
  expect(vision.calls).toEqual(expect.arrayContaining(['stop', 'stopCamera']));
});

it('runs the drawing test on request, measures it and frees everything when it ends', async () => {
  drawing.reset();
  await start();
  await openArCheck();
  await layout();
  expect(has('ar-drawing')).toBe(false);
  expect(has('ar-drawing-stats')).toBe(false);
  await press('ar-drawing-toggle');
  expect(get('ar-drawing-toggle').props.selected).toBe(true);
  expect(words()).toContain('Measuring the drawing…');
  const canvas = tree.root.findAll((n) => n.props.testID === 'ar-drawing' && n.props.onLayout !== undefined)[0];
  await run(() => (canvas.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { x: 0, y: 0, width: 844, height: 390 } } }));
  await run(() => jest.advanceTimersByTime(1100));
  expect(drawing.shown.length).toBeGreaterThan(10);
  expect(words()).toMatch(/Drawing \d+ fps · slowest \d+ ms · \d+\.\d ms per frame/);
  await press('ar-drawing-toggle');
  expect(has('ar-drawing')).toBe(false);
  resetMatchGraphics();
  closeLobbyPictures();
  expect(drawing.alive.size).toBe(0);

  // The pause does not count as a slow frame, and leaving the screen ends the test too.
  await run(() => jest.advanceTimersByTime(5000));
  await press('ar-drawing-toggle');
  const again = tree.root.findAll((n) => n.props.testID === 'ar-drawing' && n.props.onLayout !== undefined)[0];
  await run(() => (again.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { x: 0, y: 0, width: 844, height: 390 } } }));
  await run(() => jest.advanceTimersByTime(1100));
  expect(Number(/slowest (\d+) ms/.exec(words())?.[1])).toBeLessThan(200);
  await press('back');
  resetMatchGraphics();
  closeLobbyPictures();
  expect(drawing.alive.size).toBe(0);
});

it('says so when drawing does not work, and the rest of the screen goes on', async () => {
  drawing.reset();
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Skia, 'PictureRecorder').mockImplementation(() => {
    throw new Error('no graphics');
  });
  await start();
  await openArCheck();
  await layout();
  await press('ar-drawing-toggle');
  expect(words()).toContain('Drawing does not work on this phone');
  expect(words()).toContain('Nobody in view');
  expect(warn).toHaveBeenCalledWith('Drawing test failed', expect.any(Error));
  resetMatchGraphics();
  closeLobbyPictures();
  expect(drawing.alive.size).toBe(0);

  // The camera pauses and comes back: a new canvas, which works this time, so the message is gone.
  jest.mocked(Skia.PictureRecorder).mockRestore();
  await run(() => vision.cameraState.emit({ state: 'interrupted', code: '', message: '' }));
  expect(has('ar-drawing')).toBe(false);
  await run(() => vision.cameraState.emit({ state: 'running', code: '', message: '' }));
  await run(() => vision.publish({ poses: [] }));
  const canvas = tree.root.findAll((n) => n.props.testID === 'ar-drawing' && n.props.onLayout !== undefined)[0];
  await run(() => (canvas.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { x: 0, y: 0, width: 844, height: 390 } } }));
  await run(() => jest.advanceTimersByTime(1100));
  expect(words()).toMatch(/Drawing \d+ fps/);
});

it('draws a person where the picture shows them, mirrored with the selfie camera', async () => {
  // Left of the middle of a 1280×720 frame, which covers the 844×390 screen: 844 wide, 474.75 high, cut at top and bottom.
  const left: FakePose = { ...person, landmarks: uprightPose({ cx: 0.3, shoulderY: 0.35, shoulderW: 0.12, torsoH: 0.25, thighH: 0.2 }) };
  const shoulderY = 0.35 * 474.75 - (474.75 - 390) / 2;
  const show = async (): Promise<void> => {
    for (let i = 0; i < 4; i++) {
      await run(() => {
        jest.advanceTimersByTime(50);
        vision.clock += 50;
        vision.publish({ poses: [left] });
      });
    }
  };
  type Box = { left: number; top: number; width: number; height: number };
  const middle = (): number => {
    const box = StyleSheet.flatten(get('ar-person').props.style as Box) as Box;
    expect(box.top).toBeLessThan(shoulderY);
    expect(box.top + box.height).toBeGreaterThan(shoulderY);
    return box.left + box.width / 2;
  };
  await start();
  await openArCheck();
  await layout();
  await show();
  expect(Math.abs(middle() - 0.3 * 844)).toBeLessThan(5);
  await press('flip');
  await show();
  expect(Math.abs(middle() - 0.7 * 844)).toBeLessThan(5);
  await press('back');
  await press('back');

  await press('home-scan');
  await layout();
  await show();
  const shoulders = tree.root.findByType(Skeleton).props.bones[0] as Bone;
  expect(shoulders.x).toBeCloseTo(0.7 * 844, 0);
  expect(shoulders.y).toBeCloseTo(shoulderY, 0);
});

it('explains a refused camera, opens the settings and continues once it is allowed', async () => {
  vision.permission = 'denied';
  vision.answer = 'blocked';
  const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined as never);
  await start();
  await openArCheck();
  expect(words()).toContain('Camera access is off');
  await press('open-settings');
  expect(open).toHaveBeenCalled();
  await run(() => appState.forEach((cb) => cb('active')));
  expect(words()).toContain('Camera access is off');
  vision.permission = 'granted';
  await run(() => appState.forEach((cb) => cb('active')));
  expect(words()).toContain('Nobody in view');
});

it('offers another try when the detector stops', async () => {
  await start();
  await openArCheck();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  await run(() => vision.detectorError.emit({ code: 'detector_failed', message: 'x' }));
  expect(words()).toContain('Person detection stopped');
  await press('retry');
  expect(words()).toContain('Nobody in view');
});

it('guides once around the player, saves the scan on the phone and gives it to the room', async () => {
  const play = jest.spyOn(NeonTagSound, 'play');
  const played = (): string[] => play.mock.calls.map(([name]) => name);
  await start();
  await online();
  await enter(room());
  await press('lobby-scan');
  await layout();
  expect(vision.calls).toContain('startCamera user');
  const says = (): string => words(tree.root.findAll((n) => n.props.testID === 'scan-instruction' && typeof n.type === 'string')[0].props).trim();
  await look([], 400);
  expect(says()).toBe('Stand in front of the camera');
  expect(has('scan-finish')).toBe(false);
  await look([turned('front')], 600);
  expect([says(), played()]).toEqual(['Turn to the side', ['ui_join']]);
  // One bad picture changes no words.
  await look([], 50);
  expect(says()).toBe('Turn to the side');
  await look([turned('left')], 600);
  expect(says()).toBe('Turn your back to the camera');
  // The camera pauses: the sides that are done stay.
  await run(() => vision.cameraState.emit({ state: 'interrupted', code: '', message: '' }));
  await run(() => vision.cameraState.emit({ state: 'running', code: '', message: '' }));
  await look([turned('back')], 600);
  expect(says()).toBe('Turn to your other side');
  expect(get('scan-sides').props.accessibilityLabel).toBe('3 of 4 sides done');
  await look([turned('right')], 600);
  expect([has('scan-result'), has('scan-not-all'), played()]).toEqual([true, false, ['ui_join', 'ui_join', 'ui_join', 'scan_done']]);
  // Top and legs.
  expect(new Set(find('scan-colours').map((n) => (n.props.children as ReactElement<{ style: { backgroundColor: string } }>[]).map((c) => c.props.style.backgroundColor).join())).size).toBe(2);

  await press('scan-save');
  const sent = FakeSocket.last.requests.find((r) => r.t === 'signature');
  expect(sent).toMatchObject({ signature: descriptor, outfit: expect.stringMatching(/^1:/) });
  expect(loadSavedSignature(NeonTagStorage as never)).toMatchObject({ signature: descriptor, outfit: (sent as { outfit: string }).outfit });
  expect(has('screen-lobby')).toBe(true);
});

it('can finish after the front, scan again, and try again when nothing could be kept', async () => {
  await start();
  await online();
  await enter(room());
  await press('lobby-scan');
  await layout();
  await look([turned('front')], 600);
  await press('scan-finish');
  expect([has('scan-result'), has('scan-not-all')]).toEqual([true, true]);
  await press('scan-again');
  expect([has('scan-result'), has('scan-finish')]).toEqual([false, false]);
  await look([turned('front')], 600);
  // Another camera sees other colours.
  await press('flip');
  expect(has('scan-finish')).toBe(false);
  await look([turned('front')], 600);
  await press('scan-finish');
  // Neither kept nor sent: the scan stays on the screen for another try.
  const full = jest.spyOn(NeonTagStorage, 'setItem').mockImplementation(() => {
    throw new Error('full');
  });
  const closed = jest.spyOn(FakeSocket.last, 'send').mockImplementation(() => {
    throw new Error('closed');
  });
  await press('scan-save');
  expect([has('scan-result'), words().includes('Tap Save again')]).toEqual([true, true]);
  full.mockRestore();
  closed.mockRestore();
  await press('scan-save');
  expect(FakeSocket.last.requests).toContainEqual(expect.objectContaining({ t: 'signature', signature: descriptor }));
  expect(has('screen-lobby')).toBe(true);
});

it('the host starts before the scan is saved: a full scan, or the first one, is kept; a part does not replace a scan', async () => {
  await start();
  await online();
  const scan = async (sides: Parameters<typeof turned>[0][]): Promise<void> => {
    await press('lobby-scan');
    await layout();
    for (const side of sides) await look([turned(side)], 600);
  };
  const sent = (): number => FakeSocket.last.requests.filter((r) => r.t === 'signature').length;
  await enter(room());
  await scan(['front']);
  await update(room({ phase: 'countdown' }));
  expect([has('screen-scan'), sent(), words().includes('Your scan is saved')]).toEqual([false, 1, true]);
  expect(loadSavedSignature(NeonTagStorage as never)).toMatchObject({ signature: descriptor });

  const scanned = { ...player('me'), signature: clothes.descriptor, outfit: clothes.text, swatch: '#be1e28' };
  await update(room({ players: [scanned, player('bob')] }));
  await scan(['front', 'left']);
  await update(room({ phase: 'countdown', players: [scanned, player('bob')] }));
  expect([sent(), words().includes('Your earlier scan is used')]).toEqual([1, true]);

  await update(room({ players: [scanned, player('bob')] }));
  // Finished, but not saved yet.
  await scan(['front', 'left', 'back', 'right']);
  expect(has('scan-result')).toBe(true);
  await update(room({ phase: 'countdown', players: [scanned, player('bob')] }));
  expect([sent(), words().includes('Your scan is saved')]).toEqual([2, true]);

  // Going back saves nothing.
  await update(room({ players: [scanned, player('bob')] }));
  await scan(['front']);
  await press('back');
  await update(room({ phase: 'countdown', players: [scanned, player('bob')] }));
  expect(sent()).toBe(2);
});

it('says who looks alike before the match, how old the scan is, and when a new scan would be better', async () => {
  const other = wear({ top: [40, 130, 60], legs: [25, 25, 28] });
  const mine = { signature: clothes.descriptor, outfit: clothes.text, swatch: '#be1e28' };
  const bob = { ...player('bob'), name: 'Bob', signature: clothes.descriptor, outfit: clothes.text, swatch: '#be1e28' };
  const cy = { ...player('cy'), name: 'Cy', signature: other.descriptor, outfit: other.text, swatch: '#28823c' };
  saveSignature(mine, NeonTagStorage as never);
  await start();
  await online();
  await enter(room({ players: [{ ...player('me'), ...mine }, cy] }));
  await names();
  expect(has('lobby-look-alike')).toBe(false);
  expect(words()).toContain('Scanned just now');

  await update(room({ players: [{ ...player('me'), ...mine }, bob, cy] }));
  await names();
  expect(words()).toContain('You and Bob look alike. One of you could put on a jacket and scan again.');
  await act(async () => (tree.root.findAll((n) => n.props.testID === 'lobby-player' && n.props.onPress)[1].props.onPress as () => void)());
  expect(words()).toMatch(/Looks like/);
  await press('lobby-player-sheet-close');

  // My scan is from an older app, then: an older server knows nothing of the newer description.
  await update(room({ players: [{ ...player('me'), ...mine, outfit: null }, cy] }));
  expect(words()).toContain('Scan again');
  expect(has('lobby-look-alike')).toBe(false);
  await update(room({ players: [{ ...player('me'), ...mine, outfit: undefined }, cy] }));
  expect(words()).toContain('Rescan outfit');
  await run(() => jest.advanceTimersByTime(5 * 60_000));
  expect(words()).toContain('Scanned 5 min ago');
});

it('names every button for screen readers and keeps touch targets at 44 pt', async () => {
  await start();
  await online();
  const check = (): void => {
    const buttons = tree.root.findAll((n) => typeof n.type === 'string' && ['button', 'radio'].includes(n.props.accessibilityRole as string));
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) {
      expect(b.props.accessibilityLabel).toBeTruthy();
      const flat = (Array.isArray(b.props.style) ? b.props.style.flat(Infinity) : [b.props.style]) as Array<{ minHeight?: number; height?: number } | undefined>;
      expect(Math.max(...flat.map((s) => Math.max(s?.minHeight ?? 0, Number(s?.height) || 0)))).toBeGreaterThanOrEqual(44);
    }
  };
  check();
  await press('home-settings');
  check();
  await enter(room({ players: [player('me'), player('bob')] }));
  check();
  await press('lobby-scan');
  check();
});
