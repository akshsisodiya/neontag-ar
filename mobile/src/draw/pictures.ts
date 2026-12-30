// The pictures of the match (guns, shots, hits, drones, the bonus crystal, the weapon panel) and of the lobby: the files of the web app, from their one place in
// client/src/assets. Metro needs a `require` per file, so they are listed here; __tests__/pictures.test.ts compares the list with the folder.
//
// Skia decodes them on both platforms.

import { Image, type ImageSourcePropType } from 'react-native';
import type { AnyWeaponId, GfxManifest } from '../logic';

/** The first ones are loaded first. */
export const MANIFESTS: ReadonlyMap<string, GfxManifest> = new Map(
  (
    [
      require('../../../client/src/assets/gfx/blaster.json'),
      require('../../../client/src/assets/gfx/fx.json'),
      require('../../../client/src/assets/gfx/drone.json'),
      require('../../../client/src/assets/gfx/rifle.json'),
      require('../../../client/src/assets/gfx/rail.json'),
      require('../../../client/src/assets/gfx/nova.json'),
      require('../../../client/src/assets/gfx/crystal.json'),
    ] as GfxManifest[]
  ).map((m) => [m.id, m]),
);

/** File name → what Metro makes of the file. */
export const PICTURES: ReadonlyMap<string, number> = new Map<string, number>([
  ['blaster.bore.webp', require('../../../client/src/assets/gfx/blaster.bore.webp')],
  ['blaster.cap.webp', require('../../../client/src/assets/gfx/blaster.cap.webp')],
  ['blaster.cell.webp', require('../../../client/src/assets/gfx/blaster.cell.webp')],
  ['blaster.draw.webp', require('../../../client/src/assets/gfx/blaster.draw.webp')],
  ['blaster.frame.webp', require('../../../client/src/assets/gfx/blaster.frame.webp')],
  ['blaster.haze.webp', require('../../../client/src/assets/gfx/blaster.haze.webp')],
  ['blaster.slide.webp', require('../../../client/src/assets/gfx/blaster.slide.webp')],
  ['crystal.cradle.webp', require('../../../client/src/assets/gfx/crystal.cradle.webp')],
  ['crystal.spin.webp', require('../../../client/src/assets/gfx/crystal.spin.webp')],
  ['drone.eye.webp', require('../../../client/src/assets/gfx/drone.eye.webp')],
  ['drone.hull.webp', require('../../../client/src/assets/gfx/drone.hull.webp')],
  ['drone.iris.webp', require('../../../client/src/assets/gfx/drone.iris.webp')],
  ['drone.rotor_low.webp', require('../../../client/src/assets/gfx/drone.rotor_low.webp')],
  ['drone.rotor_top.webp', require('../../../client/src/assets/gfx/drone.rotor_top.webp')],
  ['drone.tint.webp', require('../../../client/src/assets/gfx/drone.tint.webp')],
  ['fx.beam.webp', require('../../../client/src/assets/gfx/fx.beam.webp')],
  ['fx.bolt.webp', require('../../../client/src/assets/gfx/fx.bolt.webp')],
  ['fx.derez.webp', require('../../../client/src/assets/gfx/fx.derez.webp')],
  ['fx.impact-blaster.webp', require('../../../client/src/assets/gfx/fx.impact-blaster.webp')],
  ['fx.impact-nova.webp', require('../../../client/src/assets/gfx/fx.impact-nova.webp')],
  ['fx.impact-rail.webp', require('../../../client/src/assets/gfx/fx.impact-rail.webp')],
  ['fx.impact-rifle.webp', require('../../../client/src/assets/gfx/fx.impact-rifle.webp')],
  ['fx.mark.webp', require('../../../client/src/assets/gfx/fx.mark.webp')],
  ['fx.muzzle-blaster.webp', require('../../../client/src/assets/gfx/fx.muzzle-blaster.webp')],
  ['fx.muzzle-nova.webp', require('../../../client/src/assets/gfx/fx.muzzle-nova.webp')],
  ['fx.muzzle-rail.webp', require('../../../client/src/assets/gfx/fx.muzzle-rail.webp')],
  ['fx.muzzle-rifle.webp', require('../../../client/src/assets/gfx/fx.muzzle-rifle.webp')],
  ['fx.ring.webp', require('../../../client/src/assets/gfx/fx.ring.webp')],
  ['fx.shard.webp', require('../../../client/src/assets/gfx/fx.shard.webp')],
  ['fx.shield.webp', require('../../../client/src/assets/gfx/fx.shield.webp')],
  ['fx.smoke.webp', require('../../../client/src/assets/gfx/fx.smoke.webp')],
  ['nova.barrel.webp', require('../../../client/src/assets/gfx/nova.barrel.webp')],
  ['nova.frame.webp', require('../../../client/src/assets/gfx/nova.frame.webp')],
  ['nova.heat.webp', require('../../../client/src/assets/gfx/nova.heat.webp')],
  ['nova.rotor.webp', require('../../../client/src/assets/gfx/nova.rotor.webp')],
  ['nova.tunnel.webp', require('../../../client/src/assets/gfx/nova.tunnel.webp')],
  ['rail.bolt.webp', require('../../../client/src/assets/gfx/rail.bolt.webp')],
  ['rail.cassette.webp', require('../../../client/src/assets/gfx/rail.cassette.webp')],
  ['rail.charge.webp', require('../../../client/src/assets/gfx/rail.charge.webp')],
  ['rail.frame.webp', require('../../../client/src/assets/gfx/rail.frame.webp')],
  ['rail.loose.webp', require('../../../client/src/assets/gfx/rail.loose.webp')],
  ['rail.rails.webp', require('../../../client/src/assets/gfx/rail.rails.webp')],
  ['rifle.bolt.webp', require('../../../client/src/assets/gfx/rifle.bolt.webp')],
  ['rifle.bore.webp', require('../../../client/src/assets/gfx/rifle.bore.webp')],
  ['rifle.frame.webp', require('../../../client/src/assets/gfx/rifle.frame.webp')],
  ['rifle.loose.webp', require('../../../client/src/assets/gfx/rifle.loose.webp')],
  ['rifle.mag.webp', require('../../../client/src/assets/gfx/rifle.mag.webp')],
  ['rifle.tail.webp', require('../../../client/src/assets/gfx/rifle.tail.webp')],
]);

/**
 * The weapons from the side, for the weapon panel: the web app's pictures as PNG, because React Native's own <Image> shows them, and on
 * iPhones that is not made for WebP. After a change of client/src/assets/hud: `npm run hud-pictures`.
 */
export const HUD_PICTURES: ReadonlyMap<AnyWeaponId, ImageSourcePropType> = new Map<AnyWeaponId, ImageSourcePropType>([
  ['blaster', require('../../assets/hud/blaster.png')],
  ['rifle', require('../../assets/hud/rifle.png')],
  ['rail', require('../../assets/hud/rail.png')],
  ['nova', require('../../assets/hud/nova.png')],
]);

/** The lobby (ADR-0056): the arena and the characters. */
export const LOBBY_PICTURES: ReadonlyMap<string, number> = new Map<string, number>([
  ['lobby-arena', require('../../../client/src/assets/lobby/lobby-arena.webp')],
  ['lobby-0-idle', require('../../../client/src/assets/lobby/lobby-0-idle.webp')],
  ['lobby-0-ready', require('../../../client/src/assets/lobby/lobby-0-ready.webp')],
  ['lobby-1-idle', require('../../../client/src/assets/lobby/lobby-1-idle.webp')],
  ['lobby-1-ready', require('../../../client/src/assets/lobby/lobby-1-ready.webp')],
  ['lobby-2-idle', require('../../../client/src/assets/lobby/lobby-2-idle.webp')],
  ['lobby-2-ready', require('../../../client/src/assets/lobby/lobby-2-ready.webp')],
  ['lobby-3-idle', require('../../../client/src/assets/lobby/lobby-3-idle.webp')],
  ['lobby-3-ready', require('../../../client/src/assets/lobby/lobby-3-ready.webp')],
  ['lobby-4-idle', require('../../../client/src/assets/lobby/lobby-4-idle.webp')],
  ['lobby-4-ready', require('../../../client/src/assets/lobby/lobby-4-ready.webp')],
  ['lobby-5-idle', require('../../../client/src/assets/lobby/lobby-5-idle.webp')],
  ['lobby-5-ready', require('../../../client/src/assets/lobby/lobby-5-ready.webp')],
  ['lobby-6-idle', require('../../../client/src/assets/lobby/lobby-6-idle.webp')],
  ['lobby-6-ready', require('../../../client/src/assets/lobby/lobby-6-ready.webp')],
  ['lobby-7-idle', require('../../../client/src/assets/lobby/lobby-7-idle.webp')],
  ['lobby-7-ready', require('../../../client/src/assets/lobby/lobby-7-ready.webp')],
  ['lobby-8-idle', require('../../../client/src/assets/lobby/lobby-8-idle.webp')],
  ['lobby-8-ready', require('../../../client/src/assets/lobby/lobby-8-ready.webp')],
  ['lobby-9-idle', require('../../../client/src/assets/lobby/lobby-9-idle.webp')],
  ['lobby-9-ready', require('../../../client/src/assets/lobby/lobby-9-ready.webp')],
  ['lobby-grey-idle', require('../../../client/src/assets/lobby/lobby-grey-idle.webp')],
  ['lobby-grey-ready', require('../../../client/src/assets/lobby/lobby-grey-ready.webp')],
  ['lobby-top-idle', require('../../../client/src/assets/lobby/lobby-top-idle.webp')],
  ['lobby-top-ready', require('../../../client/src/assets/lobby/lobby-top-ready.webp')],
]);

/** Where a picture is: in the app's resources (Android), beside the bundle (iOS), or on the development server. */
export function pictureUri(asset: number): string {
  const uri = Image.resolveAssetSource(asset)?.uri;
  if (!uri) throw new Error('the picture is not in the app');
  // Metro names folders outside the app "[metro-watchFolders]". Before iOS 17, NSURL refuses brackets: the library would get an empty file.
  return uri.replace(/\[/g, '%5B').replace(/\]/g, '%5D');
}
