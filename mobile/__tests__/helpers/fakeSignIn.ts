// Stands in for the native module NeonTagSignIn: real keys and challenges, secrets in a map, and a browser that the test plays.

import { createHash, randomBytes } from 'node:crypto';
import type { NeonTagSignInSpec } from '../../modules/neontag-native/src';

export class FakeSignIn implements NeonTagSignInSpec {
  readonly secrets = new Map<string, string>();
  /** The addresses that were opened. */
  readonly opened: string[] = [];
  /** What open() answers. Android: null at once. iPhone: the callback address, or null when the player closed the sheet. */
  browser: (url: string) => Promise<string | null> = () => Promise.resolve(null);
  /** False: the phone refuses to store secrets. */
  keeps = true;

  randomKey(): string {
    return randomBytes(32).toString('base64url');
  }
  challengeOf(verifier: string): string {
    return createHash('sha256').update(verifier, 'ascii').digest('base64url');
  }
  open(url: string): Promise<string | null> {
    this.opened.push(url);
    return this.browser(url);
  }
  getSecret(key: string): string | null {
    return this.secrets.get(key) ?? null;
  }
  setSecret(key: string, value: string): boolean {
    if (this.keeps) this.secrets.set(key, value);
    return this.keeps;
  }
  removeSecret(key: string): boolean {
    this.secrets.delete(key);
    return true;
  }
  reset(): void {
    this.secrets.clear();
    this.opened.length = 0;
    this.browser = () => Promise.resolve(null);
    this.keeps = true;
  }
}
