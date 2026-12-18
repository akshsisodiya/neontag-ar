// Pure routing decisions (unit-tested): which screen belongs to which room phase (SPEC §7.2).

import type { Phase } from '../../../shared/protocol';
import type { Route } from '../types';

export function sameRoute(a: Route | null, b: Route | null): boolean {
  if (!a || !b || a.name !== b.name) return false;
  if (a.name === 'game' && b.name === 'game') return a.mode === b.mode;
  if (a.name === 'calibrate' && b.name === 'calibrate') return a.returnTo === b.returnTo;
  return true;
}

/** The screen a room phase normally shows. */
export function routeForPhase(phase: Phase): Route {
  switch (phase) {
    case 'lobby':
      return { name: 'lobby' };
    case 'countdown':
    case 'playing':
      return { name: 'game', mode: 'online' };
    case 'ended':
      return { name: 'results' };
  }
}

/**
 * Whether `route` is an acceptable screen for a player in a room in `phase` (no forced navigation):
 * the outfit scan and the last results may be opened from the lobby.
 */
export function routeFitsPhase(route: Route | null, phase: Phase): boolean {
  if (!route) return false;
  switch (phase) {
    case 'lobby':
      return route.name === 'lobby' || route.name === 'results' || (route.name === 'calibrate' && route.returnTo === 'lobby');
    case 'countdown':
    case 'playing':
      return route.name === 'game' && route.mode === 'online';
    case 'ended':
      return route.name === 'results';
  }
}

/**
 * Global phase following. Returns the route to navigate to, or null to stay.
 * - A phase change moves everyone to that phase's screen (a player scanning their outfit in the lobby stays put
 *   when the phase becomes 'lobby').
 * - A welcome (join / resume) moves the player to the phase's screen unless the current one already fits.
 */
export function phaseNavigation(prevPhase: Phase | null, phase: Phase | null, current: Route | null, welcome: boolean): Route | null {
  if (!phase) return null;
  const target = routeForPhase(phase);
  if (welcome) return routeFitsPhase(current, phase) ? null : target;
  if (prevPhase === phase) return null;
  if (sameRoute(current, target)) return null;
  if (phase === 'lobby' && current?.name === 'calibrate' && current.returnTo === 'lobby') return null;
  return target;
}
