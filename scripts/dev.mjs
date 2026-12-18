#!/usr/bin/env node
// Development runner: the game server (tsx watch, port 8787) and the Vite dev server (HTTPS, proxies
// /ws and /healthz to the game server) side by side, with prefixed output.
// Ctrl-C stops both; if either one exits, the other is stopped too.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const isWindows = process.platform === 'win32';
const tty = Boolean(process.stdout.isTTY);
const paint = (code, s) => (tty && !process.env.NO_COLOR ? `\x1b[${code}m${s}\x1b[0m` : s);

function bin(name) {
  const path = join(root, 'node_modules', '.bin', isWindows ? `${name}.cmd` : name);
  if (!existsSync(path)) {
    console.error(`[dev] ${path} not found: run npm install first.`);
    process.exit(1);
  }
  return path;
}

const children = [];
let shuttingDown = false;
let exitCode = 0;

/** Prefixes every complete line of `stream` and writes it to `out`. */
function pipeLines(stream, prefix, out) {
  let buffered = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buffered += chunk;
    const lines = buffered.split(/\r?\n/);
    buffered = lines.pop() ?? '';
    for (const line of lines) out.write(`${prefix} ${line}\n`);
  });
  stream.on('end', () => {
    if (buffered) out.write(`${prefix} ${buffered}\n`);
    buffered = '';
  });
}

function start(name, colorCode, command, args, extraEnv, stdin) {
  const prefix = paint(colorCode, `[${name}]`);
  const child = spawn(command, args, {
    cwd: root,
    env: { ...process.env, ...(tty ? { FORCE_COLOR: '1' } : {}), ...extraEnv },
    stdio: [stdin, 'pipe', 'pipe'],
    shell: isWindows, // .cmd shims need a shell on Windows
  });
  pipeLines(child.stdout, prefix, process.stdout);
  pipeLines(child.stderr, prefix, process.stderr);
  child.on('error', (err) => {
    console.error(`${prefix} failed to start: ${err.message}`);
    exitCode = 1;
    stopAll();
  });
  child.on('exit', (code, signal) => {
    if (!shuttingDown) {
      console.error(`${prefix} exited (${signal ?? `code ${code}`}); stopping the other process.`);
      exitCode = code ?? 1;
    }
    stopAll();
  });
  children.push(child);
  return child;
}

function stopAll() {
  if (!shuttingDown) shuttingDown = true;
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  }
  if (children.every((c) => c.exitCode !== null || c.signalCode !== null)) process.exit(exitCode);
  // Escalate if a child ignores SIGTERM.
  setTimeout(() => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    process.exit(exitCode);
  }, 4000).unref();
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    if (shuttingDown) return;
    console.log(`\n[dev] ${sig}: stopping server and client...`);
    stopAll();
  });
}

// vite.config.ts proxies /ws and /healthz to this port (GAME_SERVER_PORT, default 8787).
const serverPort = process.env.GAME_SERVER_PORT || '8787';
console.log(`[dev] game server on :${serverPort} (tsx watch), client via Vite (HTTPS unless NO_HTTPS=1)`);
start('server', '35', bin('tsx'), ['watch', 'server/index.ts', '--dev', '--no-qr'], { PORT: serverPort }, 'ignore');
start('client', '36', bin('vite'), process.argv.slice(2), { GAME_SERVER_PORT: serverPort }, 'inherit');
