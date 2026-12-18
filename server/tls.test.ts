import { X509Certificate } from 'node:crypto';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION } from '../shared/constants';
import { createGameServer } from './app';
import { CERT_FILE, KEY_FILE, getSelfSignedCertificate, loadTlsFiles, type TlsCredentials } from './tls';
import { quietLogger, rawRequest, WsTestClient } from './test/helpers';

let dir: string;
let first: TlsCredentials;
const hostnames = ['localhost', 'neontag-test', 'neontag-test.local'];
const ips = ['192.168.1.50', '10.0.0.7', 'fd00::1234'];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'neontag-certs-'));
  first = await getSelfSignedCertificate({ dir, hostnames, ips });
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('self-signed certificate', () => {
  it('is generated with the LAN IPs, loopback and host names as subjectAltNames', () => {
    expect(first.source).toBe('generated');
    const x509 = new X509Certificate(first.cert);
    for (const ip of [...ips, '127.0.0.1', '::1']) expect(x509.checkIP(ip), ip).toBe(ip);
    for (const h of hostnames) expect(x509.checkHost(h, { subject: 'never' }), h).toBe(h);
    expect(x509.checkIP('192.168.1.51')).toBeUndefined();
    expect(x509.ca).toBe(false);
    const days = (new Date(x509.validTo).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(360);
    expect(days).toBeLessThan(370);
    expect(new Date(x509.validFrom).getTime()).toBeLessThan(Date.now());
    expect(first.fingerprint).toBe(x509.fingerprint256);
  });

  it('is cached in the directory (private key not world-readable)', async () => {
    expect((await stat(join(dir, CERT_FILE))).isFile()).toBe(true);
    const keyMode = (await stat(join(dir, KEY_FILE))).mode & 0o777;
    expect(keyMode & 0o077).toBe(0);
    const again = await getSelfSignedCertificate({ dir, hostnames, ips: [ips[0]!] });
    expect(again.source).toBe('cache');
    expect(again.cert).toBe(first.cert);
  });

  it('is regenerated when a new LAN address appears or expiry is near', async () => {
    const moved = await getSelfSignedCertificate({ dir, hostnames, ips: [...ips, '172.20.10.2'] });
    expect(moved.source).toBe('generated');
    expect(moved.fingerprint).not.toBe(first.fingerprint);
    expect(new X509Certificate(moved.cert).checkIP('172.20.10.2')).toBe('172.20.10.2');
    const later = await getSelfSignedCertificate({
      dir,
      hostnames,
      ips,
      now: new Date(Date.now() + 360 * 86_400_000),
    });
    expect(later.source).toBe('generated');
  });

  it('loadTlsFiles reads user files and rejects a key that does not match', async () => {
    const certPath = join(dir, 'user.crt');
    const keyPath = join(dir, 'user.key');
    await writeFile(certPath, first.cert);
    await writeFile(keyPath, first.key);
    const loaded = await loadTlsFiles(certPath, keyPath);
    expect(loaded.source).toBe('files');
    expect(loaded.fingerprint).toBe(first.fingerprint);
    const current = await getSelfSignedCertificate({ dir, hostnames, ips: [...ips, '172.20.10.2'] });
    await writeFile(keyPath, current.key);
    if (current.fingerprint !== first.fingerprint) {
      await expect(loadTlsFiles(certPath, keyPath)).rejects.toThrow(/does not match/);
    }
    await expect(loadTlsFiles(join(dir, 'missing.crt'), keyPath)).rejects.toThrow();
  });
});

describe('HTTPS mode', () => {
  it('serves /healthz and WSS with the self-signed certificate (verified against it as CA)', async () => {
    const server = createGameServer({ tls: first, tickMs: 0, keepaliveMs: 0, logger: quietLogger });
    const { port } = await server.listen(0, '127.0.0.1');
    try {
      expect(server.secure).toBe(true);
      const res = await rawRequest(port, '/healthz', { tls: { ca: first.cert } });
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body.toString())).toMatchObject({ ok: true, rooms: 0, players: 0 });

      const c = await WsTestClient.connect(`wss://localhost:${port}/ws`, { ca: first.cert });
      c.send({ t: 'create', v: PROTOCOL_VERSION, name: 'Secure' });
      expect((await c.next('welcome')).room.players[0]?.name).toBe('Secure');
      await c.close();
    } finally {
      await server.close();
    }
  });
});
