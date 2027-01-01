// CONTRACT FILE: what signing in needs from the phone (ADR-0059, docs/design/accounts-friends-invites.md section 6): the system's browser for
// the trip to Apple or Google, randomness, and a place for small secrets. What happens with them is decided in src/account/.

import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  /** 32 random bytes as base64url, from the system's secure source. Empty when the phone gives none. */
  randomKey(): string;
  /** base64url(SHA-256(ASCII text)), 43 characters. */
  challengeOf(verifier: string): string;
  /**
   * iPhone: ASWebAuthenticationSession; resolves with the callback address, or null when the player closed it. Android: opens a Custom Tab
   * (or the browser) and resolves with null at once; the answer comes through Linking. Rejects when nothing can be opened.
   */
  open(url: string, scheme: string): Promise<string | null>;
  /** iPhone: Keychain, this device only, after the first unlock. Android: preferences sealed with a key of the Keystore. Unreadable = null. */
  getSecret(key: string): string | null;
  /** False: not stored. */
  setSecret(key: string, value: string): boolean;
  removeSecret(key: string): boolean;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NeonTagSignIn');
