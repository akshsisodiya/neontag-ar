import type { SkiaContext } from '../src/draw/skiaCanvas';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadSavedSignature, loadSettings, saveSignature, storeSettings, Connection, RoomStore, readRelaunch, DESCRIPTOR_LENGTH } from '../src/logic';
import type { SocketLike } from '../src/logic';
import { parseServer, socketUrl } from '../src/platform/server';
import { singleWindowSlotLock } from '../src/platform/slotLock';
import { createStorage } from '../src/platform/storage';
import { named, radius } from '../src/theme/tokens';

function memoryStorage() {
  const map = new Map<string, string>();
  return createStorage({
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => (map.set(k, v), true),
    removeItem: (k) => map.delete(k),
  });
}

it('stores settings and the outfit signature like the web app', () => {
  const storage = memoryStorage();
  storeSettings({ ...loadSettings(storage), name: 'Asha', leftHanded: true }, storage);
  expect(loadSettings(storage)).toMatchObject({ name: 'Asha', leftHanded: true, model: 'lite' });
  const signature = new Array<number>(DESCRIPTOR_LENGTH).fill(0.25);
  expect(saveSignature({ signature, swatch: '#aabbcc' }, storage)).toBe(true);
  expect(loadSavedSignature(storage)?.swatch).toBe('#aabbcc');
});

it('takes the room slot back after the app was closed', async () => {
  const storage = memoryStorage();
  const now = Date.now();
  storage.setItem('neontag.session.last', JSON.stringify({ code: 'ABCD', playerId: 'p1', token: 't1', lastConnectedAt: now - 1000 }));
  expect(readRelaunch(storage, now)).not.toBeNull();
  const sent: string[] = [];
  const sock: SocketLike = {
    readyState: 1,
    send: (d) => sent.push(d),
    close: () => undefined,
    onopen: null,
    onclose: null,
    onmessage: null,
    onerror: null,
  };
  const conn = new Connection('wss://example.test/ws', { socketFactory: () => sock });
  const store = new RoomStore(conn, { storage: null, relaunchStorage: storage, slotLock: singleWindowSlotLock });
  conn.connect();
  sock.onopen?.();
  await Promise.resolve();
  await Promise.resolve();
  expect(sent.map((s) => JSON.parse(s) as { t: string })).toContainEqual(expect.objectContaining({ t: 'resume', token: 't1' }));
  expect(store.resuming).toBe(true);
  conn.close();
});

it('accepts server addresses and refuses clear text in release builds', () => {
  expect(parseServer(' Neontag-AR.onrender.com ', false)).toBe('https://neontag-ar.onrender.com');
  expect(parseServer('http://192.168.1.20:8787/', true)).toBe('http://192.168.1.20:8787');
  expect(parseServer('http://192.168.1.20:8787', false)).toBeNull();
  for (const bad of ['', 'https://', 'ftp://x.test', 'https://a b', 'https://user@x.test', 'https://x.test/path', 'x.test:99999']) {
    expect(parseServer(bad, true)).toBeNull();
  }
  expect(socketUrl('https://neontag-ar.onrender.com')).toBe('wss://neontag-ar.onrender.com/ws');
  expect(socketUrl('http://192.168.1.20:8787')).toBe('ws://192.168.1.20:8787/ws');
});

it('keeps the theme equal to the web design tokens', () => {
  const css = readFileSync(path.join(__dirname, '../../client/src/ui/styles.css'), 'utf8');
  const names: Record<string, string> = { accentSoft: 'accent-soft', accentLine: 'accent-line', accentFill: 'accent-fill', onAccent: 'on-accent', onAccent2: 'on-accent-2', warnLine: 'warn-line', dangerLine: 'danger-line', hudPanel: 'hud-panel', hudBorder: 'hud-border' };
  for (const [key, value] of Object.entries(named)) {
    const name = names[key] ?? key.replace(/(\d)$/, '-$1');
    expect(css).toContain(`--${name}: ${value};`);
  }
  expect(css).toContain(`--r-sm: ${radius.sm}px;`);
  expect(css).toContain(`--r: ${radius.md}px;`);
  expect(css).toContain(`--r-lg: ${radius.lg}px;`);
});

/** Everything that types/web-only.d.ts promises to the web code exists on the app's canvas: this line does not compile otherwise. */
type Missing = Exclude<keyof CanvasRenderingContext2D, keyof SkiaContext>;
const nothingMissing: [Missing] extends [never] ? true : Missing = true;
it('the canvas of the app has every part of Canvas 2D that the web code uses', () => expect(nothingMissing).toBe(true));
