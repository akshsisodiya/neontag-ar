// App Store Connect: the four values the owner saves on GitHub, and the few questions we ask Apple's API.
// https://developer.apple.com/documentation/appstoreconnectapi/generating-tokens-for-api-requests
import { createPrivateKey, sign } from 'node:crypto';

export const API = 'https://api.appstoreconnect.apple.com';

/** Names of the secrets in the GitHub environment `release`, with what a value looks like. */
export const SECRETS = {
  APPLE_TEAM_ID: { form: /^[A-Z0-9]{10}$/, looks: '10 capital letters and digits' },
  APP_STORE_CONNECT_KEY_ID: { form: /^[A-Z0-9]{10}$/, looks: '10 capital letters and digits' },
  APP_STORE_CONNECT_ISSUER_ID: { form: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i, looks: 'five groups of letters and digits with hyphens between them' },
  APP_STORE_CONNECT_PRIVATE_KEY: { form: null, looks: 'the whole text of the .p8 file, from BEGIN PRIVATE KEY to END PRIVATE KEY' },
};

/** The private key with its line breaks; null when it is not the P-256 key of a .p8 file. */
export function parsePrivateKey(text) {
  const m = /-----BEGIN PRIVATE KEY-----([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----/.exec(text ?? '');
  if (!m) return null;
  // Phones and forms like to replace the line breaks by spaces.
  const body = m[1].replace(/\s+/g, '').match(/.{1,64}/g)?.join('\n') ?? '';
  const pem = `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`;
  try {
    return createPrivateKey(pem).asymmetricKeyDetails?.namedCurve === 'prime256v1' ? pem : null;
  } catch {
    return null;
  }
}

/** { teamId, keyId, issuerId, privateKey }, or an error with every name that is missing or looks wrong. Never says a value. */
export function readSecrets(env) {
  const value = (name) => env[name]?.trim() ?? '';
  const names = Object.keys(SECRETS);
  const missing = names.filter((n) => !value(n));
  const privateKey = parsePrivateKey(value('APP_STORE_CONNECT_PRIVATE_KEY'));
  const wrong = names.filter((n) => value(n) && !(SECRETS[n].form ? SECRETS[n].form.test(value(n)) : privateKey));
  const problems = [
    ...(missing.length ? [`Missing secrets: ${missing.join(', ')}.`] : []),
    ...wrong.map((n) => `The secret ${n} does not look right. Expected: ${SECRETS[n].looks}.`),
  ];
  if (problems.length) throw new Error(`${problems.join(' ')} Save them in the GitHub environment "release": docs/testflight.md, step 3. Nothing was built or sent.`);
  return { teamId: value('APPLE_TEAM_ID'), keyId: value('APP_STORE_CONNECT_KEY_ID'), issuerId: value('APP_STORE_CONNECT_ISSUER_ID'), privateKey };
}

/** A token for a few minutes (Apple allows 20). */
export function apiToken({ keyId, issuerId, privateKey }, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const text = `${part({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${part({ iss: issuerId, iat, exp: iat + 600, aud: 'appstoreconnect-v1' })}`;
  return `${text}.${sign('sha256', Buffer.from(text), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

export class AppStoreConnect {
  constructor(secrets, base = API) {
    this.secrets = secrets;
    this.base = base;
  }

  async get(path, query = {}) {
    const url = new URL(path, this.base);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${apiToken(this.secrets)}` }, signal: AbortSignal.timeout(30_000) });
    if (res.ok) return res.json();
    const errors = (await res.json().catch(() => null))?.errors ?? [];
    const codes = errors.map((e) => e.code).join(', ');
    if (res.status === 401) {
      throw new Error('Apple does not accept the key. Key ID, Issuer ID and the .p8 file have to belong together, and the key must not be revoked (docs/testflight.md, steps 1 and 3).');
    }
    if (/AGREEMENT/.test(codes)) {
      throw new Error('Apple waits for an agreement. Sign in at https://developer.apple.com/account and https://appstoreconnect.apple.com and accept what is shown there, then start again.');
    }
    if (res.status === 403) throw new Error(`Apple refuses this key (${codes || 403}). The key needs the access "Admin" (docs/testflight.md, step 1).`);
    throw new Error(`App Store Connect answered ${res.status}${codes ? ` (${codes})` : ''}. Try again later.`);
  }

  /** Apple's number of the app with this bundle ID. */
  async appId(bundleId) {
    const { data } = await this.get('/v1/apps', { 'filter[bundleId]': bundleId, 'fields[apps]': 'bundleId' });
    const app = data.find((a) => a.attributes.bundleId === bundleId); // the filter also finds longer IDs
    if (!app) throw new Error(`App Store Connect has no app with the bundle ID ${bundleId} for this key. Is the key from the right account?`);
    return app.id;
  }

  /** The highest build number that Apple knows; 0 when there is none. */
  async highestBuild(appId) {
    const { data } = await this.get('/v1/builds', { 'filter[app]': appId, 'fields[builds]': 'version', sort: '-uploadedDate', limit: '200' });
    return Math.max(0, ...data.map((b) => Number.parseInt(b.attributes.version, 10) || 0));
  }
}
