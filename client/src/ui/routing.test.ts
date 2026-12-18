import { describe, expect, it } from 'vitest';
import type { Route } from '../types';
import { phaseNavigation, routeFitsPhase, routeForPhase, sameRoute } from './routing';

const home: Route = { name: 'home' };
const lobby: Route = { name: 'lobby' };
const results: Route = { name: 'results' };
const online: Route = { name: 'game', mode: 'online' };
const practice: Route = { name: 'game', mode: 'practice' };
const scanLobby: Route = { name: 'calibrate', returnTo: 'lobby' };
const scanHome: Route = { name: 'calibrate', returnTo: 'home' };

describe('routing', () => {
  it('compares routes including their parameters', () => {
    expect(sameRoute(lobby, { name: 'lobby' })).toBe(true);
    expect(sameRoute(online, practice)).toBe(false);
    expect(sameRoute(scanLobby, scanHome)).toBe(false);
    expect(sameRoute(null, lobby)).toBe(false);
  });

  it('maps phases to screens', () => {
    expect(routeForPhase('lobby')).toEqual(lobby);
    expect(routeForPhase('countdown')).toEqual(online);
    expect(routeForPhase('playing')).toEqual(online);
    expect(routeForPhase('ended')).toEqual(results);
  });

  it('knows which screens fit a phase', () => {
    expect(routeFitsPhase(scanLobby, 'lobby')).toBe(true);
    expect(routeFitsPhase(results, 'lobby')).toBe(true);
    expect(routeFitsPhase(home, 'lobby')).toBe(false);
    expect(routeFitsPhase(practice, 'playing')).toBe(false);
    expect(routeFitsPhase(online, 'countdown')).toBe(true);
    expect(routeFitsPhase(lobby, 'ended')).toBe(false);
  });

  it('follows phase changes', () => {
    expect(phaseNavigation('lobby', 'countdown', lobby, false)).toEqual(online);
    expect(phaseNavigation('lobby', 'countdown', scanLobby, false)).toEqual(online);
    expect(phaseNavigation('countdown', 'playing', online, false)).toBeNull();
    expect(phaseNavigation('playing', 'ended', online, false)).toEqual(results);
    expect(phaseNavigation('ended', 'lobby', results, false)).toEqual(lobby);
    expect(phaseNavigation('ended', 'lobby', scanLobby, false)).toBeNull();
    // Same phase (any snapshot): never navigates, so the outfit scan / last results stay open.
    expect(phaseNavigation('lobby', 'lobby', scanLobby, false)).toBeNull();
    expect(phaseNavigation('lobby', 'lobby', results, false)).toBeNull();
    expect(phaseNavigation('lobby', null, lobby, false)).toBeNull();
  });

  it('places a player after welcome (join / resume)', () => {
    expect(phaseNavigation(null, 'lobby', home, true)).toEqual(lobby);
    expect(phaseNavigation(null, 'playing', home, true)).toEqual(online);
    expect(phaseNavigation('playing', 'playing', online, true)).toBeNull();
    expect(phaseNavigation('lobby', 'lobby', scanLobby, true)).toBeNull();
    expect(phaseNavigation(null, 'ended', home, true)).toEqual(results);
    expect(phaseNavigation('lobby', 'playing', scanLobby, true)).toEqual(online);
  });
});
