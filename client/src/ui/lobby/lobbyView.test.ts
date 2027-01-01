import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../../shared/constants';
import type { PlayerState, RoomSnapshot } from '../../../../shared/protocol';
import { placeLabel } from '../format';
import { alikeNames, describePlayer, lookAlikeNote, mainButton, motionButton, oldScanQuestion, playerFacts, readyLine, scanAge, scanButton, scanLine, settingsFacts, settingsLine, stagePlayers } from './lobbyView';

const player = (id: string, over: Partial<PlayerState> = {}): PlayerState => ({
  id, name: id, color: '#00E5FF', team: null, connected: true, ready: false, health: 100, alive: true, respawnAt: null, protectedUntil: null, kills: 0, deaths: 0, shots: 0, hits: 0,
  headshots: 0, signature: [0], swatch: '#a63d30', protocol: 3, joinedAt: 0, bonusPoints: 0, bonusClaims: 0, shield: null, special: null, motion: 'ok', look: 0, ...over,
});
const room = (players: PlayerState[], over: Partial<RoomSnapshot> = {}): RoomSnapshot => ({
  code: 'Y5WK', hostId: players[0].id, phase: 'lobby', phaseEndsAt: null, settings: { ...DEFAULT_SETTINGS }, players, teamScores: null, teamPoints: null, results: null, serverNow: 0, ...over,
});
const PUBLIC = { settings: { ...DEFAULT_SETTINGS, place: 'public' as const } };
const o = { online: true, locked: false, small: false };

describe('stagePlayers', () => {
  it('what the stage shows of each player', () => {
    const r = room([player('Alice'), player('Bob', { ready: true, signature: null, motion: 'none', connected: false, look: undefined })]);
    const [a, b] = stagePlayers(r, 'Alice');
    expect(a).toMatchObject({ me: true, host: true, team: null, look: 0, scanned: true, ready: false, offline: false });
    expect(b).toMatchObject({ me: false, host: false, look: 1, scanned: false, ready: true, offline: true });
    expect(stagePlayers(room([player('A', { team: 1 })], { settings: { ...DEFAULT_SETTINGS, mode: 'teams' } }), 'A')[0].team).toBe(1);
  });

  it('in words for a screen reader: nothing is only in the picture', () => {
    const r = room([player('Alice'), player('Bob', { ready: true, signature: null, motion: 'none' }), player('Eli', { connected: false })], PUBLIC);
    const words = stagePlayers(r, 'Alice').map(describePlayer);
    expect(words).toEqual(['Alice, you, host', 'Bob, ready, scan needed, confirm by tap', 'Eli, offline']);
  });
});

describe('main button', () => {
  it('host: blocked alone, then Start with who is missing', () => {
    expect(mainButton(room([player('A')]), player('A'), o)).toMatchObject({ action: 'start', label: 'Start match', sub: 'Waiting for 1 more player', disabled: true });
    const r = room([player('A'), player('B', { ready: true }), player('C', { signature: null })]);
    expect(mainButton(r, r.players[0], o)).toMatchObject({ sub: '1 of 2 ready · 1 needs a scan', disabled: false, filled: true });
    expect(mainButton(r, r.players[0], { ...o, locked: true }).disabled).toBe(true);
    expect(mainButton(r, r.players[0], { ...o, online: false })).toMatchObject({ sub: 'Reconnecting…', disabled: true });
  });

  it('guest: ready and back; before the own scan the scan is the filled one', () => {
    const r = room([player('A'), player('B')]);
    expect(mainButton(r, r.players[1], o)).toMatchObject({ action: 'ready', label: 'I’m ready', sub: '0 of 1 ready', filled: true });
    const done = room([player('A'), player('B', { ready: true })]);
    expect(mainButton(done, done.players[1], o)).toMatchObject({ action: 'cancel', label: 'You are ready', sub: '1 of 1 ready · tap to cancel', filled: false });
    expect(mainButton(done, done.players[1], { ...o, small: true }).sub).toBe('1 of 1 · tap to cancel');
    const bare = room([player('A'), player('B', { signature: null })]);
    expect(mainButton(bare, bare.players[1], o)).toMatchObject({ disabled: false, filled: false });
  });
});

it('counts and lines', () => {
  const r = room([player('A', { signature: null }), player('B', { ready: true }), player('C', { signature: null })]);
  expect(readyLine(r)).toBe('1 of 2 ready');
  expect(scanLine(r.players)).toBe('2 need a scan');
  expect(scanLine([player('A')])).toBeNull();
  expect(settingsLine(DEFAULT_SETTINGS, true)).toEqual(['5 min', 'Free for all', placeLabel('private')]);
  expect(settingsLine(DEFAULT_SETTINGS, false)).toEqual(['Free for all', placeLabel('private')]);
  expect(settingsFacts(DEFAULT_SETTINGS).map((f) => f.label)).toEqual(['Match length', 'Mode', 'Place', 'Kill limit', 'Health', 'Respawn', 'Bonus targets']);
  expect(scanButton(true, false).label).toBe('Rescan outfit');
  expect(scanButton(false, true)).toEqual({ label: 'Scan outfit', sub: 'Not scanned' });
  expect(scanButton(false, true, true)).toEqual({ label: 'Outfit scan', sub: 'Old scan' });
  expect(motionButton('refused', false)).toEqual({ label: 'Motion off', sub: 'Confirmed by tap' });
});

it('the sheet of a player explains every word of the label', () => {
  const r = room([player('A'), player('B', { signature: null, connected: false, motion: 'none', protocol: 1 })], PUBLIC);
  expect(playerFacts(stagePlayers(r, 'A')[1]).map((f) => f.title)).toEqual(['Offline.', 'Scan needed.', 'Confirm by tap.', 'Update app.']);
  expect(playerFacts(stagePlayers(r, 'A')[0]).map((f) => f.title)).toEqual(['All set.']);
});

it('an old scan: how old it is, in words', () => {
  const now = 1_800_000_000_000;
  const hour = 3_600_000;
  expect(oldScanQuestion(now - 13 * hour, now)).toMatchObject({ title: 'Still wearing this?', text: expect.stringContaining('is 13 hours old.') });
  expect(oldScanQuestion(now - 72 * hour, now).text).toContain('is 3 days old.');
  // Not known (saved by an old version), or the clock was changed.
  expect(oldScanQuestion(0, now).text).toContain('is from an earlier day.');
  expect(oldScanQuestion(now + hour, now).text).toContain('is from an earlier day.');
});

it('the outfit button: how old the scan is, and a new scan where an older app made it', () => {
  const now = 1_800_000_000_000;
  const min = 60_000;
  expect([0, 5 * min, 119 * min, 49 * 60 * min].map((ago) => scanAge(now - ago, now))).toEqual(['just now', '5 min ago', '1 h ago', '2 days ago']);
  expect([scanAge(0, now), scanAge(now + min, now)]).toEqual([null, null]);
  expect(scanButton(true, false, false, { age: '5 min ago' })).toEqual({ label: 'Rescan outfit', sub: 'Scanned 5 min ago' });
  expect(scanButton(true, false, false, { better: true, age: '5 min ago' })).toEqual({ label: 'Scan again', sub: 'For better recognition' });
  expect(scanButton(false, false, false, { better: true }).label).toBe('Scan your outfit');
});

it('two players look alike: my own pair first, and each sheet says with whom', () => {
  const players = ['Anna', 'Bo', 'Cy', 'Dee', 'Eve'].map((name) => ({ id: name[0], name }));
  const pairs = [{ a: 'A', b: 'B' }, { a: 'C', b: 'D' }, { a: 'A', b: 'E' }];
  expect(lookAlikeNote([], players, 'A')).toBeNull();
  expect(lookAlikeNote(pairs, players, null)).toBe('Anna and Bo look alike. One of them could put on a jacket and scan again.');
  expect(lookAlikeNote(pairs, players, 'D')).toBe('You and Cy look alike. One of you could put on a jacket and scan again.');
  expect(lookAlikeNote(pairs, players, 'A')).toBe('You look like Bo and Eve. Put on a jacket and scan again.');
  // Somebody has just left.
  expect(lookAlikeNote([{ a: 'A', b: 'X' }], players, 'A')).toBeNull();
  expect(alikeNames(pairs, players, 'A')).toEqual(['Bo', 'Eve']);
  const [anna] = stagePlayers(room([player('Anna')]), 'B');
  expect(playerFacts(anna, ['Bo', 'Cy', 'Dee', 'Eve'])).toEqual([{ title: 'Looks like Bo, Cy and 2 others.', text: expect.stringContaining('jacket') }]);
});
