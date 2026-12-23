// Test-only: a sprite store with the shipped manifests and stand-in images, and a plain HUD state.

import type { AnyWeaponId } from '../../../shared/constants';
import type { HudRenderState } from '../types';
import { GfxStore } from './gfx';
import type { GfxImage } from './gfx';

export const ANY_IDS: readonly AnyWeaponId[] = ['blaster', 'rifle', 'rail', 'nova'];

export async function loadedStore(): Promise<GfxStore> {
  const store = new GfxStore(undefined, undefined, async () => ({ width: 8, height: 8 }) as GfxImage);
  await store.load();
  return store;
}

export function hudState(patch: Partial<HudRenderState> = {}): HudRenderState {
  return { crosshair: 'idle', weapon: 'blaster', zoom: 1, reloading: null, switching: null, lowHealth: 0, dead: false, protected: false, showSkeleton: false, showWeapon: true, ...patch };
}
