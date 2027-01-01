// The app-shell context: AppContext plus the shell-only services the Home / Lobby / Results screens use.
// main.ts creates one object that satisfies both (the game and calibration screens see it as a plain AppContext).

import type { ConnectionStatus } from '../types';
import type { AppContext } from '../types';
import type { RoomStore } from '../state/RoomStore';
import type { AssetPrefetcher } from '../ar/assetPrefetch';
import type { KeyValueStorage } from '../state/roomSession';
import type { WebAccount } from '../state/webAccount';
import type { InstallManager } from './install';
import { h } from './dom';

export interface ShellState {
  /** Room code to pre-fill in Home's join field (deep link `?room=`, or the room the player just left). */
  joinCode: string;
  /** Move focus to the Join button when Home mounts (set by a deep link). */
  focusJoin: boolean;
}

export interface ShellContext extends AppContext {
  /** The concrete store (room actions: create / join / leave). */
  store: RoomStore;
  install: InstallManager;
  /** First-load download of the AR files (ADR-0027): Home shows its progress. */
  assets: AssetPrefetcher;
  shell: ShellState;
  /** Optional sign-in (ADR-0059). */
  account: WebAccount;
  /** sessionStorage, or null when the browser refuses it. */
  tabStorage: KeyValueStorage | null;
  toast(message: string, kind?: 'info' | 'error' | 'success', durationMs?: number): void;
}

const STATUS_TEXT: Record<ConnectionStatus, string> = {
  idle: 'Offline',
  connecting: 'Connecting…',
  open: 'Online',
  reconnecting: 'Reconnecting…',
  closed: 'Offline',
};

/** Small "Online / Reconnecting…" chip; returns the element and an updater. */
export function connectionChip(): { el: HTMLElement; update(status: ConnectionStatus): void } {
  const text = h('span', { class: 'app-conn__text' });
  const el = h('div', { class: 'app-conn', attrs: { role: 'status' }, testid: 'conn-status' }, h('span', { class: 'app-conn__dot', attrs: { 'aria-hidden': 'true' } }), text);
  return {
    el,
    update(status) {
      el.dataset.state = status;
      if (text.textContent !== STATUS_TEXT[status]) text.textContent = STATUS_TEXT[status];
    },
  };
}
