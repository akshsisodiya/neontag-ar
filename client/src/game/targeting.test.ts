import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, TEAM_COLORS, WEAPONS } from '../../../shared/constants';
import type { PlayerState, RoomSnapshot } from '../../../shared/protocol';
import { buildBody } from '../ar/BodyModel';
import { uprightPose } from '../ar/test-helpers';
import { Viewport } from '../ar/Viewport';
import type { BodyShapes, TargetLabel } from '../types';
import {
  aimTolerancePx,
  buildShotClaim,
  clampAnchor,
  crosshairState,
  dummyLabel,
  identityCandidates,
  isShootable,
  pickAimedTarget,
  playerColor,
  playerForIdentity,
  playerLabel,
  relationTo,
  isLegacyClient,
  shieldLabel,
  specialLabel,
} from './targeting';
import { bonusDistance, bonusWinsAim } from './bonusTarget';

// 1000×1000 screen showing a 1000×1000 video: screen px = normalized × 1000.
const VIEW = new Viewport({ screenW: 1000, screenH: 1000, videoW: 1000, videoH: 1000, zoom: 1, mirror: false });

function body(cx: number, shoulderW = 0.2, shoulderY = 0.3): BodyShapes {
  const b = buildBody(uprightPose({ cx, shoulderY, shoulderW, torsoH: shoulderW * 1.25, thighH: shoulderW * 0.9 }), VIEW);
  if (!b) throw new Error('body expected');
  return b;
}

function player(id: string, over: Partial<PlayerState> = {}): PlayerState {
  return {
    id,
    name: id.toUpperCase(),
    color: '#FF2BD6',
    team: null,
    connected: true,
    ready: true,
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

function room(players: PlayerState[], mode: 'ffa' | 'teams' = 'ffa'): RoomSnapshot {
  return {
    code: 'ABCD',
    hostId: players[0]?.id ?? '',
    phase: 'playing',
    phaseEndsAt: 1_000_000,
    settings: { ...DEFAULT_SETTINGS, mode },
    players,
    teamScores: mode === 'teams' ? [0, 0] : null,
    results: null,
    teamPoints: null,
    serverNow: 0,
  };
}

describe('pickAimedTarget', () => {
  it('returns the body under the point with zone and anchor', () => {
    const bodies = [body(0.25), body(0.5)];
    const torso = { x: 500, y: 400 };
    const res = pickAimedTarget(bodies, torso, 10);
    expect(res?.index).toBe(1);
    expect(res?.hit.zone).toBe('torso');
    expect(res?.hit.distance).toBe(0);
    expect(res?.hit.anchor.u).toBeCloseTo(0, 5);
    expect(res?.hit.anchor.v).toBeCloseTo(0.5, 5);
    const head = pickAimedTarget(bodies, bodies[0].head.c, 10);
    expect(head).toMatchObject({ index: 0, hit: { zone: 'head' } });
  });

  it('uses the tolerance and picks the closest body', () => {
    const b = body(0.5);
    const p = { x: 800, y: 380 };
    const d = pickAimedTarget([b], p, 1000)?.hit.distance ?? -1;
    expect(d).toBeGreaterThan(5);
    expect(pickAimedTarget([b], p, d - 1)).toBeNull();
    expect(pickAimedTarget([b], p, d + 1)?.index).toBe(0);
    expect(pickAimedTarget([null, b, undefined], p, d + 1)?.index).toBe(1);
    // The closer of two bodies wins.
    const other = body(0.85, 0.1);
    expect(pickAimedTarget([b, other], p, 1000)?.index).toBe(1);
  });

  it('breaks inside-ties in favour of the larger (closer) person', () => {
    const far = body(0.5, 0.12, 0.33);
    const near = body(0.52, 0.3, 0.25);
    const p = { x: 505, y: 420 };
    expect(pickAimedTarget([far, near], p, 5)?.index).toBe(1);
    expect(pickAimedTarget([near, far], p, 5)?.index).toBe(0);
  });

  it('on an inside-tie, a higher layer (a drone drawn over a person) wins before size', () => {
    const far = body(0.5, 0.12, 0.33);
    const near = body(0.52, 0.3, 0.25);
    const p = { x: 505, y: 420 };
    // "far" is the smaller shape but drawn on top (layer 1): it takes the shot.
    expect(pickAimedTarget([far, near], p, 5, [1, 0])?.index).toBe(0);
    expect(pickAimedTarget([near, far], p, 5, [0, 1])?.index).toBe(1);
    // Same layer: size decides again. A strictly closer body still wins regardless of the layer.
    expect(pickAimedTarget([far, near], p, 5, [1, 1])?.index).toBe(1);
    const off = { x: 800, y: 380 };
    const b = body(0.5);
    const other = body(0.85, 0.1);
    expect(pickAimedTarget([b, other], off, 1000, [1, 0])?.index).toBe(1);
  });

  it('somebody at whom a shot counts comes before a nearer one at whom it does not, within the tolerance', () => {
    const near = body(0.5);
    const named = body(0.85, 0.1);
    const p = near.torso[0];
    expect(pickAimedTarget([near, named], p, 1000, [0, 0], [false, true])?.index).toBe(1);
    expect(pickAimedTarget([named, near], p, 1000, [0, 0], [true, false])?.index).toBe(0);
    expect(pickAimedTarget([near, named], p, 1000, [0, 0], [true, true])?.index).toBe(0);
    expect(pickAimedTarget([near, named], p, 1, [0, 0], [false, true])?.index).toBe(0);
  });

  it('computes the aim-assist tolerance from the weapon and the short screen side', () => {
    expect(aimTolerancePx('blaster', 390, 844)).toBeCloseTo(WEAPONS.blaster.aimAssist * 390);
    expect(aimTolerancePx('rail', 844, 390)).toBeCloseTo(WEAPONS.rail.aimAssist * 390);
  });
});

describe('labels and relations', () => {
  it('lists every other player as an identity candidate', () => {
    const r = room([player('me'), player('bob', { alive: false, signature: [1] }), player('cara', { connected: false })]);
    expect(identityCandidates(r, 'me')).toEqual([
      { playerId: 'bob', signature: [1], outfit: null },
      { playerId: 'cara', signature: null, outfit: null, away: true },
    ]);
    const teams = room([player('me', { team: 0 }), player('bob', { team: 0 }), player('cara', { team: 1 })]);
    expect(identityCandidates(teams, 'me').map((c) => c.ally === true)).toEqual([false, false]);
    teams.settings.mode = 'teams';
    expect(identityCandidates(teams, 'me').map((c) => c.ally === true)).toEqual([true, false]);
    expect(identityCandidates(null, 'me')).toEqual([]);
  });

  it('derives enemy / ally and colours from the game mode and teams', () => {
    const me = player('me', { team: 0 });
    const mate = player('mate', { team: 0, color: '#B6FF00' });
    const foe = player('foe', { team: 1 });
    expect(relationTo(me, mate, 'teams')).toBe('ally');
    expect(relationTo(me, foe, 'teams')).toBe('enemy');
    expect(relationTo(me, mate, 'ffa')).toBe('enemy');
    expect(relationTo(null, mate, 'teams')).toBe('enemy');
    expect(playerColor(mate, 'teams')).toBe(TEAM_COLORS[0]);
    expect(playerColor(mate, 'ffa')).toBe('#B6FF00');
  });

  it('builds player labels with protection and respawn countdown from the server clock', () => {
    const me = player('me');
    const bob = player('bob', { health: 40, protectedUntil: 5000 });
    const r = room([me, bob]);
    const l = playerLabel(bob, r, me, 0.8, 4000);
    expect(l).toEqual({
      playerId: 'bob',
      name: 'BOB',
      color: '#FF2BD6',
      health: 40,
      maxHealth: 100,
      alive: true,
      protected: true,
      respawnInMs: null,
      relation: 'enemy',
      confidence: 0.8,
      sure: true,
      shield: null,
      special: null,
    });
    expect(isShootable(playerLabel(bob, r, me, 0.4, 4000, undefined, false))).toBe(true);
    expect(playerLabel(bob, r, me, 0.8, 6000).protected).toBe(false);
    const dead = player('bob', { health: 0, alive: false, respawnAt: 9000, protectedUntil: 5000 });
    const ld = playerLabel(dead, r, me, 1, 6500);
    expect(ld).toMatchObject({ alive: false, protected: false, respawnInMs: 2500, health: 0 });
    // Reuses the output object.
    const out = playerLabel(bob, r, me, 1, 0);
    expect(playerLabel(dead, r, me, 1, 0, out)).toBe(out);
  });

  it('builds dummy labels', () => {
    const d = { playerId: 'dummy-3', name: 'DUMMY 1', color: '#FFB300', health: 30, maxHealth: 100, alive: false, respawnAt: 2000 };
    expect(dummyLabel(d, 1500)).toMatchObject({ relation: 'dummy', confidence: 1, respawnInMs: 500, protected: false, alive: false });
  });

  it('finds the player behind an identity, never me', () => {
    const r = room([player('me'), player('bob')]);
    expect(playerForIdentity('bob', 'me', r)?.id).toBe('bob');
    expect(playerForIdentity('me', 'me', r)).toBeNull();
    expect(playerForIdentity('ghost', 'me', r)).toBeNull();
    expect(playerForIdentity(null, 'me', r)).toBeNull();
    expect(playerForIdentity('bob', 'me', null)).toBeNull();
  });
});

describe('crosshair and shot claims', () => {
  const base: TargetLabel = {
    playerId: 'bob',
    name: 'BOB',
    color: '#FF2BD6',
    health: 100,
    maxHealth: 100,
    alive: true,
    protected: false,
    respawnInMs: null,
    relation: 'enemy',
    confidence: 0.7,
  };

  it('maps the aimed label to a crosshair state', () => {
    expect(crosshairState(false, base)).toBe('idle');
    expect(crosshairState(true, null)).toBe('unknown');
    expect(crosshairState(true, base)).toBe('enemy');
    expect(crosshairState(true, { ...base, relation: 'dummy' })).toBe('enemy');
    expect(crosshairState(true, { ...base, relation: 'ally' })).toBe('ally');
    expect(crosshairState(true, { ...base, protected: true })).toBe('blocked');
    expect(crosshairState(true, { ...base, alive: false })).toBe('blocked');
  });

  it('claims only identified, alive enemies or dummies (protected ones included)', () => {
    const b = body(0.5);
    const aim = pickAimedTarget([b], { x: 500, y: 400 }, 10);
    expect(buildShotClaim(aim, base)).toEqual({ targetId: 'bob', zone: 'torso', anchor: aim?.hit.anchor });
    expect(buildShotClaim(aim, { ...base, protected: true })?.targetId).toBe('bob');
    expect(buildShotClaim(aim, { ...base, relation: 'dummy', playerId: 'dummy-1' })?.targetId).toBe('dummy-1');
    expect(buildShotClaim(aim, { ...base, relation: 'ally' })).toBeNull();
    expect(buildShotClaim(aim, { ...base, alive: false })).toBeNull();
    expect(buildShotClaim(aim, { ...base, confidence: 0 })).toBeNull();
    expect(buildShotClaim(aim, null)).toBeNull();
    expect(buildShotClaim(null, base)).toBeNull();
    expect(isShootable(base)).toBe(true);
  });

  it('clamps claim anchors to the server range', () => {
    expect(clampAnchor({ u: -7, v: 0.5 })).toEqual({ u: -4, v: 0.5 });
    expect(clampAnchor({ u: Infinity, v: 0 })).toBeNull();
  });
});

describe('bonus targets in aiming and labels (ADR-0034)', () => {
  it('a person beats the bonus target on an inside-tie (drones keep their layer rule)', () => {
    const b = body(0.5);
    const centre = { x: 500, y: b.torso[0].y + 30 };
    const tol = aimTolerancePx('blaster', 1000, 1000);
    const aim = pickAimedTarget([b], centre, tol);
    expect(aim?.hit.distance).toBe(0);
    // The bonus target is right on the crosshair too: the person still wins.
    const d = bonusDistance(centre.x, centre.y, 80, centre.x, centre.y);
    expect(d).toBe(0);
    expect(bonusWinsAim(d, tol, aim!.hit.distance)).toBe(false);
    // Nobody under the crosshair: the bonus target gets it.
    expect(bonusWinsAim(d, tol, null)).toBe(true);
    // A drone (layer 1) still wins its inside-tie over a person as before.
    const drone = body(0.5, 0.1);
    const both = pickAimedTarget([b, drone], centre, tol, [0, 1]);
    expect(both?.index).toBe(1);
  });

  it('labels a shield and a bonus weapon while they last; flags old clients', () => {
    const p = player('bob', { shield: { hp: 25, max: 50, until: 10_000 }, special: { weapon: 'nova', until: 12_000, charges: 3 } });
    expect(shieldLabel(p, 5_000, null)).toEqual({ frac: 0.5, timeFrac: 0.5 });
    expect(shieldLabel(p, 10_000, null)).toBeNull();
    expect(shieldLabel({ ...p, alive: false }, 5_000, null)).toBeNull();
    const out = { frac: 0, timeFrac: 0 };
    expect(shieldLabel(p, 5_000, out)).toBe(out);
    expect(specialLabel(p, 5_000)).toBe('nova');
    expect(specialLabel(p, 12_001)).toBeNull();
    expect(specialLabel({ ...p, special: { weapon: 'nova', until: 12_000, charges: 0 } }, 5_000)).toBeNull();
    const r = room([player('me'), p]);
    const l = playerLabel(p, r, player('me'), 1, 5_000);
    expect(l.shield).toEqual({ frac: 0.5, timeFrac: 0.5 });
    expect(l.special).toBe('nova');
    expect(isLegacyClient(player('old', { protocol: 1 }))).toBe(true);
    expect(isLegacyClient(player('new', { protocol: 2 }))).toBe(false);
    expect(aimTolerancePx('nova', 1000, 500)).toBeCloseTo(0.028 * 500);
  });
});
