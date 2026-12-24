import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { generate } from '../../scripts/motion-test/generate';
import { BODY_POINTS, FIT_LIMIT } from '../../shared/motionMatch';
import { PERSON_HEAD, POINT_SCALE } from '../../shared/motionTest';
import { LiveCompare } from './liveCompare';
import { relayUrl } from './link';
import { deviceName } from './page';

describe('page helpers', () => {
  it('names a device by system and browser only', () => {
    expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1')).toBe('iOS 18, Safari 18');
    expect(deviceName('Mozilla/5.0 (Linux; Android 14; SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36')).toBe('Android 14, Chrome 130');
    expect(deviceName('Mozilla/5.0 (Linux; Android 13; SAMSUNG SM) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36')).toBe('Android 13, Samsung 25');
  });

  it('uses the relay of the server the page came from', () => {
    expect(relayUrl({ protocol: 'https:', host: 'example.org' })).toBe('wss://example.org/motion-test/ws');
  });
});

describe('LiveCompare', () => {
  it('finds the right phone for made-up people and stays quick', () => {
    const rec = generate({ seed: 41, minutes: 1.5, hands: 'follow', players: 3, bystanders: 2 });
    let now = 0;
    const live = new LiveCompare(rec.film.fovLongDeg, () => now);
    const spans = new Map(rec.truth.map((m) => [m[1], m[2]]));
    let right = 0, wrong = 0, row = 0;
    const feed = (list: typeof rec.film.samples, slot: number | null, from: number, to: number): void => {
      const part = list.filter((s) => s[0] > from && s[0] <= to);
      if (part.length) live.addPhone(slot, part[0][0], part.map((s) => [s[0] - part[0][0], s[1], s[2], s[3], s[4]]));
    };
    for (let i = 0, last = 0; i < rec.frames.t.length; i++) {
      const t = rec.frames.t[i];
      if (t - last >= 250) {
        feed(rec.film.samples, null, last, t);
        for (const p of rec.phones) feed(p.samples, p.slot, last, t);
        last = t;
      }
      const people = [];
      for (; row < rec.people.length && rec.people[row][0] === i; row++) {
        const r = rec.people[row];
        const landmarks = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, v: 0 }));
        BODY_POINTS.forEach((b, k) => {
          const o = PERSON_HEAD + 4 * k;
          landmarks[b] = { x: r[o] / POINT_SCALE, y: r[o + 1] / POINT_SCALE, z: r[o + 2] / POINT_SCALE, v: r[o + 3] / 100 };
        });
        people.push({ id: r[1], landmarks });
      }
      live.addFrame(t, 1280, 720, people);
      now = t;
      if (i % 100 !== 99) continue;
      for (const [id, body] of live.people) {
        if (now - body[body.length - 1].t > 300) continue;
        const best = live.compare(id, body, now - 450).best;
        const who = spans.get(id);
        if (!best || best.score < FIT_LIMIT || typeof who !== 'number') continue;
        if (best.slot === who) right++;
        else wrong++;
      }
    }
    expect(right).toBeGreaterThan(5);
    expect(wrong).toBeLessThanOrEqual(right * 0.15);
  });
});

describe('service worker', () => {
  function answers(url: string, mode = 'navigate'): boolean {
    let onFetch: ((e: unknown) => void) | undefined;
    const self = {
      addEventListener: (t: string, f: (e: unknown) => void) => {
        if (t === 'fetch') onFetch = f;
      },
      location: new URL('https://example.org/sw.js'),
      registration: {}, clients: {}, skipWaiting: () => undefined,
    };
    const pending = new Promise(() => undefined);
    const ctx = createContext({ self, URL, Request, Response, Headers, console, Promise, setTimeout, caches: { open: () => pending, match: () => pending, keys: () => pending }, fetch: () => pending, location: self.location });
    runInContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), ctx);
    let answered = false;
    onFetch?.({
      request: { url, method: 'GET', mode, headers: new Headers(), destination: mode === 'navigate' ? 'document' : 'script' },
      respondWith: () => (answered = true), waitUntil: () => undefined, preloadResponse: Promise.resolve(undefined),
    });
    return answered;
  }

  it('leaves the test page and its files to the network, and still answers the game', () => {
    expect(answers('https://example.org/')).toBe(true);
    expect(answers('https://example.org/join/ABCD')).toBe(true);
    for (const p of ['/motion-test', '/motion-test/', '/motion-test/index.html']) expect(answers(`https://example.org${p}`), p).toBe(false);
    expect(answers('https://example.org/motion-test/assets/x.js', 'no-cors')).toBe(false);
  });
});
