// The pictures of the match in the app are the web app's: all of them, from their one place.

import { readFileSync, readdirSync } from 'fs';
import { Image } from 'react-native';
import { basename, join } from 'path';
import { HUD_PICTURES, LOBBY_PICTURES, MANIFESTS, PICTURES, pictureUri } from '../src/draw/pictures';

const assets = join(__dirname, '../../client/src/assets');
const files = (dir: string, end: string): string[] => readdirSync(join(assets, dir)).filter((f) => f.endsWith(end)).sort();

it('has every picture of the match under its own name', () => {
  expect([...PICTURES.keys()].sort()).toEqual(files('gfx', '.webp'));
  for (const [name, asset] of PICTURES) expect(pictureUri(asset)).toBe(join(assets, 'gfx', name));
  expect([...MANIFESTS.keys()].sort()).toEqual(files('gfx', '.json').map((f) => f.replace('.json', '')));
});

it('has the weapon of the HUD as PNG, one for each of the web app', () => {
  expect([...HUD_PICTURES.keys()].map((w) => `${w}.webp`).sort()).toEqual(files('hud', '.webp'));
  const folder = join(__dirname, '../assets/hud');
  expect(readdirSync(folder).sort()).toEqual([...HUD_PICTURES.keys()].map((w) => `${w}.png`).sort());
  for (const file of readdirSync(folder)) expect(readFileSync(join(folder, file)).toString('latin1', 1, 4)).toBe('PNG');
});

it('gives addresses that iPhones accept: the bundler puts the files into a folder with brackets in its name', () => {
  jest.spyOn(Image, 'resolveAssetSource').mockReturnValue({ uri: 'file:///app/assets/[metro-watchFolders]/2/assets/gfx/fx.ring.webp', width: 1, height: 1, scale: 1 });
  expect(pictureUri(1)).toBe('file:///app/assets/%5Bmetro-watchFolders%5D/2/assets/gfx/fx.ring.webp');
  jest.restoreAllMocks();
});

it('has every picture of the lobby', () => {
  expect([...LOBBY_PICTURES.keys()].map((w) => `${w}.webp`).sort()).toEqual(files('lobby', '.webp'));
  for (const [name, asset] of LOBBY_PICTURES) expect(basename(pictureUri(asset))).toBe(`${name}.webp`);
});
