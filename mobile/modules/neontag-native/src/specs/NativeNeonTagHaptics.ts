// CONTRACT FILE: vibration. What is felt when is decided by client/src/audio/Haptics.ts.

import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  /**
   * Milliseconds: on, off, on, ... Replaces what is still running; only zeros stop it. iPhones have no motor to switch on for a time:
   * every "on" is one tap there, stronger the longer it is.
   */
  vibrate(pattern: Array<number>): void;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NeonTagHaptics');
