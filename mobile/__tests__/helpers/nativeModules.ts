// Stand-ins for modules/neontag-native: jest.mock('../modules/neontag-native/src', () => require('./helpers/nativeModules')).

import { FakeMotion } from './fakeMotion';
import { FakeSignIn } from './fakeSignIn';
import { FakeVision } from './fakeVision';

const map = new Map<string, string>();

export const NeonTagVision = new FakeVision();
export const NeonTagMotion = new FakeMotion();
export const NeonTagSignIn = new FakeSignIn();
export const NeonTagStorage = {
  getItem: (k: string): string | null => map.get(k) ?? null,
  setItem: (k: string, v: string): boolean => {
    map.set(k, v);
    return true;
  },
  removeItem: (k: string): boolean => map.delete(k),
  clear: (): void => map.clear(),
};
/** The patterns that were asked for. */
export const buzzes: number[][] = [];
export const NeonTagHaptics = { vibrate: (pattern: number[]): void => void buzzes.push(pattern) };
/** The sounds that were asked for; 'stopAll' for silence. */
export const sounds: string[] = [];
export const NeonTagSound = {
  prepare: (): void => undefined,
  play: (name: string): void => void sounds.push(name),
  stopAll: (): void => void sounds.push('stopAll'),
};
/** Where swipes belong to the game: x, y, width, height, ... */
export const edges: { places: number[] } = { places: [] };
export const NeonTagEdges = { protect: (places: number[]): void => void (edges.places = places) };
export const NeonTagCameraPreview = 'NeonTagCameraPreview';
