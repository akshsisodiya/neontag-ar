// CONTRACT FILE: small synchronous key-value store (SharedPreferences / UserDefaults). The reused web modules read their
// settings, outfit signature and room session synchronously, like localStorage.

import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  getItem(key: string): string | null;
  /** Returns true: a synchronous call, so a later getItem sees the value. */
  setItem(key: string, value: string): boolean;
  removeItem(key: string): boolean;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NeonTagStorage');
