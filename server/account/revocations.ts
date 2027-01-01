// Telling Apple that an account is gone (design §8). The account is deleted first, whatever Apple says; an order stays until Apple has answered.

import type { Revocation } from '../../shared/account';
import type { Logger } from '../RoomManager';
import { ProviderUnavailable, type AppleProvider } from './providers';
import type { Sealer } from './seal';
import { DAY_MS } from './sessions';
import type { AccountStorage, RevocationOrder } from './storage';

const FIRST_RETRY_MS = 600_000;
const GIVE_UP_MS = 30 * DAY_MS;
const WAIT_FOR_APPLE_MS = 5000;
const AT_ONCE = 10;

/** 10 minutes after the first attempt, then doubling up to a day. */
export const retryDelay = (attempts: number): number => Math.min(FIRST_RETRY_MS * 2 ** (attempts - 1), DAY_MS);

export class Revocations {
  constructor(
    private readonly storage: AccountStorage,
    private readonly apple: AppleProvider | null,
    private readonly sealer: Sealer,
    private readonly log: Logger,
    private readonly clock: () => number,
  ) {}

  /** The attempt while the player waits. */
  async first(order: RevocationOrder): Promise<Revocation> {
    return this.attempt(order, WAIT_FOR_APPLE_MS);
  }

  /** Orders that are due. */
  async run(): Promise<void> {
    if (!this.storage.ready) return;
    const now = this.clock();
    const orders = await this.storage.claimRevocations(now, AT_ONCE, (attempts) => now + retryDelay(attempts));
    for (const order of orders) {
      const result = await this.attempt(order);
      if (result === 'done') this.log.info('Accounts: Apple was told about a deleted account');
      if (result === 'pending' && now - order.createdAt >= GIVE_UP_MS) {
        this.log.warn('Accounts: Apple could not be told about a deleted account for 30 days, given up');
        await this.forget(order);
      }
    }
  }

  private async attempt(order: RevocationOrder, timeoutMs?: number): Promise<Revocation> {
    const token = this.sealer.open('apple-token', order.token);
    let result: Revocation = 'done';
    if (!this.apple || token === null) {
      this.log.warn(`Accounts: Apple cannot be told about a deleted account (${this.apple ? 'sealed with another AUTH_SECRET' : 'no keys of Apple'})`);
      result = 'manual';
    } else {
      try {
        await this.apple.revoke(token, timeoutMs);
      } catch (e) {
        this.log.warn(`Accounts: Apple was not told about a deleted account (${(e as Error).message})`);
        if (e instanceof ProviderUnavailable) return 'pending';
        result = 'manual';
      }
    }
    await this.forget(order);
    return result;
  }

  /** When this fails the order comes up again, which does no harm: Apple says yes to a token that is withdrawn already. */
  private async forget(order: RevocationOrder): Promise<void> {
    await this.storage.deleteRevocation(order.id).catch((e: unknown) => this.log.warn(`Accounts: ${(e as Error).message}`));
  }
}
