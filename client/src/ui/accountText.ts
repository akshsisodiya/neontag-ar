// The words about accounts, the same in the web app and the phone apps (ADR-0059). No browser API.

import { PROVIDER_NAMES, type AuthProvider, type Revocation, type SignInResult } from '../../../shared/account';

export const ACCOUNT_TITLE = 'Your account';
/** Shown above the buttons. */
export const SIGN_IN_WHY = 'Optional. Keeps your callsign and character when you change phones. You can always play without signing in.';
/** Apple allows only "Sign in with", "Sign up with" and "Continue with" on its button; Google's button gets the same form. */
export const signInLabel = (p: AuthProvider): string => `Continue with ${PROVIDER_NAMES[p]}`;
export const signedInText = (p: AuthProvider): string => `Signed in with ${PROVIDER_NAMES[p]}`;
export const SAVED_TEXT = 'Callsign and character are saved in your account.';
export const UNSAVED_TEXT = 'Not saved in your account yet. This happens by itself when the server answers.';
/** Two buttons make two accounts: said before it surprises somebody. */
export const SAME_BUTTON_TEXT = 'Next time use the same button: Apple and Google are two separate accounts.';
export const DOWN_TEXT = 'Accounts cannot be reached right now. You can play as always.';

export const SIGN_OUT_LABEL = 'Sign out';
export const SIGN_OUT_FAILED = 'Could not sign out — check your connection and try again';
export const DELETE_LABEL = 'Delete account';
export const DELETE_QUESTION = {
  title: 'Delete your account?',
  text: 'The callsign and character saved on our server are deleted at once. You can go on playing without an account.',
  ok: 'Delete',
  cancel: 'Keep',
} as const;
export const DELETE_FAILED = 'Could not delete the account — check your connection and try again';

export function signInMessage(result: SignInResult, provider: AuthProvider | null = null): { text: string; kind: 'info' | 'error' | 'success' } | null {
  switch (result) {
    case 'ok':
      return { text: provider ? signedInText(provider) : 'You are signed in', kind: 'success' };
    case 'cancelled':
      return null; // The player knows.
    case 'expired':
      return { text: 'Signing in took too long — please try again', kind: 'error' };
    case 'failed':
      return { text: 'Signing in did not work — please try again', kind: 'error' };
    case 'unavailable':
      return { text: 'Signing in is not possible right now. You can play as always', kind: 'error' };
    case 'busy':
      return { text: 'Too many attempts — wait a moment and try again', kind: 'error' };
  }
}

export function deletedMessage(r: Revocation, provider: AuthProvider): string {
  if (r === 'manual') return 'Account deleted. To end the connection at Apple too, open the Apple Account settings and look for Sign in with Apple';
  if (r === 'pending') return 'Account deleted. Apple is told as soon as it answers';
  if (provider === 'google') return 'Account deleted. Google may still list Light Ops under the connections of your Google Account';
  return 'Account deleted';
}
