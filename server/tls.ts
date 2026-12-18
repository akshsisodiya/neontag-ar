// TLS credentials for LAN play: phones only allow camera access on secure origins, so the server
// can run HTTPS with user-provided files (TLS_CERT / TLS_KEY) or an auto-generated self-signed
// certificate (selfsigned 5.x, async) that is cached on disk and regenerated when the machine's
// addresses change or it is about to expire.

import { X509Certificate, createPrivateKey } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generate } from 'selfsigned';

export interface TlsCredentials {
  cert: string;
  key: string;
  /** 'files' = TLS_CERT/TLS_KEY, 'cache' = reused self-signed cert, 'generated' = freshly created. */
  source: 'files' | 'cache' | 'generated';
  certPath: string;
  keyPath: string;
  /** SHA-256 fingerprint of the certificate. */
  fingerprint: string;
  validTo: Date;
}

export interface SelfSignedOptions {
  /** Cache directory (the project's certs/). */
  dir: string;
  /** DNS names the certificate must cover. */
  hostnames: readonly string[];
  /** IP addresses the certificate must cover. */
  ips: readonly string[];
  /** Override "now" (tests). */
  now?: Date;
}

export const CERT_FILE = 'neontag-selfsigned.crt';
export const KEY_FILE = 'neontag-selfsigned.key';
const VALIDITY_DAYS = 365;
/** Regenerate when fewer days than this remain. */
const RENEW_BEFORE_DAYS = 14;
const DAY_MS = 86_400_000;

export async function loadTlsFiles(certPath: string, keyPath: string): Promise<TlsCredentials> {
  const [cert, key] = await Promise.all([readFile(certPath, 'utf8'), readFile(keyPath, 'utf8')]);
  const x509 = new X509Certificate(cert);
  if (!x509.checkPrivateKey(createPrivateKey(key))) {
    throw new Error(`TLS key ${keyPath} does not match certificate ${certPath}`);
  }
  return { cert, key, source: 'files', certPath, keyPath, fingerprint: x509.fingerprint256, validTo: new Date(x509.validTo) };
}

/** True when the cached certificate is usable for these names/addresses at `now`. */
function covers(x509: X509Certificate, hostnames: readonly string[], ips: readonly string[], now: Date): boolean {
  const validTo = new Date(x509.validTo).getTime();
  const validFrom = new Date(x509.validFrom).getTime();
  if (!(validFrom <= now.getTime() && validTo - now.getTime() > RENEW_BEFORE_DAYS * DAY_MS)) return false;
  for (const h of hostnames) if (x509.checkHost(h, { subject: 'never' }) === undefined) return false;
  for (const ip of ips) if (x509.checkIP(ip) === undefined) return false;
  return true;
}

/** Returns the cached self-signed certificate, or generates (and caches) a new one. */
export async function getSelfSignedCertificate(opts: SelfSignedOptions): Promise<TlsCredentials> {
  const now = opts.now ?? new Date();
  const certPath = join(opts.dir, CERT_FILE);
  const keyPath = join(opts.dir, KEY_FILE);
  const hostnames = [...new Set(opts.hostnames)];
  const ips = [...new Set(['127.0.0.1', '::1', ...opts.ips])];

  try {
    const [cert, key] = await Promise.all([readFile(certPath, 'utf8'), readFile(keyPath, 'utf8')]);
    const x509 = new X509Certificate(cert);
    if (covers(x509, hostnames, ips, now) && x509.checkPrivateKey(createPrivateKey(key))) {
      return { cert, key, source: 'cache', certPath, keyPath, fingerprint: x509.fingerprint256, validTo: new Date(x509.validTo) };
    }
  } catch {
    // Missing or unreadable cache: generate below.
  }

  // Back-date by a day so phones with a slightly wrong clock still accept it.
  const notBeforeDate = new Date(now.getTime() - DAY_MS);
  const notAfterDate = new Date(now.getTime() + VALIDITY_DAYS * DAY_MS);
  const pems = await generate([{ name: 'commonName', value: 'NeonTag AR (local)' }], {
    keyType: 'rsa',
    keySize: 2048,
    algorithm: 'sha256',
    notBeforeDate,
    notAfterDate,
    extensions: [
      { name: 'basicConstraints', cA: false, critical: true },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [
          ...hostnames.map((value) => ({ type: 2 as const, value })),
          ...ips.map((ip) => ({ type: 7 as const, ip })),
        ],
      },
    ],
  });

  await mkdir(opts.dir, { recursive: true });
  // Write to temp files and rename so a crash never leaves a half-written pair.
  await writeFile(`${keyPath}.tmp`, pems.private, { mode: 0o600 });
  await writeFile(`${certPath}.tmp`, pems.cert, { mode: 0o644 });
  await rename(`${keyPath}.tmp`, keyPath);
  await rename(`${certPath}.tmp`, certPath);
  await chmod(keyPath, 0o600).catch(() => undefined);

  const x509 = new X509Certificate(pems.cert);
  return {
    cert: pems.cert,
    key: pems.private,
    source: 'generated',
    certPath,
    keyPath,
    fingerprint: x509.fingerprint256,
    validTo: new Date(x509.validTo),
  };
}
