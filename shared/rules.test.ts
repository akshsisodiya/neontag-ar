import { describe, expect, it } from 'vitest';
import {
  DESCRIPTOR_LENGTH,
  MAX_NAME_LENGTH,
  PLAYER_COLORS,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  SETTINGS_OPTIONS,
  SHOT_BURST,
  WEAPONS,
  WEAPON_IDS,
  HIT_ZONES,
  BONUS_WEAPONS,
  type WeaponId,
  type HitZone,
} from './constants';
import type { PlayerState } from './protocol';
import {
  accuracy,
  balancedTeams,
  clampAnchor,
  computeDamage,
  computeResults,
  createShotBucket,
  defaultPlayerName,
  firstFreeColor,
  isAnyWeaponId,
  isBonusWeaponId,
  isHitZone,
  isValidRoomCode,
  isValidSettingsPatch,
  isValidSignature,
  isValidSwatch,
  isWeaponId,
  normalizeRoomCode,
  pickTeam,
  limitReached,
  playerScore,
  rankStandings,
  resetShotBucket,
  sanitizeName,
  takeShotToken,
  teamKillTotals,
  uniqueName,
  weaponDef,
} from './rules';

function player(over: Partial<PlayerState> & { id: string }): PlayerState {
  return {
    name: over.id,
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
    ...over,
  };
}

describe('sanitizeName', () => {
  it('keeps ordinary names', () => {
    expect(sanitizeName('Alex', 'Player 1')).toBe('Alex');
    expect(sanitizeName('Zoë 🚀', 'P')).toBe('Zoë 🚀');
  });

  it('trims and collapses whitespace (incl. tabs, newlines, NBSP, ideographic space)', () => {
    expect(sanitizeName('   Big    Bob  ', 'P')).toBe('Big Bob');
    expect(sanitizeName('John\nDoe\tX', 'P')).toBe('John Doe X');
    expect(sanitizeName('a\u00A0\u3000b', 'P')).toBe('a b');
  });

  it('strips control, zero-width, bidi and invisible filler characters', () => {
    expect(sanitizeName('B\u200Bo\u200Db\uFEFF', 'P')).toBe('Bob');
    expect(sanitizeName('\u202EEvil\u202C', 'P')).toBe('Evil');
    expect(sanitizeName('A\u0000\u0007\u007F\u009FB', 'P')).toBe('AB');
    expect(sanitizeName('\u3164\u115F\u2800', 'Player 3')).toBe('Player 3');
    expect(sanitizeName('x\uD800y', 'P')).toBe('xy'); // lone surrogate
  });

  it('limits stacked combining marks', () => {
    // 'q' has no precomposed accented forms, so NFC leaves the marks alone.
    const zalgo = 'q\u0301\u0302\u0303\u0304\u0305o';
    expect(sanitizeName(zalgo, 'P')).toBe('q\u0301\u0302o');
  });

  it('truncates to MAX_NAME_LENGTH code points without splitting surrogate pairs', () => {
    const long = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    expect(sanitizeName(long, 'P')).toBe(long.slice(0, MAX_NAME_LENGTH));
    const emoji = '😀'.repeat(20);
    const out = sanitizeName(emoji, 'P');
    expect(Array.from(out)).toHaveLength(MAX_NAME_LENGTH);
    expect(out).toBe('😀'.repeat(MAX_NAME_LENGTH));
  });

  it('does not leave a trailing space after truncation', () => {
    expect(sanitizeName('ABCDEFGHIJKLMNO PQRS', 'P')).toBe('ABCDEFGHIJKLMNO');
  });

  it('returns the fallback for empty or non-string input', () => {
    expect(sanitizeName('', 'Player 1')).toBe('Player 1');
    expect(sanitizeName('   \u200B ', 'Player 2')).toBe('Player 2');
    expect(sanitizeName(42, 'Player 3')).toBe('Player 3');
    expect(sanitizeName(null, 'Player 4')).toBe('Player 4');
    expect(sanitizeName(undefined, 'Player 5')).toBe('Player 5');
  });

  it('normalizes to NFC so equal-looking names compare equal', () => {
    expect(sanitizeName('e\u0301', 'P')).toBe('\u00E9');
  });
});

describe('uniqueName / defaultPlayerName', () => {
  it('appends " 2", " 3" to duplicates (case-insensitive)', () => {
    expect(uniqueName('Bob', [])).toBe('Bob');
    expect(uniqueName('Bob', ['bob'])).toBe('Bob 2');
    expect(uniqueName('Bob', ['Bob', 'Bob 2'])).toBe('Bob 3');
    expect(uniqueName('Bob', ['Alice'])).toBe('Bob');
  });

  it('shortens the base so the result fits MAX_NAME_LENGTH', () => {
    const base = 'ABCDEFGHIJKLMNOP'; // 16
    const out = uniqueName(base, [base]);
    expect(out).toBe('ABCDEFGHIJKLMN 2');
    expect(Array.from(out).length).toBeLessThanOrEqual(MAX_NAME_LENGTH);
  });

  it('picks the smallest free "Player N"', () => {
    expect(defaultPlayerName([])).toBe('Player 1');
    expect(defaultPlayerName(['Player 1', 'Alex'])).toBe('Player 2');
    expect(defaultPlayerName(['player 1', 'Player 2', 'Player 4'])).toBe('Player 3');
  });
});

describe('room codes', () => {
  it('normalizes case, strips non-alphabet characters and cuts to length', () => {
    expect(normalizeRoomCode(' abcd ')).toBe('ABCD');
    expect(normalizeRoomCode('ab-cd')).toBe('ABCD');
    expect(normalizeRoomCode('a b c d e f')).toBe('ABCD');
    expect(normalizeRoomCode('0O1I')).toBe(''); // ambiguous characters are not in the alphabet
    expect(normalizeRoomCode('x9y8')).toBe('X9Y8');
    expect(normalizeRoomCode(123 as unknown as string)).toBe('');
  });

  it('validates length and alphabet', () => {
    expect(isValidRoomCode('ABCD')).toBe(true);
    expect(isValidRoomCode('AB2Z')).toBe(true);
    expect(isValidRoomCode('ABC')).toBe(false);
    expect(isValidRoomCode('ABCDE')).toBe(false);
    expect(isValidRoomCode('abcd')).toBe(false);
    expect(isValidRoomCode('AB0D')).toBe(false);
    expect(isValidRoomCode('')).toBe(false);
  });

  it('accepts every alphabet character', () => {
    for (const ch of ROOM_CODE_ALPHABET) expect(isValidRoomCode(ch.repeat(ROOM_CODE_LENGTH))).toBe(true);
  });
});

describe('weapons & damage', () => {
  it('computeDamage matches the weapon table for every weapon and zone', () => {
    for (const w of WEAPON_IDS) for (const z of HIT_ZONES) expect(computeDamage(w, z)).toBe(WEAPONS[w].damage[z]);
    expect(computeDamage('blaster', 'head')).toBe(34);
    expect(computeDamage('rifle', 'torso')).toBe(10);
    expect(computeDamage('rail', 'limb')).toBe(35);
  });

  it('returns 0 for unknown weapons or zones', () => {
    expect(computeDamage('laser' as WeaponId, 'head')).toBe(0);
    expect(computeDamage('blaster', 'foot' as HitZone)).toBe(0);
    expect(computeDamage('toString' as WeaponId, 'head')).toBe(0);
  });

  it('type guards', () => {
    expect(isWeaponId('rail')).toBe(true);
    expect(isWeaponId('constructor')).toBe(false);
    expect(isWeaponId(1)).toBe(false);
    expect(isHitZone('limb')).toBe(true);
    expect(isHitZone('legs')).toBe(false);
  });

  it('accuracy', () => {
    expect(accuracy(0, 0)).toBe(0);
    expect(accuracy(10, 5)).toBe(0.5);
    expect(accuracy(4, 4)).toBe(1);
    expect(accuracy(4, 9)).toBe(1);
    expect(accuracy(-1, 1)).toBe(0);
    expect(accuracy(Number.NaN, 1)).toBe(0);
  });
});

describe('clampAnchor', () => {
  it('passes valid anchors through as a fresh object', () => {
    const a = { u: 0.25, v: -0.9, extra: 'x' };
    const out = clampAnchor(a);
    expect(out).toEqual({ u: 0.25, v: -0.9 });
    expect(out).not.toBe(a);
  });

  it('clamps to [-4, 4]', () => {
    expect(clampAnchor({ u: 10, v: -10 })).toEqual({ u: 4, v: -4 });
    expect(clampAnchor({ u: 4, v: -4 })).toEqual({ u: 4, v: -4 });
  });

  it('rejects non-finite or malformed anchors', () => {
    expect(clampAnchor({ u: Number.NaN, v: 0 })).toBeNull();
    expect(clampAnchor({ u: Infinity, v: 0 })).toBeNull();
    expect(clampAnchor({ u: '1', v: 0 })).toBeNull();
    expect(clampAnchor({ u: 1 })).toBeNull();
    expect(clampAnchor(null)).toBeNull();
    expect(clampAnchor(undefined)).toBeNull();
    expect(clampAnchor('0,0')).toBeNull();
  });
});

describe('isValidSignature / isValidSwatch', () => {
  const valid = Array.from({ length: DESCRIPTOR_LENGTH }, (_, i) => (i % 28) / 28);

  it('accepts DESCRIPTOR_LENGTH finite numbers in [0, 1]', () => {
    expect(isValidSignature(valid)).toBe(true);
    expect(isValidSignature(new Array(DESCRIPTOR_LENGTH).fill(0))).toBe(true);
    expect(isValidSignature(new Array(DESCRIPTOR_LENGTH).fill(1))).toBe(true);
  });

  it('rejects wrong length, out-of-range, non-finite, non-number and sparse arrays', () => {
    expect(isValidSignature(valid.slice(1))).toBe(false);
    expect(isValidSignature([...valid, 0])).toBe(false);
    expect(isValidSignature(valid.map((x, i) => (i === 3 ? 1.01 : x)))).toBe(false);
    expect(isValidSignature(valid.map((x, i) => (i === 3 ? -0.01 : x)))).toBe(false);
    expect(isValidSignature(valid.map((x, i) => (i === 3 ? Number.NaN : x)))).toBe(false);
    expect(isValidSignature(valid.map((x, i) => (i === 3 ? '0.5' : x)))).toBe(false);
    expect(isValidSignature(new Array(DESCRIPTOR_LENGTH))).toBe(false);
    expect(isValidSignature(null)).toBe(false);
    expect(isValidSignature({ length: DESCRIPTOR_LENGTH })).toBe(false);
  });

  it('swatch must be #RRGGBB', () => {
    expect(isValidSwatch('#00e5ff')).toBe(true);
    expect(isValidSwatch('#00E5FF')).toBe(true);
    expect(isValidSwatch('00E5FF')).toBe(false);
    expect(isValidSwatch('#0E5')).toBe(false);
    expect(isValidSwatch('#00E5FFAA')).toBe(false);
    expect(isValidSwatch('#GGGGGG')).toBe(false);
    expect(isValidSwatch(null)).toBe(false);
  });
});

describe('isValidSettingsPatch', () => {
  it('accepts every allowed value of every setting', () => {
    for (const [key, values] of Object.entries(SETTINGS_OPTIONS)) {
      for (const value of values as readonly unknown[]) expect(isValidSettingsPatch({ [key]: value })).toBe(true);
    }
    expect(isValidSettingsPatch({})).toBe(true);
    expect(isValidSettingsPatch({ mode: 'teams', durationSec: 600, killLimit: 0, maxHealth: 200, respawnSec: 12 })).toBe(true);
  });

  it('rejects unknown keys, disallowed values and non-objects', () => {
    expect(isValidSettingsPatch({ mode: 'ctf' })).toBe(false);
    expect(isValidSettingsPatch({ durationSec: 301 })).toBe(false);
    expect(isValidSettingsPatch({ durationSec: '300' })).toBe(false);
    expect(isValidSettingsPatch({ killLimit: -1 })).toBe(false);
    expect(isValidSettingsPatch({ gravity: 1 })).toBe(false);
    expect(isValidSettingsPatch({ toString: 1 })).toBe(false);
    expect(isValidSettingsPatch(JSON.parse('{"__proto__": {"mode": "ffa"}}'))).toBe(false);
    expect(isValidSettingsPatch(null)).toBe(false);
    expect(isValidSettingsPatch([])).toBe(false);
    expect(isValidSettingsPatch('mode=ffa')).toBe(false);
    expect(isValidSettingsPatch(new Date())).toBe(false);
  });
});

describe('colours and teams', () => {
  it('firstFreeColor picks the first unused palette entry', () => {
    expect(firstFreeColor([])).toBe(PLAYER_COLORS[0]);
    expect(firstFreeColor([PLAYER_COLORS[0]!])).toBe(PLAYER_COLORS[1]);
    expect(firstFreeColor([PLAYER_COLORS[1]!])).toBe(PLAYER_COLORS[0]);
    expect(firstFreeColor(PLAYER_COLORS.slice(0, 7))).toBe(PLAYER_COLORS[7]);
    expect(firstFreeColor(PLAYER_COLORS)).toBe(PLAYER_COLORS[0]);
  });

  it('pickTeam joins the smaller team, red on a tie', () => {
    expect(pickTeam([])).toBe(0);
    expect(pickTeam([0])).toBe(1);
    expect(pickTeam([0, 1])).toBe(0);
    expect(pickTeam([1, 1, 0])).toBe(0);
    expect(pickTeam([0, 0, 1])).toBe(1);
    expect(pickTeam([null, null])).toBe(0);
  });

  it('balancedTeams alternates', () => {
    expect(balancedTeams(0)).toEqual([]);
    expect(balancedTeams(5)).toEqual([0, 1, 0, 1, 0]);
  });
});

describe('rankStandings', () => {
  it('sorts by kills desc, deaths asc, hits desc, name asc', () => {
    const players = [
      player({ id: 'a', name: 'Cara', kills: 3, deaths: 1, hits: 10 }),
      player({ id: 'b', name: 'Bob', kills: 5, deaths: 2, hits: 4 }),
      player({ id: 'c', name: 'Abe', kills: 3, deaths: 0, hits: 2 }),
      player({ id: 'd', name: 'dan', kills: 3, deaths: 1, hits: 12 }),
      player({ id: 'e', name: 'Eve', kills: 0, deaths: 5, hits: 0 }),
    ];
    const s = rankStandings(players);
    expect(s.map((x) => x.playerId)).toEqual(['b', 'c', 'd', 'a', 'e']);
    expect(s.map((x) => x.rank)).toEqual([1, 2, 3, 4, 5]);
  });

  it('ties (same kills, deaths, hits) share a rank and the next rank is skipped', () => {
    const players = [
      player({ id: 'x', name: 'Zed', kills: 2, deaths: 1, hits: 5 }),
      player({ id: 'y', name: 'amy', kills: 2, deaths: 1, hits: 5 }),
      player({ id: 'z', name: 'Kim', kills: 1, deaths: 0, hits: 1 }),
      player({ id: 'w', name: 'Lou', kills: 1, deaths: 0, hits: 1 }),
      player({ id: 'v', name: 'Mo', kills: 0, deaths: 0, hits: 0 }),
    ];
    const s = rankStandings(players);
    expect(s.map((x) => x.name)).toEqual(['amy', 'Zed', 'Kim', 'Lou', 'Mo']);
    expect(s.map((x) => x.rank)).toEqual([1, 1, 3, 3, 5]);
  });

  it('copies the standing fields and does not mutate the input', () => {
    const input = [player({ id: 'p', name: 'P', color: '#FF2BD6', team: 1, kills: 1, deaths: 2, shots: 9, hits: 3, headshots: 1 })];
    const copy = structuredClone(input);
    const [s] = rankStandings(input);
    expect(s).toEqual({
      playerId: 'p',
      name: 'P',
      color: '#FF2BD6',
      team: 1,
      kills: 1,
      deaths: 2,
      shots: 9,
      hits: 3,
      headshots: 1,
      bonusPoints: 0,
      bonusClaims: 0,
      score: 100,
      rank: 1,
    });
    expect(input).toEqual(copy);
    expect(rankStandings([])).toEqual([]);
  });
});

describe('computeResults', () => {
  it('FFA: all rank-1 players with a kill win', () => {
    const r = computeResults(
      [player({ id: 'a', kills: 2, deaths: 1, hits: 3 }), player({ id: 'b', kills: 2, deaths: 1, hits: 3 }), player({ id: 'c', kills: 1 })],
      'ffa',
      'time',
      1234,
      null,
    );
    expect(r.winnerIds.sort()).toEqual(['a', 'b']);
    expect(r.winnerTeam).toBeNull();
    expect(r.teamScores).toBeNull();
    expect(r.reason).toBe('time');
    expect(r.endedAt).toBe(1234);
    expect(r.standings).toHaveLength(3);
  });

  it('FFA: nobody scored -> no winners', () => {
    const r = computeResults([player({ id: 'a' }), player({ id: 'b' })], 'ffa', 'host_ended', 1, null);
    expect(r.winnerIds).toEqual([]);
  });

  it('teams: higher score wins, draw -> null, winnerIds empty', () => {
    const ps = [player({ id: 'a', team: 0, kills: 3 }), player({ id: 'b', team: 1, kills: 1 })];
    expect(computeResults(ps, 'teams', 'kill_limit', 1, [3, 1])).toMatchObject({ winnerTeam: 0, teamScores: [3, 1], winnerIds: [] });
    expect(computeResults(ps, 'teams', 'time', 1, [2, 5]).winnerTeam).toBe(1);
    expect(computeResults(ps, 'teams', 'time', 1, [2, 2]).winnerTeam).toBeNull();
    // Without running scores they are derived from the players' kills.
    expect(computeResults(ps, 'teams', 'time', 1, null).teamScores).toEqual([3, 1]);
  });

  it('teamKillTotals sums kills per team', () => {
    expect(teamKillTotals([player({ id: 'a', team: 0, kills: 2 }), player({ id: 'b', team: 0, kills: 1 }), player({ id: 'c', team: 1, kills: 4 }), player({ id: 'd', kills: 9 })])).toEqual([3, 4]);
  });
});

describe('shot rate token bucket (ADR-0019)', () => {
  /** Deterministic pseudo-random numbers in [0, 1). */
  function lcg(seed: number): () => number {
    let x = seed >>> 0;
    return () => {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      return x / 2 ** 32;
    };
  }

  /** Feeds (weapon, time) arrivals through one bucket; returns the accepted ones. */
  function run(arrivals: ReadonlyArray<{ w: WeaponId; t: number }>): { w: WeaponId; t: number }[] {
    const b = createShotBucket();
    return arrivals.filter((a) => takeShotToken(b, a.w, a.t));
  }

  /** Sum of the fire intervals of the accepted shots (the "fire time" they used). */
  const fireTime = (shots: ReadonlyArray<{ w: WeaponId }>): number =>
    shots.reduce((sum, s) => sum + WEAPONS[s.w].fireIntervalMs, 0);

  it('starts full: SHOT_BURST shots at once, then one per fire interval', () => {
    expect(SHOT_BURST).toBeGreaterThanOrEqual(2);
    for (const w of WEAPON_IDS) {
      const iv = WEAPONS[w].fireIntervalMs;
      const b = createShotBucket();
      for (let i = 0; i < SHOT_BURST; i++) expect(takeShotToken(b, w, 1000)).toBe(true);
      expect(takeShotToken(b, w, 1000)).toBe(false);
      expect(takeShotToken(b, w, 1000 + iv - 1)).toBe(false);
      expect(takeShotToken(b, w, 1000 + iv)).toBe(true);
      expect(takeShotToken(b, w, 1000 + iv)).toBe(false);
      // Refills to the capacity, not beyond.
      expect(takeShotToken(b, w, 1_000_000)).toBe(true);
      for (let i = 1; i < SHOT_BURST; i++) expect(takeShotToken(b, w, 1_000_000)).toBe(true);
      expect(takeShotToken(b, w, 1_000_000)).toBe(false);
      resetShotBucket(b);
      expect(takeShotToken(b, w, 1_000_000)).toBe(true);
    }
  });

  it('accepts every shot fired at the nominal rate despite jitter and bunching on the way', () => {
    for (const w of WEAPON_IDS) {
      const iv = WEAPONS[w].fireIntervalMs;
      const maxDelay = (SHOT_BURST - 1) * iv; // jitter the bucket is meant to absorb (rifle: 220 ms)
      for (let seed = 1; seed <= 20; seed++) {
        const rnd = lcg(seed * 7919);
        const arrivals: { w: WeaponId; t: number }[] = [];
        let last = Number.NEGATIVE_INFINITY;
        for (let k = 0; k < 300; k++) {
          // Network delay varies in [0, maxDelay]; TCP keeps the order, so a late shot holds up the next ones.
          const t = Math.max(last, 5000 + k * iv + rnd() * maxDelay);
          last = t;
          arrivals.push({ w, t });
        }
        expect(run(arrivals)).toHaveLength(arrivals.length);
      }
    }
  });

  it('accepts a stalled connection delivering a burst of shots at once', () => {
    const iv = WEAPONS.rifle.fireIntervalMs;
    const arrivals: { w: WeaponId; t: number }[] = [];
    for (let k = 0; k < 10; k++) arrivals.push({ w: 'rifle', t: k * iv });
    // Shots 10..12 (fired at 1100, 1210, 1320) all arrive at 1320.
    for (let k = 10; k < 13; k++) arrivals.push({ w: 'rifle', t: 12 * iv });
    for (let k = 13; k < 30; k++) arrivals.push({ w: 'rifle', t: k * iv });
    expect(run(arrivals)).toHaveLength(arrivals.length);
  });

  it('caps sustained over-rate spam at the long-run rate plus the burst', () => {
    for (const w of WEAPON_IDS) {
      const iv = WEAPONS[w].fireIntervalMs;
      for (const step of [0, 1, 7, Math.floor(iv / 2), iv - 1]) {
        const duration = 20_000;
        const arrivals: { w: WeaponId; t: number }[] = [];
        // step 0 = three shots every millisecond.
        for (let t = 0; t <= duration; t += step || 1) {
          for (let i = 0; i < (step === 0 ? 3 : 1); i++) arrivals.push({ w, t });
        }
        const accepted = run(arrivals);
        expect(accepted.length).toBeLessThanOrEqual(Math.floor(duration / iv) + SHOT_BURST);
        expect(accepted.length).toBeGreaterThanOrEqual(Math.floor(duration / iv));
      }
    }
  });

  it('cannot be abused by switching weapons', () => {
    const rifle = WEAPONS.rifle.fireIntervalMs;
    const rail = WEAPONS.rail.fireIntervalMs;
    // Tokens banked with the fast rifle are worth proportionally fewer rail shots.
    const b = createShotBucket();
    expect(takeShotToken(b, 'rifle', 0)).toBe(true); // capped at SHOT_BURST rifle shots, one taken
    expect(takeShotToken(b, 'rail', 0)).toBe(false);
    expect(takeShotToken(b, 'rail', rail - (SHOT_BURST - 1) * rifle - 1)).toBe(false);
    expect(takeShotToken(b, 'rail', rail - (SHOT_BURST - 1) * rifle)).toBe(true);
    // A bank full of rail time is capped to SHOT_BURST rifle shots.
    const c = createShotBucket();
    expect(takeShotToken(c, 'rail', 0)).toBe(true);
    let n = 0;
    while (takeShotToken(c, 'rifle', 10 * rail) && n < 100) n++;
    expect(n).toBe(SHOT_BURST);

    // Spam that alternates / cycles weapons on every message.
    const patterns: WeaponId[][] = [
      ['rifle', 'rail'],
      ['rail', 'rifle'],
      ['blaster', 'rifle', 'rail'],
      ['rail', 'rail', 'rifle'],
      ['rifle', 'rifle', 'rifle', 'rail'],
    ];
    const duration = 30_000;
    for (const pattern of patterns) {
      for (const step of [1, 5, 55, 110, 300]) {
        const arrivals: { w: WeaponId; t: number }[] = [];
        let i = 0;
        for (let t = 0; t <= duration; t += step) arrivals.push({ w: pattern[i++ % pattern.length]!, t });
        const accepted = run(arrivals);
        // The fire time used never exceeds the elapsed time plus one full burst of the slowest weapon.
        expect(fireTime(accepted)).toBeLessThanOrEqual(duration + SHOT_BURST * rail);
        for (const w of WEAPON_IDS) {
          const count = accepted.filter((a) => a.w === w).length;
          expect(count).toBeLessThanOrEqual(Math.floor(duration / WEAPONS[w].fireIntervalMs) + SHOT_BURST);
        }
      }
    }
  });

  it('holds over random weapon / timing sequences', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const rnd = lcg(seed);
      const arrivals: { w: WeaponId; t: number }[] = [];
      let t = 0;
      for (let k = 0; k < 2000; k++) {
        t += Math.floor(rnd() * 60);
        arrivals.push({ w: WEAPON_IDS[Math.floor(rnd() * WEAPON_IDS.length)]!, t });
      }
      const accepted = run(arrivals);
      // Any window [t0, t1]: fire time of the shots accepted inside <= (t1 - t0) + SHOT_BURST * longest interval.
      for (let i = 0; i < accepted.length; i += 37) {
        for (let j = i; j < accepted.length; j += 53) {
          const inside = accepted.slice(i, j + 1);
          expect(fireTime(inside)).toBeLessThanOrEqual(accepted[j]!.t - accepted[i]!.t + SHOT_BURST * WEAPONS.rail.fireIntervalMs);
        }
      }
    }
  });

  it('rejects unknown weapons and bad clocks; a clock going backwards adds no tokens', () => {
    const b = createShotBucket();
    expect(takeShotToken(b, 'bazooka' as WeaponId, 0)).toBe(false);
    expect(takeShotToken(b, 'blaster', Number.NaN)).toBe(false);
    for (let i = 0; i < SHOT_BURST; i++) expect(takeShotToken(b, 'blaster', 10_000)).toBe(true);
    expect(takeShotToken(b, 'blaster', 5_000)).toBe(false);
    expect(takeShotToken(b, 'blaster', 5_000 + WEAPONS.blaster.fireIntervalMs - 1)).toBe(false);
    expect(takeShotToken(b, 'blaster', 5_000 + WEAPONS.blaster.fireIntervalMs)).toBe(true);
  });
});

describe('bonus weapons and score (ADR-0034)', () => {
  it('weapon ids and definitions', () => {
    expect(isBonusWeaponId('nova')).toBe(true);
    expect(isBonusWeaponId('rail')).toBe(false);
    expect(isAnyWeaponId('nova')).toBe(true);
    expect(isAnyWeaponId('blaster')).toBe(true);
    expect(isAnyWeaponId('toString')).toBe(false);
    expect(isAnyWeaponId(undefined)).toBe(false);
    expect(isWeaponId('nova')).toBe(false); // the regular list is unchanged
    expect(weaponDef('nova')).toBe(BONUS_WEAPONS.nova);
    for (const w of WEAPON_IDS) expect(weaponDef(w)).toBe(WEAPONS[w]);
    expect(BONUS_WEAPONS.nova).toMatchObject({ fireIntervalMs: 600, charges: 6, magazine: 6, reloadMs: 0, durationMs: 15_000, legacyAs: 'rail' });
    expect(isWeaponId(BONUS_WEAPONS.nova.legacyAs)).toBe(true);
  });

  it('computeDamage(nova)', () => {
    expect(computeDamage('nova', 'head')).toBe(100);
    expect(computeDamage('nova', 'torso')).toBe(70);
    expect(computeDamage('nova', 'limb')).toBe(45);
  });

  it('takeShotToken: nova uses its own 600 ms interval in the shared bank', () => {
    const b = createShotBucket();
    let t = 0;
    for (let i = 0; i < SHOT_BURST; i++) expect(takeShotToken(b, 'nova', t)).toBe(true);
    expect(takeShotToken(b, 'nova', t)).toBe(false);
    t += 599;
    expect(takeShotToken(b, 'nova', t)).toBe(false);
    t += 1;
    expect(takeShotToken(b, 'nova', t)).toBe(true);
  });

  it('takeShotToken: mixing nova with a regular weapon cannot raise the rate', () => {
    const b = createShotBucket();
    const cycle = ['nova', 'rifle', 'blaster', 'rail'] as const;
    let fireTime = 0;
    const duration = 20_000;
    for (let t = 0, k = 0; t <= duration; t += 7, k++) {
      const w = cycle[k % cycle.length]!;
      if (takeShotToken(b, w, t)) fireTime += weaponDef(w).fireIntervalMs;
    }
    expect(fireTime).toBeLessThanOrEqual(duration + SHOT_BURST * WEAPONS.rail.fireIntervalMs);
    // Rifle credit is not worth nova shots.
    const c = createShotBucket();
    for (let i = 0; i < SHOT_BURST; i++) expect(takeShotToken(c, 'rifle', 0)).toBe(true);
    expect(takeShotToken(c, 'nova', WEAPONS.rifle.fireIntervalMs)).toBe(false);
  });

  it('playerScore = 100 x kills + bonus points', () => {
    expect(playerScore({ kills: 3, bonusPoints: 50 })).toBe(350);
    expect(playerScore({ kills: 0, bonusPoints: 0 })).toBe(0);
  });

  it('rankStandings: by score; without bonus points the order is the same as by kills', () => {
    const ps = [
      player({ id: 'a', kills: 2, deaths: 3 }),
      player({ id: 'b', kills: 3, deaths: 5 }),
      player({ id: 'c', kills: 2, deaths: 1 }),
    ];
    expect(rankStandings(ps).map((s) => s.playerId)).toEqual(['b', 'c', 'a']);
    // 2 kills + 5 bonuses (325) beat 3 kills (300).
    const withBonus = [
      player({ id: 'a', kills: 3 }),
      player({ id: 'b', kills: 2, bonusPoints: 125, bonusClaims: 5 }),
    ];
    const st = rankStandings(withBonus);
    expect(st.map((s) => [s.playerId, s.score, s.rank])).toEqual([
      ['b', 325, 1],
      ['a', 300, 2],
    ]);
    expect(st[0]).toMatchObject({ bonusPoints: 125, bonusClaims: 5 });
  });

  it('rankStandings: equal score (any mix of kills and bonuses), deaths and hits share a rank', () => {
    const st = rankStandings([
      player({ id: 'a', kills: 1, bonusPoints: 0, hits: 4 }),
      player({ id: 'b', kills: 0, bonusPoints: 100, bonusClaims: 4, hits: 4 }),
      player({ id: 'c', kills: 0, bonusPoints: 100, hits: 5 }),
    ]);
    expect(st.map((s) => [s.playerId, s.rank])).toEqual([
      ['c', 1],
      ['a', 2],
      ['b', 2],
    ]);
  });

  it('limitReached: bonuses off = kill limit as before', () => {
    const s = { mode: 'ffa' as const, killLimit: 10, bonuses: false };
    expect(limitReached(s, { kills: 9, bonusPoints: 500, team: null }, null, null)).toBe(false);
    expect(limitReached(s, { kills: 10, bonusPoints: 0, team: null }, null, null)).toBe(true);
    const t = { mode: 'teams' as const, killLimit: 5, bonuses: false };
    expect(limitReached(t, { kills: 0, bonusPoints: 0, team: 1 }, null, [0, 5])).toBe(true);
    expect(limitReached(t, { kills: 0, bonusPoints: 0, team: 0 }, null, [0, 5])).toBe(false);
    expect(limitReached({ ...s, killLimit: 0 }, { kills: 99, bonusPoints: 0, team: null }, null, null)).toBe(false);
  });

  it('limitReached: bonuses on = score limit of killLimit x 100 (FFA score, team points)', () => {
    const s = { mode: 'ffa' as const, killLimit: 10, bonuses: true };
    expect(limitReached(s, { kills: 9, bonusPoints: 75, team: null }, null, null)).toBe(false);
    expect(limitReached(s, { kills: 9, bonusPoints: 100, team: null }, null, null)).toBe(true);
    expect(limitReached(s, { kills: 10, bonusPoints: 0, team: null }, null, null)).toBe(true);
    const t = { mode: 'teams' as const, killLimit: 5, bonuses: true };
    expect(limitReached(t, { kills: 0, bonusPoints: 0, team: 0 }, [499, 0], [9, 0])).toBe(false);
    expect(limitReached(t, { kills: 0, bonusPoints: 0, team: 0 }, [500, 0], [0, 0])).toBe(true);
    expect(limitReached(t, { kills: 0, bonusPoints: 0, team: null }, [900, 900], null)).toBe(false);
    expect(limitReached({ ...t, killLimit: 0 }, { kills: 0, bonusPoints: 0, team: 0 }, [9999, 0], null)).toBe(false);
  });

  it('computeResults with bonuses: score winners, team points decide the teams winner', () => {
    const ffa = computeResults(
      [player({ id: 'a', kills: 1 }), player({ id: 'b', kills: 0, bonusPoints: 125, bonusClaims: 5 })],
      'ffa',
      'time',
      1,
      null,
      null,
      true,
    );
    expect(ffa.winnerIds).toEqual(['b']);
    expect(ffa.bonuses).toBe(true);
    expect(ffa.teamPoints).toBeNull();
    // Only bonuses, no kills: still a winner (score > 0).
    const onlyBonus = computeResults([player({ id: 'a', bonusPoints: 25 }), player({ id: 'b' })], 'ffa', 'time', 1, null, null, true);
    expect(onlyBonus.winnerIds).toEqual(['a']);
    const nobody = computeResults([player({ id: 'a' }), player({ id: 'b' })], 'ffa', 'time', 1, null, null, true);
    expect(nobody.winnerIds).toEqual([]);

    const players = [
      player({ id: 'a', team: 0, kills: 3 }),
      player({ id: 'b', team: 1, kills: 2, bonusPoints: 150 }),
    ];
    const teams = computeResults(players, 'teams', 'time', 1, [3, 2], [300, 350], true);
    expect(teams.winnerTeam).toBe(1); // more points despite fewer kills
    expect(teams.teamScores).toEqual([3, 2]);
    expect(teams.teamPoints).toEqual([300, 350]);
    // Without a running total the points are computed from the players.
    expect(computeResults(players, 'teams', 'time', 1, null, null, true).teamPoints).toEqual([300, 350]);
    // Bonuses off: kills decide, no team points.
    const off = computeResults(players, 'teams', 'time', 1, [3, 2]);
    expect(off.winnerTeam).toBe(0);
    expect(off.teamPoints).toBeNull();
    expect(off.bonuses).toBe(false);
  });

  it('isValidSettingsPatch accepts the bonuses toggle (booleans only)', () => {
    expect(isValidSettingsPatch({ bonuses: false })).toBe(true);
    expect(isValidSettingsPatch({ bonuses: true, killLimit: 5 })).toBe(true);
    expect(isValidSettingsPatch({ bonuses: 'yes' })).toBe(false);
    expect(isValidSettingsPatch({ bonuses: 1 })).toBe(false);
    expect(SETTINGS_OPTIONS.bonuses).toEqual([true, false]);
  });
});
