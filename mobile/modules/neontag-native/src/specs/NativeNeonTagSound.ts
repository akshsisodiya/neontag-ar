// CONTRACT FILE: short sounds. Which sound belongs to what is decided by the shared match engine; the files are media/sounds/<name>.wav.

import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  /** Loads the files so that play() starts without delay. Call it once. */
  prepare(names: Array<string>): void;
  /**
   * Plays over what is already playing, also over the music of other apps. `volume` 0..1. An unknown or not yet loaded sound is skipped.
   * The silent switch of an iPhone mutes it; Android uses the media volume.
   */
  play(name: string, volume: number): void;
  /** Ends every sound now. */
  stopAll(): void;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NeonTagSound');
