// The account in the web app: AccountStore with the browser's storage, and news for screens that show the name or the character.

import type { LocalSettings } from '../types';
import { AccountStore, type AccountPorts } from './AccountStore';

export interface WebAccount {
  readonly store: AccountStore;
  /** After every change of the account, and after its name or character came into the local settings. */
  onChange(cb: () => void): () => void;
  /** The player changed a setting on this phone. */
  settingsSaved(before: Pick<LocalSettings, 'name' | 'look'>, after: Pick<LocalSettings, 'name' | 'look'>): void;
}

export function createWebAccount(ports: Omit<AccountPorts, 'hasToken' | 'dropToken'>): WebAccount {
  const listeners = new Set<() => void>();
  const tell = (): void => {
    for (const cb of [...listeners]) cb();
  };
  const store = new AccountStore({
    ...ports,
    adopt(patch) {
      ports.adopt(patch);
      tell();
    },
  });
  store.subscribe(tell);
  return {
    store,
    onChange(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    settingsSaved(before, after) {
      const fields = (['name', 'look'] as const).filter((f) => before[f] !== after[f]);
      if (fields.length > 0) store.edited(...fields);
    },
  };
}
