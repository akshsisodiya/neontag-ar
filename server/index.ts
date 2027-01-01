// Light Ops game server entry point / CLI (SPEC §4.1).
//
//   PORT=8787 HOST=0.0.0.0 STATIC_DIR=dist/client node dist/server/index.mjs [--https]
//
// Serves the built PWA, the game WebSocket (/ws) and /healthz. With --https (or HTTPS=1) it uses
// TLS_CERT/TLS_KEY or a cached self-signed certificate so phones on the LAN can use their camera.

import { existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAccountService } from './account';
import { createGameServer, type GameServer } from './app';
import { findProjectRoot, parseConfig, USAGE, type ServerConfig } from './config';
import { certificateIps, getLanAddresses, lanUrls, localHostnames, type LanAddress } from './lan';
import { renderTerminalQr } from './qr';
import type { Logger } from './RoomManager';
import { getSelfSignedCertificate, loadTlsFiles, type TlsCredentials } from './tls';

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: string, s: string): string => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s: string): string => paint('1', s);
const cyan = (s: string): string => paint('36', s);
const dim = (s: string): string => paint('2', s);
const yellow = (s: string): string => paint('33', s);

function timestamp(): string {
  return new Date().toISOString().slice(11, 19);
}

const consoleLogger: Logger = {
  info: (msg) => console.log(`${dim(timestamp())} ${msg}`),
  warn: (msg) => console.warn(`${dim(timestamp())} ${yellow('warn')} ${msg}`),
  error: (msg, e) => console.error(`${dim(timestamp())} ${paint('31', 'error')} ${msg}`, e ?? ''),
};

function isWildcardHost(host: string): boolean {
  return host === '0.0.0.0' || host === '::' || host === '[::]';
}

function printBanner(
  cfg: ServerConfig,
  port: number,
  lan: readonly LanAddress[],
  tls: TlsCredentials | null,
  root: string,
): void {
  const proto = tls ? 'https' : 'http';
  const wsProto = tls ? 'wss' : 'ws';
  const networkUrls = isWildcardHost(cfg.host) ? lanUrls(proto, port, lan) : [`${proto}://${cfg.host}:${port}`];
  const out: string[] = [''];
  out.push(`  ${bold(cyan('Light Ops'))} game server ${dim(`(${proto.toUpperCase()})`)}`);
  out.push('');
  out.push(`  ${bold('Local:')}     ${cyan(`${proto}://localhost:${port}`)}`);
  for (const url of networkUrls) out.push(`  ${bold('Network:')}   ${cyan(url)}`);
  if (networkUrls.length === 0) out.push(`  ${bold('Network:')}   ${dim('no LAN address found')}`);
  out.push(`  ${bold('Game WS:')}   ${wsProto}://<host>:${port}/ws   ${dim('health:')} /healthz`);
  if (cfg.dev) {
    out.push(`  ${bold('Client:')}    served by Vite (see the [client] lines), which proxies /ws and /healthz here`);
    out.push('');
    out.push(`  On your phone (same Wi-Fi) open Vite's HTTPS "Network" URL (port 5173) and accept the certificate warning.`);
    console.log(out.join('\n') + '\n');
    return;
  }
  const staticOk = existsSync(join(cfg.staticDir, 'index.html'));
  out.push(
    `  ${bold('Client:')}    ${cfg.staticDir}${staticOk ? '' : `  ${yellow('(not built: run `npm run build:client`)')}`}`,
  );
  if (tls) {
    const where = tls.source === 'files' ? tls.certPath : relative(root, tls.certPath) || tls.certPath;
    const how = tls.source === 'files' ? 'from TLS_CERT/TLS_KEY' : tls.source === 'cache' ? 'self-signed, cached' : 'self-signed, generated';
    out.push(`  ${bold('TLS cert:')}  ${where} ${dim(`(${how}, valid to ${tls.validTo.toISOString().slice(0, 10)})`)}`);
    out.push('');
    if (tls.source !== 'files') {
      out.push(`  On your phone (same Wi-Fi) open the Network URL and accept the certificate warning:`);
      out.push(`    Android Chrome: "Advanced" -> "Proceed to ..."   iOS Safari: "Show Details" -> "visit this website"`);
    } else {
      out.push(`  On your phone (same Wi-Fi) open the Network URL.`);
    }
  } else if (networkUrls.length > 0) {
    out.push('');
    out.push(`  ${yellow('Phones only allow the camera over HTTPS:')} restart with ${bold('--https')} (or ${bold('npm run lan')}).`);
  }
  console.log(out.join('\n'));
  const qrUrl = networkUrls[0];
  if (tls && qrUrl && cfg.qr && process.stdout.isTTY) {
    console.log(`\n  Scan to open ${qrUrl}:\n`);
    console.log(
      renderTerminalQr(qrUrl)
        .split('\n')
        .map((l) => `  ${l}`)
        .join('\n'),
    );
  }
  console.log('');
}

function installShutdown(server: GameServer): void {
  let stopping = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (stopping) {
      console.log('Forced exit.');
      process.exit(1);
    }
    stopping = true;
    console.log(`\n${signal} received: closing connections...`);
    const force = setTimeout(() => process.exit(1), 5000);
    force.unref();
    server.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function main(): Promise<void> {
  const root = findProjectRoot(dirname(fileURLToPath(import.meta.url)));
  const parsed = parseConfig(process.argv.slice(2), process.env, root);
  if (!parsed.ok) {
    if ('help' in parsed) {
      console.log(USAGE);
      return;
    }
    console.error(parsed.error);
    process.exitCode = 2;
    return;
  }
  const cfg = parsed.config;
  const lan = getLanAddresses();

  let tls: TlsCredentials | null = null;
  if (cfg.https) {
    tls =
      cfg.tlsCert && cfg.tlsKey
        ? await loadTlsFiles(cfg.tlsCert, cfg.tlsKey)
        : await getSelfSignedCertificate({
            dir: join(root, 'certs'),
            hostnames: localHostnames(),
            ips: certificateIps(lan),
          });
  }

  if (cfg.bonusConfig) {
    consoleLogger.warn(
      `NEONTAG_TEST_HOOKS is set: bonus test overrides active ${JSON.stringify(cfg.bonusConfig)}. Never set this in production.`,
    );
  }
  for (const warning of cfg.warnings) consoleLogger.warn(warning);
  if (cfg.accounts) {
    const providers = [cfg.accounts.apple && 'Apple', cfg.accounts.google && 'Google'].filter(Boolean).join(' and ');
    consoleLogger.info(`Sign-in with ${providers} at ${cfg.accounts.origin}`);
    if (cfg.accounts.testProviderUrl) consoleLogger.warn('Sign-in uses PRETENDED providers: anybody can be anybody. Only for tests.');
  }
  const server = createGameServer({
    staticDir: cfg.staticDir,
    tls,
    logger: consoleLogger,
    bonusConfig: cfg.bonusConfig,
    commit: cfg.commit,
    clientAddress: cfg.clientAddress,
    accounts: cfg.accounts && createAccountService(cfg.accounts, { logger: consoleLogger, clientAddress: cfg.clientAddress }),
  });
  const addr = await server.listen(cfg.port, cfg.host);
  printBanner(cfg, addr.port, lan, tls, root);
  installShutdown(server);
}

process.on('unhandledRejection', (reason) => consoleLogger.error('Unhandled promise rejection', reason));

main().catch((e: unknown) => {
  const code = (e as NodeJS.ErrnoException | null)?.code;
  if (code === 'EADDRINUSE') console.error(`Port already in use. Stop the other server or set PORT.`);
  else console.error(e);
  process.exit(1);
});
