// The pages /privacy and /support (ADR-0047): plain files that open for everybody, and that keep saying what the code does.
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { AddressLimits } from '../../../server/addressLimits';
import { createGameServer } from '../../../server/app';
import { DEFAULT_SERVER, PRIVACY_URL, SUPPORT_URL } from '../../../mobile/src/platform/server';
import { placeLabel } from './format';
import { motionRefused } from './motionConsent';

const read = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const pages = { privacy: read('client/public/privacy/index.html'), support: read('client/public/support/index.html') };

describe('the pages for the stores', () => {
  it('are served with and without a slash, always checked for a newer text', async () => {
    const server = createGameServer({ staticDir: new URL('../../public', import.meta.url).pathname, tickMs: 0, keepaliveMs: 0 });
    const { port } = await server.listen(0, '127.0.0.1');
    try {
      for (const [name, html] of Object.entries(pages)) {
        for (const path of [`/${name}`, `/${name}/`]) {
          const res = await fetch(`http://127.0.0.1:${port}${path}`);
          expect([res.status, res.headers.get('cache-control'), await res.text()], path).toEqual([200, 'no-cache', html]);
        }
      }
    } finally {
      await server.close();
    }
  });

  it('are the addresses the native app opens', () => {
    expect([PRIVACY_URL, SUPPORT_URL]).toEqual([`${DEFAULT_SERVER}/privacy/`, `${DEFAULT_SERVER}/support/`]);
  });

  it('come from the network, not from the installed app', () => {
    let onFetch: ((e: unknown) => void) | undefined;
    const location = new URL('https://example.org/sw.js');
    const pending = new Promise(() => undefined);
    const self = { addEventListener: (t: string, f: (e: unknown) => void) => { if (t === 'fetch') onFetch = f; }, location };
    const ctx = createContext({ self, location, URL, Request, Response, Headers, console, caches: { open: () => pending }, fetch: () => pending });
    runInContext(read('client/public/sw.js'), ctx);
    const answered = (path: string): boolean => {
      let yes = false;
      onFetch?.({ request: { url: `https://example.org${path}`, method: 'GET', mode: 'navigate', headers: new Headers() }, respondWith: () => (yes = true), waitUntil: () => undefined });
      return yes;
    };
    expect(['/', '/privacyx', '/join/ABCD', '/apix'].map(answered)).toEqual([true, true, true, true]);
    // Sign-in: the saved start page must not answer for the server.
    expect(['/api/auth/options', '/auth/start/apple', '/auth/callback/google'].map(answered)).toEqual([false, false, false]);
    expect(['/privacy', '/privacy/', '/support', '/support/', '/support/index.html'].map(answered)).toEqual([false, false, false, false, false]);
  });

  it('need no script, load nothing from elsewhere and name nobody', () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/<script|<img|<iframe|@import|url\(/i);
      expect([...html.matchAll(/<link [^>]*href="([^"]+)"/g)].map((m) => m[1])).toEqual(['/icons/favicon-32.png']);
      expect(html).not.toMatch(/mailto:|[\w.]+@[\w-]+\.\w|NeonTag/);
    }
  });
});

describe('what the privacy page says', () => {
  it('is still true for the server log: no names, colours, movement or addresses', () => {
    const calls = ['server/RoomManager.ts', 'server/Room.ts', 'server/app.ts', 'server/motionTest.ts'].flatMap((f) => [...read(f).matchAll(/\blog\.(?:info|warn|error)\((.*)\);/g)].map((m) => m[1]));
    // A new line in the log: look whether the page is still right, then add it here.
    expect(calls.sort()).toEqual([
      "'terminating a client that does not read its messages'",
      '`Error during ${what}`, e',
      '`Error handling "${parsed.msg.t}"`, e',
      '`HTTP ${req.method ?? \'?\'} ${req.url ?? \'\'} failed`, e',
      '`client ${this.addresses.tag(address)}: ${what}`',
      '`room ${code} created (${this.rooms.size} rooms)`',
      '`room ${entry.room.code} deleted (${this.rooms.size} rooms)`',
      '`websocket error: ${e.message}`)',
      'msg',
    ]);
  });

  it('is still true for IP addresses: in memory for a short time, and a code in the log', () => {
    const limits = new AddressLimits();
    const socket = { inRoom: false };
    limits.takeCreate('203.0.113.7', 0);
    limits.connect('203.0.113.7', socket, 0);
    limits.disconnect('203.0.113.7', socket);
    limits.sweep(60_000);
    expect(limits.size).toBe(0);
    expect(limits.tag('203.0.113.7')).not.toBe(new AddressLimits().tag('203.0.113.7'));
    expect(pages.privacy).toContain('keeps your IP address in memory while you are connected');
    expect(pages.privacy).toContain('a short code instead of the address');
  });

  it('is still true for movement: the apps need a yes, in browsers only a phone that has a question can say no', () => {
    const refused = (permission: 'denied' | 'not_needed'): boolean =>
      motionRefused({ motion: { permission }, settings: { motionRefused: true } } as Parameters<typeof motionRefused>[0]);
    expect([refused('denied'), refused('not_needed')]).toEqual([true, false]);
    const app = (permission: 'unknown' | 'denied' | 'granted'): boolean =>
      motionRefused({ motion: { permission, askedByGame: true }, settings: { motionRefused: false } } as Parameters<typeof motionRefused>[0]);
    expect([app('unknown'), app('denied'), app('granted')]).toEqual([true, true, false]);
    expect(pages.privacy).toContain('The Android and iPhone apps ask you first: without a yes it is not sent');
    // The iPhone side only ever adds readings without north. When it gets a compass, change the page.
    expect(read('mobile/modules/neontag-native/ios/MotionController.swift')).not.toContain('.absolute');
    expect(pages.privacy).toContain('The iPhone app sends no compass direction');
    expect(pages.privacy).toContain('if you say no, it is not sent');
    expect(pages.privacy).toContain('it is sent without a question');
    expect(pages.privacy).toContain(`sets <em>Place</em> to "${placeLabel('private')}"`);
  });

  it('is still true for accounts, switched on or not (ADR-0059)', () => {
    const tables = read('server/account/migrations.ts');
    const accounts = /CREATE TABLE accounts \(([\s\S]*?)\n\s*\)/.exec(tables)?.[1] ?? '';
    // Another column: look whether the page is still right, then add it here.
    expect([...accounts.matchAll(/^\s*([a-z_]+) (?:uuid|text|smallint|integer|bigint|bytea|timestamptz)/gm)].map((m) => m[1])).toEqual(COLUMNS);
    expect(tables).not.toMatch(/email|address|signature/i);
    expect(pages.privacy).toContain('Signing in is switched on only where the app shows <em>Sign in</em>');
    for (const label of [SIGN_IN_ENTRY_TEXT, ACCOUNT_TITLE, DELETE_LABEL]) for (const html of Object.values(pages)) expect(html).toContain(`<em>${label}</em>`);
  });

  it('is still true for the camera library: it reports its use to Google', () => {
    const bundle = read('node_modules/@mediapipe/tasks-vision/vision_bundle.mjs');
    expect(bundle).toContain('https://odml.pa.googleapis.com/v1/log');
    expect(pages.privacy).toContain('What goes to Google');
  });
});
