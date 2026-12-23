import type { NeonTagStorageSpec } from '../../modules/neontag-native/src';
import type { KeyValueStorage } from '../logic';

/** localStorage-like view of the native key-value store, for the reused settings / session / signature modules. */
export function createStorage(native: Pick<NeonTagStorageSpec, 'getItem' | 'setItem' | 'removeItem'>): KeyValueStorage {
  return {
    getItem: (key) => native.getItem(key),
    setItem: (key, value) => {
      native.setItem(key, value);
    },
    removeItem: (key) => {
      native.removeItem(key);
    },
  };
}
