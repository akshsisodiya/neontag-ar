// The weapon pictures of the HUD weapon panel (#64): simplified side views painted by assets/blender/hud_pictures.py, one
// <weapon>.webp each, collected by file name. A weapon without a picture simply shows none.

import type { AnyWeaponId } from '../../../shared/constants';

const urls = new Map<string, string>();
for (const [path, url] of Object.entries(import.meta.glob<string>('../assets/hud/*.webp', { eager: true, query: '?url', import: 'default' }))) {
  urls.set(path.slice(path.lastIndexOf('/') + 1, -'.webp'.length), url);
}

/** Every picture by weapon id. */
export const WEAPON_PICTURES: ReadonlyMap<string, string> = urls;

export function weaponPictureUrl(id: AnyWeaponId): string | null {
  return urls.get(id) ?? null;
}
