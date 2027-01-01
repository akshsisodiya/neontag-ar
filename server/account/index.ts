// The optional accounts of the players (SPEC §4.8, ADR-0059): every request under /api/ and /auth/. The rooms know nothing of this file, and
// nothing in here can hold up a match.

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  ACCOUNT_API_VERSION,
  ACCOUNT_PATH,
  APP_CALLBACK,
  APPLE_NOTIFY_PATH,
  AUTH_PROVIDERS,
  EXCHANGE_PATH,
  MAX_ACCOUNT_BODY_BYTES,
  OPTIONS_PATH,
  SIGN_IN_PARAM,
  SIGN_OUT_PATH,
  callbackPath,
  parseExchangeRequest,
  parseProfilePatch,
  parseStartQuery,
  startPath,
  type AccountProfile,
  type AuthOptions,
  type AuthProvider,
  type SignInProblem,
  type StartRequest,
} from '../../shared/account';
import { resolveClientAddress, type ClientAddressConfig } from '../clientAddress';
import type { Logger } from '../RoomManager';
import { MEMORY_DATABASE, type AccountConfig } from './config';
import { HandoverCodes, isExpired, newFlow, openFlow, sameText, sealFlow, type FlowState } from './flow';
import { HttpError, allow, answerOff, isAccountPath, readObject, requireJson, sendEmpty, sendError, sendJson, sendPage } from './http';
import { RateLimits, type AccountLimit } from './limits';
import { MemoryStorage } from './memoryStorage';
import { PgStorage } from './pgStorage';
import { ProviderRefused, ProviderUnavailable, createProviders, errorWord } from './providers';
import { Revocations, retryDelay } from './revocations';
import { Sealer } from './seal';
import {
  DAY_MS, FLOW_COOKIE, MAX_SESSIONS, SESSION_COOKIE, SESSION_LIFE_MS,
  clearCookie, flowCookie, randomKey, readCookie, sessionCookie, sha256,
} from './sessions';
import { StorageUnavailable, type AccountStorage, type NewSession, type SessionKind, type StoredAccount } from './storage';

const HOUSEKEEPING_MS = 60_000;
const EXPIRY_INTERVAL_MS = 6 * 3_600_000;
const MAX_NOTICE_BYTES = 16 * 1024;

export interface AccountService {
  /** Answers every request under /api/ and /auth/; false = not one of those. Never rejects. */
  handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean>;
  close(): Promise<void>;
}

export interface AccountServiceOptions {
  logger: Logger;
  clientAddress: ClientAddressConfig;
  clock?: () => number;
  /** Tests. */
  storage?: AccountStorage;
}

/** Stands in when sign-in is not set up. */
export const ACCOUNTS_OFF: AccountService = {
  async handle(req, res, path) {
    if (!isAccountPath(path)) return false;
    answerOff(req, res, path);
    return true;
  },
  async close() {},
};

interface Credentials {
  kind: SessionKind;
  tokenHash: Buffer;
  token: string;
}

const publicProfile = ({ provider, name, look }: StoredAccount): AccountProfile => ({ provider, name, look });
const queryOf = (req: IncomingMessage): URLSearchParams => new URLSearchParams((req.url ?? '').split('?').slice(1).join('?'));

class Accounts implements AccountService {
  private readonly storage: AccountStorage;
  private readonly providers;
  private readonly sealer: Sealer;
  private readonly revocations: Revocations;
  private readonly limits = new RateLimits();
  private readonly codes = new HandoverCodes();
  private readonly clock: () => number;
  private readonly log: Logger;
  private readonly host: string;
  private readonly housekeeping: NodeJS.Timeout;
  private cleaning = false;
  private cleanedAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly cfg: AccountConfig,
    private readonly opts: AccountServiceOptions,
  ) {
    this.clock = opts.clock ?? Date.now;
    this.log = opts.logger;
    this.host = new URL(cfg.origin).host;
    this.sealer = new Sealer(cfg.secret);
    this.providers = createProviders(cfg, this.clock);
    this.storage = opts.storage ?? (cfg.databaseUrl === MEMORY_DATABASE ? new MemoryStorage() : new PgStorage(cfg.databaseUrl, this.log, () => void this.clean()));
    this.revocations = new Revocations(this.storage, this.providers.apple, this.sealer, this.log, this.clock);
    this.housekeeping = setInterval(() => void this.clean(), HOUSEKEEPING_MS);
    this.housekeeping.unref();
  }

  async close(): Promise<void> {
    clearInterval(this.housekeeping);
    await this.storage.close();
  }

  async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    if (!isAccountPath(path)) return false;
    if (!this.isOurHost(req)) {
      answerOff(req, res, path);
      return true;
    }
    try {
      await this.route(req, res, path);
    } catch (e) {
      if (res.headersSent) res.destroy();
      else if (e instanceof HttpError) sendError(res, e.error, e.headers);
      else if (e instanceof StorageUnavailable) sendError(res, 'UNAVAILABLE');
      else {
        // Only the message: an error object could carry what the player sent.
        this.log.error(`Accounts: ${req.method ?? '?'} ${path} failed: ${e instanceof Error ? e.message : 'unknown'}`);
        sendError(res, 'INTERNAL');
      }
    }
    return true;
  }

  private async route(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    for (const provider of AUTH_PROVIDERS) {
      if (path === startPath(provider)) return this.start(req, res, provider);
      if (path === callbackPath(provider)) return this.callback(req, res, provider);
    }
    switch (path) {
      case OPTIONS_PATH: {
        allow(req, 'GET', 'HEAD');
        return sendJson(res, this.options());
      }
      case ACCOUNT_PATH:
        allow(req, 'GET', 'HEAD', 'PATCH', 'DELETE');
        this.limit('account', req);
        if (req.method === 'PATCH') return this.change(req, res);
        if (req.method === 'DELETE') return this.remove(req, res);
        return this.show(req, res);
      case SIGN_OUT_PATH:
        allow(req, 'POST');
        this.limit('account', req);
        return this.signOut(req, res);
      case EXCHANGE_PATH:
        allow(req, 'POST');
        this.limit('callback', req);
        return this.exchange(req, res);
      case APPLE_NOTIFY_PATH:
        if (!this.providers.apple) throw new HttpError('NOT_FOUND');
        allow(req, 'POST');
        this.limit('notice', req);
        return this.notice(req, res);
      default:
        throw new HttpError('NOT_FOUND');
    }
  }

  // --- who asks --------------------------------------------------------------------------------------------------

  /** Cookies and the addresses registered at Apple and Google belong to one name. Elsewhere sign-in does not exist. */
  private isOurHost(req: IncomingMessage): boolean {
    const host = (req.headers.host ?? '').toLowerCase();
    return host === this.host || host === `${this.host}:${this.cfg.origin.startsWith('https:') ? 443 : 80}`;
  }

  private addressOf(req: IncomingMessage): string | null {
    return resolveClientAddress(req.socket.remoteAddress, req.headers, this.opts.clientAddress).key;
  }

  private limit(what: AccountLimit, req: IncomingMessage): void {
    if (!this.limits.take(what, this.addressOf(req), this.clock())) throw new HttpError('RATE_LIMITED');
  }

  private credentials(req: IncomingMessage): Credentials | null {
    const bearer = /^Bearer +(\S*) *$/i.exec(req.headers.authorization ?? '');
    const token = bearer ? bearer[1]! : readCookie(req.headers.cookie, SESSION_COOKIE);
    return token ? { kind: bearer ? 'app' : 'web', token, tokenHash: sha256(token) } : null;
  }

  /**
   * Another site must not change anything here, which SameSite cannot promise (ADR-0059 point 4). With the cookie the browser has to name our
   * origin; without it there is nothing another site could use, but a wrong name is refused all the same.
   */
  private checkOrigin(req: IncomingMessage, who: Credentials | null): void {
    const origin = req.headers.origin;
    if (origin === undefined ? who?.kind === 'web' : origin !== this.cfg.origin) throw new HttpError('FORBIDDEN_ORIGIN');
  }

  /** Origin, type, size, form: the same order for everything that changes something. */
  private async body(req: IncomingMessage, who: Credentials | null): Promise<Record<string, unknown>> {
    this.checkOrigin(req, who);
    requireJson(req);
    return readObject(req, MAX_ACCOUNT_BODY_BYTES);
  }

  private async session(who: Credentials | null): Promise<{ account: StoredAccount; lastUsedAt: number }> {
    const found = who && (await this.storage.findSession(who.tokenHash, who.kind, this.clock()));
    if (!found) throw this.notSignedIn(who);
    return found;
  }

  private notSignedIn(who: Credentials | null): HttpError {
    return new HttpError('NOT_SIGNED_IN', who?.kind === 'web' ? { 'Set-Cookie': clearCookie(SESSION_COOKIE) } : {});
  }

  private newSession(token: string, kind: SessionKind, now: number): NewSession {
    return { tokenHash: sha256(token), kind, expiresAt: now + SESSION_LIFE_MS, max: MAX_SESSIONS };
  }

  // --- /api/ -----------------------------------------------------------------------------------------------------

  private options(): AuthOptions {
    const ready = this.storage.ready;
    return { v: ACCOUNT_API_VERSION, status: ready ? 'ready' : 'down', providers: ready ? AUTH_PROVIDERS.filter((p) => this.providers[p]) : [] };
  }

  private async show(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const who = this.credentials(req);
    const { account, lastUsedAt } = await this.session(who);
    const now = this.clock();
    const headers: Record<string, string> = {};
    if (who && now - lastUsedAt >= DAY_MS) {
      await this.storage.touchSession(who.tokenHash, now, now + SESSION_LIFE_MS);
      if (who.kind === 'web') headers['Set-Cookie'] = sessionCookie(who.token);
    }
    sendJson(res, { account: publicProfile(account) }, headers);
  }

  private async change(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const who = this.credentials(req);
    const patch = parseProfilePatch(await this.body(req, who));
    if (!patch) throw new HttpError('BAD_REQUEST');
    const { account } = await this.session(who);
    if (!this.limits.take('change', account.id, this.clock())) throw new HttpError('RATE_LIMITED');
    const changed = await this.storage.updateProfile(account.id, patch);
    if (!changed) throw this.notSignedIn(who);
    sendJson(res, { account: publicProfile(changed) });
  }

  private async remove(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const who = this.credentials(req);
    if ((await this.body(req, who)).confirm !== true) throw new HttpError('BAD_REQUEST');
    const { account } = await this.session(who);
    const now = this.clock();
    const gone = await this.storage.deleteAccount(account.id, (subject) => this.sealer.subjectHash(subject), now, now + retryDelay(1));
    if (!gone) throw this.notSignedIn(who);
    this.logDeleted(account.id);
    const revocation = gone.order ? await this.revocations.first(gone.order) : account.provider === 'apple' ? 'manual' : 'none';
    sendJson(res, { revocation }, who?.kind === 'web' ? { 'Set-Cookie': clearCookie(SESSION_COOKIE) } : {});
  }

  private async signOut(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const who = this.credentials(req);
    await this.body(req, who);
    if (who) await this.storage.deleteSession(who.tokenHash);
    sendEmpty(res, 204, who?.kind === 'app' ? {} : { 'Set-Cookie': clearCookie(SESSION_COOKIE) });
  }

  private async exchange(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.checkOrigin(req, null);
    requireJson(req);
    const asked = parseExchangeRequest(await readObject(req, MAX_ACCOUNT_BODY_BYTES));
    if (!asked) throw new HttpError('BAD_REQUEST');
    const now = this.clock();
    const redeemed = this.codes.redeem(asked.code, asked.verifier, now);
    if (!redeemed) throw new HttpError('CODE_INVALID');
    const token = randomKey();
    let account: StoredAccount | null;
    try {
      account = await this.storage.addSession(redeemed.accountId, this.newSession(token, 'app', now), now);
    } catch (e) {
      if (e instanceof StorageUnavailable) redeemed.restore();
      throw e;
    }
    // Deleted in the two minutes since.
    if (!account) throw new HttpError('CODE_INVALID');
    sendJson(res, { token, account: publicProfile(account) });
  }

  // --- /auth/ ----------------------------------------------------------------------------------------------------

  private start(req: IncomingMessage, res: ServerResponse, name: AuthProvider): void {
    allow(req, 'GET');
    const query = queryOf(req);
    const provider = this.providers[name];
    const client = parseStartQuery((n) => query.get(n));
    if (!client) return this.page(res, 400, 'This link is not complete', 'Please start signing in from Light Ops again.');
    if (!provider) return this.page(res, 404, 'Not possible here', 'This way of signing in is not offered.');
    const now = this.clock();
    if (!this.limits.take('start', this.addressOf(req), now)) return this.back(res, client, 'busy');
    if (!this.storage.ready) return this.back(res, client, 'unavailable');
    const flow = newFlow(name, client, now);
    sendEmpty(res, 302, { Location: provider.authorizeUrl(flow, this.cfg.origin + callbackPath(name)), 'Set-Cookie': flowCookie(sealFlow(this.sealer, flow)) });
  }

  private async callback(req: IncomingMessage, res: ServerResponse, name: AuthProvider): Promise<void> {
    allow(req, 'GET');
    const query = queryOf(req);
    const flow = openFlow(this.sealer, readCookie(req.headers.cookie, FLOW_COOKIE));
    // Not the answer to what this browser asked. Its cookie stays: a foreign link must not stop a sign-in that is under way.
    if (!flow || flow.provider !== name || !sameText(flow.state, query.get('state') ?? '')) {
      return this.page(res, 400, 'Signing in was interrupted', 'Nothing was changed. Go back to Light Ops and try again. You can always play without signing in.');
    }
    const result = await this.finish(req, flow, query).catch((e: unknown): SignInProblem => {
      const reason = e instanceof Error ? e.message : 'unknown';
      if (e instanceof ProviderUnavailable || e instanceof StorageUnavailable) {
        this.log.warn(`Sign-in with ${name}: no answer (${reason})`);
        return 'unavailable';
      }
      if (e instanceof ProviderRefused) this.log.warn(`Sign-in with ${name} failed (${reason})`);
      else this.log.error(`Sign-in with ${name} failed: ${reason}`);
      return 'failed';
    });
    return this.back(res, flow.client, result, [clearCookie(FLOW_COOKIE)]);
  }

  /** The person is back from the provider. Returns what the client gets. */
  private async finish(req: IncomingMessage, flow: FlowState, query: URLSearchParams): Promise<SignInProblem | { cookie: string } | { code: string }> {
    const now = this.clock();
    if (isExpired(flow, now)) return 'expired';
    if (!this.limits.take('callback', this.addressOf(req), now)) return 'busy';
    const error = query.get('error');
    if (error === 'access_denied' || error === 'user_cancelled_authorize') return 'cancelled';
    if (error !== null) throw new ProviderRefused(errorWord(error));
    const code = query.get('code') ?? '';
    if (code === '' || code.length > 2048) throw new ProviderRefused('no code');
    if (!this.storage.ready) return 'unavailable';

    const { subject, refreshToken } = await this.providers[flow.provider]!.identify(code, flow, this.cfg.origin + callbackPath(flow.provider));
    const isApple = flow.provider === 'apple';
    const identity = {
      provider: flow.provider,
      subject,
      appleToken: isApple && refreshToken ? this.sealer.seal('apple-token', refreshToken) : null,
      subjectHash: isApple ? this.sealer.subjectHash(subject) : null,
    };
    const at = this.clock();
    if (flow.client.client === 'web') {
      const token = randomKey();
      const old = readCookie(req.headers.cookie, SESSION_COOKIE);
      await this.storage.signIn(identity, at, { ...this.newSession(token, 'web', at), replaces: old ? sha256(old) : null });
      return { cookie: sessionCookie(token) };
    }
    const account = await this.storage.signIn(identity, at);
    const handover = this.codes.issue(account.id, flow.client.challenge, at);
    return handover ? { code: handover } : 'busy';
  }

  /** Returns to where the sign-in was started: the web app, or the phone app with its own `state`. */
  private back(res: ServerResponse, client: StartRequest, result: SignInProblem | { cookie: string } | { code: string }, cookies: string[] = []): void {
    const problem = typeof result === 'string' ? result : null;
    if (client.client === 'web') {
      if (typeof result === 'object' && 'cookie' in result) cookies = [...cookies, result.cookie];
      return sendEmpty(res, 303, { Location: `/?${SIGN_IN_PARAM}=${problem ?? 'ok'}`, 'Set-Cookie': cookies });
    }
    const answer = typeof result === 'object' && 'code' in result ? `code=${result.code}` : `error=${problem ?? 'failed'}`;
    const href = `${APP_CALLBACK}?state=${client.state}&${answer}`;
    if (client.client === 'ios') return sendEmpty(res, 303, { Location: href, 'Set-Cookie': cookies });
    // Chrome may refuse to open an app without a tap.
    const page = problem
      ? { title: 'Back to Light Ops', text: 'You are not signed in.' }
      : { title: 'Almost done', text: 'Light Ops opens by itself. If it does not, tap the button.' };
    return sendPage(res, 200, { ...page, button: 'Open Light Ops', href, jump: true }, { 'Set-Cookie': cookies });
  }

  private page(res: ServerResponse, status: number, title: string, text: string): void {
    sendPage(res, status, { title, text, button: 'Back to Light Ops', href: '/' });
  }

  private async notice(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { payload } = await readObject(req, MAX_NOTICE_BYTES);
    if (typeof payload !== 'string') throw new HttpError('BAD_REQUEST');
    let notice;
    try {
      notice = await this.providers.apple!.readNotice(payload);
    } catch (e) {
      if (e instanceof ProviderUnavailable) throw new HttpError('UNAVAILABLE');
      if (!(e instanceof ProviderRefused)) throw e;
      this.log.warn(`Accounts: a notice that is not from Apple was refused (${e.message})`);
      throw new HttpError('BAD_REQUEST');
    }
    // Both spellings of the second one are in use on Apple's pages.
    if (notice && ['consent-revoked', 'account-deleted', 'account-delete'].includes(notice.type)) {
      const id = await this.storage.deleteBySubject('apple', notice.subject, notice.at);
      if (id) this.logDeleted(id);
    }
    sendEmpty(res, 200, { 'Content-Length': '0' });
  }

  // --- housekeeping ----------------------------------------------------------------------------------------------

  /** Needed after a backup is put back: deploy/oci/accounts.sh looks for this line. Do not change its words. */
  private logDeleted(id: string): void {
    this.log.info(`Account deleted ${id}`);
  }

  private async clean(): Promise<void> {
    if (this.cleaning) return;
    this.cleaning = true;
    try {
      const now = this.clock();
      this.codes.sweep(now);
      await this.revocations.run();
      if (this.storage.ready && now - this.cleanedAt >= EXPIRY_INTERVAL_MS) {
        await this.storage.deleteExpiredSessions(now);
        this.cleanedAt = now;
      }
    } catch (e) {
      if (!(e instanceof StorageUnavailable)) this.log.error(`Accounts: housekeeping failed: ${(e as Error).message}`);
    } finally {
      this.cleaning = false;
    }
  }
}

export const createAccountService = (cfg: AccountConfig, opts: AccountServiceOptions): AccountService => new Accounts(cfg, opts);
