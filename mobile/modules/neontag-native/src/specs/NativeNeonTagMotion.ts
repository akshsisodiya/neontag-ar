// CONTRACT FILE: the phone's rotation, implemented in Kotlin (android/) and Swift (ios/). The rules both platforms follow are in
// docs/design/native-app.md, "Motion contract". App code uses mobile/src/motion, not this module.

import type { CodegenTypes, TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

// Every method runs on the JS thread and answers at once, so start and stop take effect in the order of the calls.
export interface Spec extends TurboModule {
  /** Forgets old readings and starts the sensors (again: no change). False: this phone cannot measure its rotation. */
  start(): boolean;
  /** Stops the sensors and forgets the readings. Always true. */
  stop(): boolean;
  /**
   * Moves the readings since the last call, oldest first, into `target` and returns the number of bytes written. Values are
   * 64 bit floats: [1 (layout), number of readings, screen angle], then per reading [kind, time, x, y, z, w].
   * - screen angle: 0 | 90 | 180 | 270 as `screen.orientation.angle` in browsers; also right while stopped (iOS: the last one known)
   * - kind: 0 = any zero for the turn, 1 = north is the zero (compass)
   * - time: when it was measured, on the clock of NeonTagVision.nowMs()
   * - x, y, z, w: rotation from the phone (x right, y top, z out of the screen, as held upright) to the world (z up)
   * Readings that nobody fetched are dropped, the oldest first.
   */
  readSamples(target: ArrayBuffer): CodegenTypes.Int32;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NeonTagMotion');
