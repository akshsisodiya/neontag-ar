// The online match on the phone, from the lobby to the results, with a fake camera, drawing library and server. The engine is the real one.

jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
jest.mock('../modules/neontag-native/src', () => jest.requireActual('./helpers/nativeModules'));
jest.mock('../src/draw/skiaPackage', () => jest.requireActual('./helpers/fakeSkia'));

import { OUTFIT, person } from '../../client/src/game/test-helpers';
import type { ClientMessage, DetectedPose, GameSettings, MatchResults, PlayerState, RoomSnapshot } from '../src/logic';
import { DEFAULT_SETTINGS } from '../src/logic';
import { resetMatchGraphics } from '../src/draw/matchGraphics';
import { FakeSocket, player, room } from './helpers/fakeServer';
import { fake as drawing } from './helpers/fakeSkia';
import { NeonTagMotion, NeonTagStorage, NeonTagVision as vision, buzzes, edges, sounds } from './helpers/nativeModules';
import { StyleSheet, type ViewStyle } from 'react-native';
import { appState, get, hardwareBack, has, held, layOut, lift, part, press, run, setUp, startApp, tearDown, touch, tree, wait, words } from './helpers/phone';

const NATIVE = 5000;
let people: DetectedPose[];
/** What the server knows. */
let state: RoomSnapshot;

const me = (patch: Partial<PlayerState> = {}): PlayerState => player('me', { name: 'Me', ...patch });
const anna = (patch: Partial<PlayerState> = {}): PlayerState => player('anna', { name: 'Anna', signature: OUTFIT.anna, swatch: '#aabbcc', ...patch });
const deliver = (msg: Parameters<FakeSocket['deliver']>[0]): Promise<void> => run(() => FakeSocket.last.deliver(msg));
const update = (patch: Partial<RoomSnapshot>): Promise<void> => {
  state = { ...state, ...patch, serverNow: Date.now() };
  return deliver({ t: 'room', room: state });
};
const shots = (): Array<Extract<ClientMessage, { t: 'shot' }>> => FakeSocket.last.sent.filter((m) => m.t === 'shot');
/** Time passes with the camera delivering. */
const play = async (ms: number): Promise<void> => {
  for (let t = 0; t < ms; t += 100) {
    await run(() => {
      if (vision.detecting) vision.publish({ captureMs: performance.now() + NATIVE - 40, poses: people.map((p) => ({ landmarks: p.landmarks, kind: 1, descriptor: p.descriptor ?? [] })) });
    });
    await wait(100);
  }
};
const tap = async (id: string): Promise<void> => {
  await touch(1, id);
  await lift(1);
};
const picture = (): string => drawing.shown[drawing.shown.length - 1]?.commands.join('\n') ?? '';

/** In a room with Anna; the match is in its countdown. `answer`: about sharing movement. */
async function countdown(settings: Partial<GameSettings> = {}, answer: 'granted' | 'denied' | null = 'denied', host = 'me'): Promise<void> {
  await startApp();
  await run(() => FakeSocket.last.open());
  await press('home-create');
  state = room({ hostId: host, players: [me(), anna()], settings: { ...DEFAULT_SETTINGS, bonuses: false, ...settings } });
  await deliver({ t: 'welcome', playerId: 'me', token: 't', room: state, resumed: false, protocol: 3 } as never);
  await update({ phase: 'countdown', phaseEndsAt: Date.now() + 3000 });
  if (answer && has('dialog')) await press(answer === 'granted' ? 'dialog-ok' : 'dialog-cancel');
  await layOut('screen-match');
}
async function match(...args: Parameters<typeof countdown>): Promise<void> {
  await countdown(...args);
  await update({ phase: 'playing', phaseEndsAt: Date.now() + 300_000 });
  await play(1200);
}
const hit = (patch: object = {}): object => ({ targetId: 'anna', zone: 'torso', damage: 20, killed: false, health: 80, anchor: null, ...patch });
const shotBy = (shooterId: string, seq: number, h: object): Promise<void> => deliver({ t: 'shot', shooterId, seq, weapon: 'blaster', hit: h, at: Date.now() } as never);

beforeEach(() => {
  setUp();
  people = [];
  jest.spyOn(vision, 'nowMs').mockImplementation(() => performance.now() + NATIVE);
  NeonTagMotion.nowMs = () => performance.now() + NATIVE;
  NeonTagMotion.steady = { x: 0, y: 0, z: 0, w: 1 };
});
afterEach(async () => {
  await tearDown();
  NeonTagMotion.steady = null;
});

it('counts down, lets nobody shoot before GO, and then plays', async () => {
  await countdown({ place: 'private' });
  await play(300);
  expect(part('hud-banner')).toBeTruthy();
  expect(words()).toMatch(/ 3 /);
  expect(has('hud-tilt')).toBe(false);
  await tap('hud-fire');
  expect(shots()).toEqual([]);
  expect(sounds).toContain('countdown');
  await update({ phase: 'playing', phaseEndsAt: Date.now() + 90_000 });
  await play(200);
  expect(words()).toContain('GO!');
  expect(sounds).toContain('go');
  await play(1000);
  expect(words()).not.toContain('GO!');
  expect(words()).toContain('1:29');
  await tap('hud-fire');
  expect(shots()).toMatchObject([{ seq: 1, weapon: 'blaster', hit: null }]);
  expect([sounds.includes('shot_blaster'), buzzes.length > 0]).toEqual([true, true]);
});

it('hits, kills, dies and comes back', async () => {
  await match({ place: 'private' });
  people = [person(0.5, OUTFIT.anna)];
  await play(2500);
  expect(picture()).toContain('ANNA');
  await tap('hud-fire');
  expect(shots()).toMatchObject([{ hit: { targetId: 'anna', zone: 'torso' } }]);
  await shotBy('me', 1, hit({ killed: true, health: 0 }));
  await update({ players: [me({ kills: 1 }), anna({ alive: false, health: 0, respawnAt: Date.now() + 3000 })] });
  await play(200);
  expect(sounds).toContain('kill');
  expect(part('hud-feed').findAll((n) => n.props.accessibilityLabel === 'YOU tagged Anna').length).toBeGreaterThan(0);
  expect(words()).toContain('K 1   D 0');

  await touch(1, 'hud-fire');
  await shotBy('anna', 1, hit({ targetId: 'me', killed: true, health: 0 }));
  await update({ players: [me({ kills: 1, deaths: 1, alive: false, health: 0, respawnAt: Date.now() + 3000 }), anna()] });
  await play(200);
  expect(held()).toBe(false);
  expect(words()).toContain('BY Anna');
  expect(words()).toMatch(/BACK IN 3/);
  const before = shots().length;
  await lift(1);
  await tap('hud-fire');
  expect(shots()).toHaveLength(before);
  await deliver({ t: 'respawn', playerId: 'me', at: Date.now(), protectedUntil: Date.now() + 2000 } as never);
  await update({ players: [me({ kills: 1, deaths: 1, protectedUntil: Date.now() + 2000 }), anna()] });
  await play(300);
  expect(words()).toContain('SHIELD 1.');
  expect(words()).not.toContain('BACK IN');
  expect(sounds).toEqual(expect.arrayContaining(['death', 'respawn']));
  await tap('hud-fire');
  expect(shots()).toHaveLength(before + 1);
});

it('public place: asks "Anna?", YES does not shoot, X takes the name back, and nothing is drawn on people without a name', async () => {
  await match({ place: 'public' });
  people = [person(0.5, OUTFIT.anna)];
  await play(2500);
  expect(part('hud-ask').props.accessibilityLabel).toBe('Is this Anna?');
  expect(words()).toContain('Anna ? ');
  expect(words()).toContain('YES');
  expect(picture()).not.toContain('ANNA');
  expect(part('hud-dismiss').props.accessibilityLabel).toBe('Not Anna');
  await tap('hud-fire');
  await play(500);
  expect(shots()).toEqual([]);
  expect(picture()).toContain('ANNA');
  expect(part('hud-ask').props.accessibilityLabel).toBe('Anna');
  expect(words()).not.toContain('? ');
  await tap('hud-fire');
  await play(200);
  expect(shots()).toMatchObject([{ hit: { targetId: 'anna' } }]);
  // Within the first seconds after the yes.
  await tap('hud-dismiss');
  await play(300);
  expect([picture().includes('ANNA'), has('hud-dismiss')]).toEqual([false, false]);
  // Where the button was, a touch does nothing now.
  await play(3000);
  expect(shots()).toHaveLength(1);
});

describe('movement', () => {
  const batches = (): number => FakeSocket.last.sent.filter((m) => m.t === 'motion').length;

  it('is asked for before anything is sent, also when the match has begun', async () => {
    await countdown({ place: 'public' }, null);
    expect(words()).toContain('Share your movement?');
    await play(700);
    expect(batches()).toBe(0);
    expect(has('hud-tilt')).toBe(false);
    await press('dialog-ok');
    await play(1200);
    expect(batches()).toBeGreaterThan(0);
    expect(has('hud-tilt')).toBe(true);
  });

  it('stays on the phone after a no, until the player allows it in the menu', async () => {
    await match({ place: 'public' }, 'denied');
    await play(1500);
    expect(batches()).toBe(0);
    await tap('hud-menu');
    expect(get('menu-movement').props.value).toBe('denied');
    await press('menu-movement-granted');
    await play(1500);
    const sent = batches();
    expect(sent).toBeGreaterThan(0);
    await press('menu-movement-denied');
    await play(1500);
    expect(batches()).toBe(sent);
  });

  it('is neither asked for nor sent in a private place', async () => {
    await match({ place: 'private' }, null);
    expect(has('dialog')).toBe(false);
    await play(1500);
    expect(batches()).toBe(0);
    await tap('hud-menu');
    expect(has('menu-movement')).toBe(false);
  });
});

it('the edges of the screen belong to the game only while nothing covers it', async () => {
  await countdown({ place: 'public' }, null);
  expect([has('dialog'), edges.places]).toEqual([true, []]);
  await press('dialog-cancel');
  expect(edges.places).toHaveLength(12);
  await tap('hud-menu');
  expect(edges.places).toEqual([]);
  await press('menu-resume');
  expect(edges.places).toHaveLength(12);
  await tap('hud-menu');
  await press('menu-leave');
  await press('dialog-ok');
  expect(edges.places).toEqual([]);
});

it('the menu blocks shots but not the match; back opens it, and leaving is asked', async () => {
  await match({ place: 'private' }, null, 'anna');
  await touch(1, 'hud-fire');
  await touch(2, 'hud-menu');
  expect([has('match-menu'), held(), has('menu-end')]).toEqual([true, false, false]);
  await lift(1);
  await lift(2);
  const before = shots().length;
  await shotBy('anna', 1, hit({ targetId: 'me', health: 80 }));
  await update({ players: [me({ health: 80 }), anna()] });
  await play(300);
  expect(String(part('hud-vitals').props.accessibilityLabel)).toContain('Health 80');
  expect(shots()).toHaveLength(before);
  await run(() => void hardwareBack());
  expect(has('match-menu')).toBe(false);
  await run(() => void hardwareBack());
  await press('menu-leave');
  expect(words()).toContain('Leave the match?');
  await press('dialog-ok');
  expect(FakeSocket.last.requests).toContainEqual({ t: 'leave' });
  expect(has('screen-home')).toBe(true);
  resetMatchGraphics();
  expect([vision.detecting, NeonTagMotion.running, drawing.alive.size]).toEqual([false, false, 0]);
  expect(vision.calls).toContain('stopCamera');
});

it('a lost connection stops the shots and says so; the match goes on after the way back', async () => {
  await match({ place: 'private' });
  await run(() => FakeSocket.last.drop());
  await play(300);
  expect(has('hud-lost')).toBe(true);
  await tap('hud-fire');
  expect(shots()).toEqual([]);
  for (let i = 0; i < 100 && FakeSocket.last.readyState !== 0; i++) await wait(100);
  await run(() => FakeSocket.last.open());
  expect(FakeSocket.last.requests[0]).toMatchObject({ t: 'resume' });
  await deliver({ t: 'welcome', playerId: 'me', token: 't', room: { ...state, serverNow: Date.now() }, resumed: true, protocol: 3 } as never);
  await play(300);
  expect([has('screen-match'), has('hud-lost')]).toEqual([true, false]);
  await tap('hud-fire');
  expect(shots()).toHaveLength(1);
});

it('in the background: no shots, no sound, no movement; the match is there afterwards', async () => {
  await match({ place: 'public' }, 'granted');
  await touch(1, 'hud-fire');
  await run(() => [...appState].forEach((cb) => cb('background')));
  expect([held(), NeonTagMotion.running]).toEqual([false, false]);
  const sent = FakeSocket.last.requests.length;
  sounds.length = 0;
  buzzes.length = 0;
  await shotBy('anna', 1, hit({ targetId: 'me', health: 80 }));
  await play(2000);
  expect([sounds, buzzes, FakeSocket.last.requests.length]).toEqual([[], [], sent]);
  await lift(1);
  await run(() => [...appState].forEach((cb) => cb('active')));
  await play(1500);
  expect(NeonTagMotion.running).toBe(true);
  const before = shots().length;
  await tap('hud-fire');
  expect(shots()).toHaveLength(before + 1);
});

it('without the camera the score stays visible and the menu works; a new camera picture forgets the people', async () => {
  await match({ place: 'public' });
  people = [person(0.5, OUTFIT.anna)];
  await play(2500);
  await tap('hud-fire');
  await play(300);
  expect(picture()).toContain('ANNA');
  await run(() => vision.cameraState.emit({ state: 'interrupted' } as never));
  people = [];
  await play(300);
  expect(words()).toContain('Camera paused');
  expect(has('hud-vitals')).toBe(true);
  await tap('hud-fire');
  expect(shots()).toEqual([]);
  await run(() => vision.cameraState.emit({ state: 'running' } as never));
  await play(100);
  expect(words()).not.toContain('Camera paused');
  expect(picture()).not.toContain('ANNA');
  await tap('hud-fire');
  expect(shots()).toHaveLength(1);
});

it('a drawing library that does not work gives a message and a way out', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const skia = jest.requireActual<{ Skia: { PictureRecorder: unknown } }>('./helpers/fakeSkia').Skia;
  const real = skia.PictureRecorder;
  skia.PictureRecorder = () => {
    throw new Error('no native part');
  };
  await countdown({ place: 'private' });
  expect(words()).toContain('The match cannot be drawn');
  await press('open-menu');
  expect(has('match-menu')).toBe(true);
  skia.PictureRecorder = real;
});

describe('the end', () => {
  const line = (id: string, name: string, rank: number, kills: number) => ({
    playerId: id, name, color: '#fff', team: null, kills, deaths: 1 - kills, shots: 4, hits: 2, headshots: 0, bonusPoints: 25, bonusClaims: 1, score: kills * 100 + 25, rank,
  });
  const results = (winner: 'me' | 'anna'): MatchResults => ({
    endedAt: Date.now(), reason: 'host_ended', winnerIds: [winner], winnerTeam: null, teamScores: null, bonuses: true, teamPoints: null,
    standings: winner === 'me' ? [line('me', 'Me', 1, 1), line('anna', 'Anna', 2, 0)] : [line('anna', 'Anna', 1, 1), line('me', 'Me', 2, 0)],
  });

  it('the host ends the match, sees the results and brings everybody back', async () => {
    await match({ place: 'private' });
    await tap('hud-menu');
    await press('menu-end');
    await press('dialog-ok');
    expect(FakeSocket.last.requests).toContainEqual({ t: 'end' });
    await update({ phase: 'ended', phaseEndsAt: null, results: results('me') });
    expect(has('screen-results')).toBe(true);
    for (const text of ['You win!', 'Ended by the host', 'Victory · 1st of 2', 'Me You ', '125', '50%']) expect(words()).toContain(text);
    expect(vision.detecting).toBe(false);
    await wait(500);
    await update({});
    expect(sounds.filter((s) => s === 'victory' || s === 'defeat')).toEqual(['victory']);
    await press('results-lobby');
    expect(FakeSocket.last.requests).toContainEqual({ t: 'lobby' });
    expect(get('results-lobby').props.disabled).toBe(true);
    await update({ phase: 'lobby' });
    expect(has('screen-lobby')).toBe(true);
  });

  it('has room for long names in the table, on small phones too', async () => {
    await match({ place: 'private' });
    await update({ phase: 'ended', phaseEndsAt: null, results: results('me') });
    const style = (n: { props: Record<string, unknown> }): ViewStyle => StyleSheet.flatten(n.props.style as ViewStyle) ?? {};
    const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
    const row = tree.root.findAll((n) => n.props.testID === 'results-row' && typeof n.type === 'string')[0];
    const cells = row.children as Array<typeof row>;
    const host = (n: typeof row): typeof row => (typeof n.type === 'string' ? n : host(n.children[0] as typeof row));
    let taken = num(style(row).gap) * (cells.length - 1);
    for (const c of cells) taken += num(style(host(c)).width);
    // Everything around the row, up to the screen. Beside it there is nothing.
    for (let n = row.parent; n; n = n.parent) {
      if (typeof n.type !== 'string') continue;
      const s = { ...style(n), ...style({ props: { style: n.props.contentContainerStyle } }) };
      expect(s.flexDirection).not.toBe('row');
      taken += 2 * (num(s.paddingHorizontal) || num(s.padding)) + 2 * num(s.borderWidth);
    }
    expect(taken).toBeGreaterThan(200);
    // 16 letters need up to 140, "you" 30 more.
    for (const width of [568, 667]) expect(width - taken).toBeGreaterThan(180);
  });

  it('a guest waits for the host, whoever that is now; an open question is gone', async () => {
    await match({ place: 'private' }, null, 'anna');
    await run(() => void hardwareBack());
    await press('menu-leave');
    expect(has('dialog')).toBe(true);
    await update({ phase: 'ended', phaseEndsAt: null, results: results('anna') });
    expect([has('dialog'), has('results-lobby')]).toEqual([false, false]);
    expect(words()).toContain('Waiting for Anna to return to the lobby…');
    expect(sounds).toContain('defeat');
    // The host leaves: the server names another one.
    await update({ hostId: 'me', players: [me()] });
    expect(has('results-lobby')).toBe(true);
    let stays: boolean | null | undefined;
    await run(() => void (stays = hardwareBack()));
    expect([stays, words().includes('Leave the room?')]).toEqual([true, true]);
  });

  it('the host leaves during the match: the next host can end it', async () => {
    await match({ place: 'private' }, null, 'anna');
    await tap('hud-menu');
    expect(has('menu-end')).toBe(false);
    await update({ hostId: 'me' });
    expect(has('menu-end')).toBe(true);
  });
});

it('remembers sound off for the next start', async () => {
  await match({ place: 'private' });
  await tap('hud-menu');
  await press('menu-sound-off');
  await press('menu-resume');
  sounds.length = 0;
  await tap('hud-fire');
  await wait(200);
  expect([shots().length, sounds]).toEqual([1, []]);
  expect(JSON.parse(NeonTagStorage.getItem('neontag.settings') ?? '{}')).toMatchObject({ muted: true });
});
