// What the web app shows about the account, and the way to Apple or Google and back (ADR-0059). No DOM.

import { SIGN_IN_PARAM, isSignInResult, offeredProviders, type AuthProvider, type SignInResult } from '../../../shared/account';
import { isValidRoomCode, normalizeRoomCode } from '../../../shared/rules';
import type { AccountState } from '../state/AccountStore';
import type { KeyValueStorage } from '../state/roomSession';

export type AccountView =
  | { kind: 'none' }
  | { kind: 'sign-in'; providers: AuthProvider[] }
  | { kind: 'profile'; provider: AuthProvider; note: 'saved' | 'unsaved' | 'down' };

/** `inRoom`: signing in leaves the page, so it is not offered to somebody who is in a room or on the way into one. */
export function accountView(state: AccountState, inRoom: boolean): AccountView {
  if (state.account) {
    const note = state.options?.status !== 'ready' ? 'down' : state.unsaved ? 'unsaved' : 'saved';
    return { kind: 'profile', provider: state.account.provider, note };
  }
  const providers = offeredProviders(state.options, 'web');
  return providers.length > 0 && !inRoom ? { kind: 'sign-in', providers } : { kind: 'none' };
}

/** Reads `?signin=<result>` and removes it from `params`. */
export function takeSignInResult(params: URLSearchParams): SignInResult | null {
  const raw = params.get(SIGN_IN_PARAM);
  params.delete(SIGN_IN_PARAM);
  return raw === null ? null : isSignInResult(raw) ? raw : 'failed';
}

/** 'ok' in the address alone proves nothing (anybody can send such a link): only the server knows who is signed in. */
export function checkedResult(result: SignInResult, signedIn: boolean, state: AccountState): SignInResult {
  if (result !== 'ok' || signedIn) return result;
  return state.options?.status === 'ready' ? 'failed' : 'unavailable';
}

/** The room code typed before the page was left. */
export const KEPT_CODE_KEY = 'neontag.signin.code';

export function keepRoomCode(storage: KeyValueStorage | null, code: string): void {
  try {
    if (code) storage?.setItem(KEPT_CODE_KEY, code);
    else storage?.removeItem(KEPT_CODE_KEY);
  } catch {
    // Storage blocked: the player types it again.
  }
}

export function takeRoomCode(storage: KeyValueStorage | null): string {
  try {
    const code = normalizeRoomCode(storage?.getItem(KEPT_CODE_KEY) ?? '');
    storage?.removeItem(KEPT_CODE_KEY);
    return isValidRoomCode(code) ? code : '';
  } catch {
    return '';
  }
}
