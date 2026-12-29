import { matchRule } from './screens/LobbyScreen';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, ROOM_CODE_ALPHABET } from '../../../shared/constants';
import type { MatchResults, PlayerState, RoomSnapshot } from '../../../shared/protocol';
import { normalizeRoomCode } from '../../../shared/rules';
import { friendlyError, leftMessage } from './errors';
import {
  ordinal,
  accuracyLabel,
  didIWin,
  durationLabel,
  inviteUrl,
  confirmedByTapOnly,
  killLimitLabel,
  outfitScanMatters,
  settingsSummary,
  startBlockReason,
  unscannedWarning,
  withPendingSettings,
  type PendingSettings,
  winnerBanner,
  endReasonLabel,
} from './format';
import { isIosDevice } from './install';
import { qrGeometry } from './qr';

function player(id: string, extra: Partial<PlayerState> = {}): PlayerState {
  return {
    id,
    name: id,
    color: '#00E5FF',
    team: null,
    connected: true,
    ready: false,
    health: 100,
    alive: true,
    respawnAt: null,
    protectedUntil: null,
    kills: 0,
    deaths: 0,
    shots: 0,
    hits: 0,
    headshots: 0,
    signature: null,
    swatch: null,
    joinedAt: 0,
    protocol: 2,
    motion: 'none',
    bonusPoints: 0,
    bonusClaims: 0,
    shield: null,
    special: null,
    ...extra,
  };
}

function room(players: PlayerState[], extra: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return {
    code: 'ABCD',
    hostId: players[0]?.id ?? '',
    phase: 'lobby',
    phaseEndsAt: null,
    settings: { ...DEFAULT_SETTINGS },
    players,
    teamScores: null,
    results: null,
    teamPoints: null,
    serverNow: 0,
    ...extra,
  };
}

function results(extra: Partial<MatchResults>): MatchResults {
  return { endedAt: 0, reason: 'time', winnerIds: [], winnerTeam: null, teamScores: null, bonuses: false, teamPoints: null, standings: [], ...extra };
}

describe('labels', () => {
  it('formats settings', () => {
    expect(durationLabel(120)).toBe('2 min');
    expect(durationLabel(90)).toBe('1:30');
    expect(killLimitLabel(0)).toBe('No limit');
    expect(killLimitLabel(10)).toBe('10 kills');
    expect(settingsSummary(DEFAULT_SETTINGS)).toEqual(['Public place', 'Free for all', '1000 points', '100 HP', '5s respawn', 'Bonus targets']);
    expect(settingsSummary({ ...DEFAULT_SETTINGS, bonuses: false })).toEqual(['Public place', 'Free for all', '10 kills', '100 HP', '5s respawn', 'No bonuses']);
    expect(settingsSummary({ ...DEFAULT_SETTINGS, killLimit: 0, place: 'private' }).slice(0, 3)).toEqual(['Only players here', 'Free for all', 'No limit']);
  });

  it('says who is confirmed by tap only: never before it is known, never in a private place (ADR-0044)', () => {
    const room = (place: 'public' | 'private', results: unknown = null) => ({ settings: { ...DEFAULT_SETTINGS, place }, results, hostId: 'host' }) as unknown as RoomSnapshot;
    const current = { protocol: 3, motion: 'none' as const };
    expect(confirmedByTapOnly(player('a', { ...current, ready: false }), room('public'))).toBe(false);
    expect(confirmedByTapOnly(player('a', { ...current, ready: true }), room('public'))).toBe(true);
    expect(confirmedByTapOnly(player('a', { ...current, ready: true, motion: 'ok' }), room('public'))).toBe(false);
    expect(confirmedByTapOnly(player('a', { ...current, ready: true }), room('private'))).toBe(false);
    expect(confirmedByTapOnly(player('a', { ...current, ready: false }), room('public', {}))).toBe(true);
    expect(confirmedByTapOnly(player('a', { ...current, ready: false, protocol: 2 }), room('public'))).toBe(true);
    // The host has no Ready button: known after a moment in the lobby.
    expect(confirmedByTapOnly(player('host', { ...current, ready: false }), room('public'), false)).toBe(false);
    expect(confirmedByTapOnly(player('host', { ...current, ready: false }), room('public'), true)).toBe(true);
    expect(confirmedByTapOnly(player('host', { ...current, ready: false, motion: 'ok' }), room('public'), true)).toBe(false);
  });

  it('names the end reason (score limit with bonus targets, ADR-0034)', () => {
    expect(endReasonLabel('kill_limit')).toBe('Kill limit reached');
    expect(endReasonLabel('kill_limit', true)).toBe('Score limit reached');
    expect(endReasonLabel('time', true)).toBe('Time is up');
  });

  it('writes the lobby rule note', () => {
    expect(matchRule({ ...DEFAULT_SETTINGS, bonuses: false }, false)).toBe('First to 10 kills or best after 5 min.');
    const on = matchRule(DEFAULT_SETTINGS, false);
    expect(on).toContain('First to 1000 points (100 per kill, 25 per bonus) or best after 5 min.');
    expect(on).toContain('trailing players find them slightly more often');
    expect(matchRule({ ...DEFAULT_SETTINGS, mode: 'teams' }, true)).toContain('1000 points (team total)');
    expect(matchRule({ ...DEFAULT_SETTINGS, killLimit: 0, bonuses: false }, false)).toBe('Time limit only: 5 min.');
  });

  it('builds invite links', () => {
    expect(inviteUrl('https://192.168.1.4:8787', 'ABCD')).toBe('https://192.168.1.4:8787/?room=ABCD');
    expect(inviteUrl('http://localhost:5173/', 'XY23')).toBe('http://localhost:5173/?room=XY23');
  });

  it('formats accuracy', () => {
    expect(accuracyLabel(0, 0)).toBe('—');
    expect(accuracyLabel(3, 1)).toBe('33%');
  });

  it('has friendly error and left texts', () => {
    expect(friendlyError('ROOM_NOT_FOUND')).toBe('No room with that code');
    expect(friendlyError('ROOM_FULL')).toContain('full');
    expect(leftMessage('kicked', 'ABCD')).toEqual({ text: 'The host removed you from room ABCD', kind: 'error' });
    expect(leftMessage('left', null).kind).toBe('info');
    expect(leftMessage('restarted', 'ABCD').text).toBe('The server was updated and room ABCD has ended. Please create a new room');
  });
});

describe('pending host taps', () => {
  it('keeps the newest tap over older snapshots until a snapshot confirms it', () => {
    const pending: PendingSettings = { durationSec: { value: 600, until: 2000 } };
    // The snapshot for an earlier tap (3 min) arrives first: the picker keeps showing 10 min.
    expect(withPendingSettings({ ...DEFAULT_SETTINGS, durationSec: 180 }, pending, 1000).durationSec).toBe(600);
    expect(pending.durationSec).toBeDefined();
    // The snapshot for 10 min confirms the tap.
    expect(withPendingSettings({ ...DEFAULT_SETTINGS, durationSec: 600 }, pending, 1100).durationSec).toBe(600);
    expect(pending).toEqual({});
  });

  it('drops a tap the server never confirmed once it expires (refused or ignored)', () => {
    const pending: PendingSettings = { durationSec: { value: 600, until: 2000 }, killLimit: { value: 0, until: 5000 } };
    const shown = withPendingSettings(DEFAULT_SETTINGS, pending, 2000);
    expect(shown.durationSec).toBe(DEFAULT_SETTINGS.durationSec);
    expect(shown.killLimit).toBe(0);
    expect(Object.keys(pending)).toEqual(['killLimit']);
    expect(DEFAULT_SETTINGS.killLimit).toBe(10); // the snapshot itself is not modified
  });
});

describe('lobby rules', () => {
  it('needs two connected players to start', () => {
    expect(startBlockReason(room([player('a')]))).toBe('Waiting for 1 more player');
    expect(startBlockReason(room([player('a'), player('b', { connected: false })]))).toBe('Waiting for 1 more player');
    expect(startBlockReason(room([player('a'), player('b')]))).toBeNull();
    expect(startBlockReason(room([player('a'), player('b')], { phase: 'playing' }))).toBe('Match in progress');
  });

  it('warns about unscanned outfits as soon as there is an opponent', () => {
    expect(unscannedWarning([player('a')])).toBeNull();
    expect(unscannedWarning([player('a'), player('b')])).toMatch(/^2 of 2 players/);
    const sig = new Array<number>(56).fill(0);
    expect(unscannedWarning([player('a', { signature: sig }), player('b', { signature: sig }), player('c', { signature: sig })])).toBeNull();
    expect(unscannedWarning([player('a'), player('b', { signature: sig }), player('c')])).toMatch(/^2 of 3 players/);
    expect(unscannedWarning([player('a'), player('b')], 'public')).toContain('guess and ask');
  });

  it('outfit scans matter from 2 players on', () => {
    expect(outfitScanMatters(1)).toBe(false);
    expect(outfitScanMatters(2)).toBe(true);
    expect(outfitScanMatters(3)).toBe(true);
    expect(outfitScanMatters(8)).toBe(true);
  });
});

describe('winner banner', () => {
  const nameOf = (id: string) => id.toUpperCase();

  it('FFA: you / someone else / shared / nobody', () => {
    expect(winnerBanner(results({ winnerIds: ['me'] }), 'me', null, nameOf)).toMatchObject({ title: 'You win!', tone: 'win' });
    expect(winnerBanner(results({ winnerIds: ['bob'] }), 'me', null, nameOf)).toMatchObject({ title: 'BOB wins', tone: 'lose' });
    expect(winnerBanner(results({ winnerIds: ['bob', 'me'] }), 'me', null, nameOf)).toMatchObject({ title: 'Shared victory!', tone: 'win' });
    expect(winnerBanner(results({ winnerIds: ['bob', 'ann'] }), 'me', null, nameOf)).toMatchObject({ title: 'Draw', tone: 'draw' });
    expect(winnerBanner(results({ winnerIds: [] }), 'me', null, nameOf)).toMatchObject({ title: 'No winner', tone: 'draw' });
    expect(didIWin(results({ winnerIds: ['me'] }), 'me', null)).toBe(true);
  });

  it('teams: your team / other team / draw', () => {
    const t = { teamScores: [5, 3] as [number, number] };
    expect(winnerBanner(results({ ...t, winnerTeam: 0 }), 'me', 0, nameOf)).toMatchObject({ title: 'Your team wins!', tone: 'win' });
    expect(winnerBanner(results({ ...t, winnerTeam: 1 }), 'me', 0, nameOf)).toMatchObject({ title: 'Blue team wins', tone: 'lose' });
    expect(winnerBanner(results({ ...t, winnerTeam: null }), 'me', 0, nameOf)).toMatchObject({ title: 'Draw', tone: 'draw' });
    expect(didIWin(results({ ...t, winnerTeam: 1 }), 'me', 1)).toBe(true);
    expect(didIWin(results({ ...t, winnerTeam: 1 }), 'me', 0)).toBe(false);
  });
});

describe('qr', () => {
  it('encodes invite links into a square module grid', () => {
    const g = qrGeometry('https://192.168.1.20:8787/?room=ABCD');
    expect(g.size).toBeGreaterThanOrEqual(21 + 4);
    expect(g.d.startsWith('M')).toBe(true);
    // Finder pattern: the top-left corner module (inside the 2-module quiet zone) is dark.
    expect(g.d.startsWith('M2 2h7')).toBe(true);
  });
});

describe('platform detection', () => {
  it('detects iOS incl. iPadOS desktop mode', () => {
    expect(isIosDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', 5)).toBe(true);
    expect(isIosDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe(true);
    expect(isIosDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe(false);
    expect(isIosDevice('Mozilla/5.0 (Linux; Android 14)', 5)).toBe(false);
  });
});

describe('room code input normalization (shared rules)', () => {
  it('keeps only the unambiguous alphabet, uppercase, 4 chars', () => {
    expect(normalizeRoomCode('ab-c d9x')).toBe('ABCD');
    expect(normalizeRoomCode('o0i1lk')).toBe('LK');
    for (const ch of normalizeRoomCode('zzzz')) expect(ROOM_CODE_ALPHABET).toContain(ch);
  });
});

describe('ordinal', () => {
  it('writes places the English way', () => {
    expect([1, 2, 3, 4, 8, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '8th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th']);
  });
});
