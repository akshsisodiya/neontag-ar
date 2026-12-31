// CONTRACT FILE: keeps the system's edge gestures away from the thumbs while playing (ADR-0053).

import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  /**
   * Places where a swipe belongs to the game: x, y, width, height, x, ... in dp from the top left corner of the app. Replaces the ones
   * before; an empty list gives everything back to the system. Android 10 and newer: no back gesture starts there, at most 200 dp of each
   * side edge. iPhones know no places: while the list is not empty, the first swipe from the bottom or a side edge only shows the bar.
   */
  protect(places: Array<number>): void;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NeonTagEdges');
