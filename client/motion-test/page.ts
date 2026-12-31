// Small things both kinds of phone need: consent texts, screen kept on, name of the device, start of the motion sensors.

import { createBrowserMotionSensor } from '../src/ar/MotionSensor';
import { h } from '../src/ui/dom';
import { Batcher, HealthCheck, PhoneMotion, type MotionReading, type SensorHealth } from '../src/ar/phoneMotion';
import type { ClockSync } from '../src/ar/clockSync';
import { MT_BATCH_MS, MT_SAMPLE_MS, type WireSample } from '../../shared/motionTest';

/** Operating system and browser with main versions, for example "iOS 18, Safari 18". Nothing that points to a person. */
export function deviceName(ua: string): string {
  const os = /iPhone|iPad/.test(ua)
    ? `iOS ${/OS (\d+)/.exec(ua)?.[1] ?? '?'}`
    : /Android/.test(ua)
      ? `Android ${/Android (\d+)/.exec(ua)?.[1] ?? '?'}`
      : 'Computer';
  const browser =
    /(?:SamsungBrowser)\/(\d+)/.exec(ua)?.[1] !== undefined
      ? `Samsung ${/SamsungBrowser\/(\d+)/.exec(ua)?.[1]}`
      : /(?:Firefox|FxiOS)\/(\d+)/.test(ua)
        ? `Firefox ${/(?:Firefox|FxiOS)\/(\d+)/.exec(ua)?.[1]}`
        : /(?:Chrome|CriOS)\/(\d+)/.test(ua)
          ? `Chrome ${/(?:Chrome|CriOS)\/(\d+)/.exec(ua)?.[1]}`
          : /Version\/(\d+).*Safari/.test(ua)
            ? `Safari ${/Version\/(\d+)/.exec(ua)?.[1]}`
            : 'other browser';
  return `${os}, ${browser}`;
}

/** Keeps the screen on while the page is visible. Returns false where the browser cannot. */
export function keepScreenOn(): () => boolean {
  let lock: WakeLockSentinel | null = null;
  const take = async (): Promise<void> => {
    if (document.visibilityState !== 'visible' || (lock && !lock.released)) return;
    try {
      lock = (await navigator.wakeLock?.request('screen')) ?? null;
    } catch {
      lock = null; // low battery, or not allowed: the page shows a hint
    }
  };
  document.addEventListener('visibilitychange', () => void take());
  void take();
  return () => !!lock && !lock.released;
}

export interface SensorFeed {
  /** Call first thing inside a tap: iPhones ask for permission only then. */
  request(): Promise<unknown>;
  /** A second call only changes where the readings go. */
  start(clock: ClockSync, onBatch: (t0: number, s: WireSample[]) => void): void;
  readonly motion: PhoneMotion;
  readonly latest: MotionReading | null;
  readonly health: SensorHealth;
  readonly screenAngle: number;
}

/** `mayRest`: a filming phone may stand still for minutes (on a tripod), a phone in two hands never does. */
export function createSensorFeed(mayRest = false): SensorFeed {
  const sensor = createBrowserMotionSensor();
  const motion = new PhoneMotion(sensor);
  const batcher = new Batcher();
  const check = new HealthCheck(mayRest);
  let latest: MotionReading | null = null;
  let health: SensorHealth = 'waiting';
  let to: { clock: ClockSync; onBatch: (t0: number, s: WireSample[]) => void } | null = null;
  motion.listen(window);
  return {
    motion,
    get latest() {
      return latest;
    },
    get health() {
      return health;
    },
    get screenAngle() {
      return sensor.screenAngle();
    },
    request: () => sensor.request(),
    start(clock, onBatch) {
      const running = to !== null;
      to = { clock, onBatch };
      if (running) return;
      setInterval(() => {
        // Slightly in the past, between two sensor events: evenly spaced readings instead of "the last one, however old".
        const at = performance.now() - 25;
        latest = sensor.state === 'active' ? motion.read(at) : null;
        health = check.update(sensor.state, latest, performance.now());
        if (latest && health !== 'frozen' && to?.clock.ready) batcher.add(to.clock.toServer(at), latest);
      }, MT_SAMPLE_MS);
      setInterval(() => {
        const b = batcher.take();
        if (b) to?.onBatch(b.t0, b.s);
      }, MT_BATCH_MS);
      // After a pause the turn may have a new zero.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') sensor.clearSamples();
      });
    },
  };
}

export function consent(role: 'player' | 'film'): HTMLElement {
  const items =
    role === 'player'
      ? [
          'After you tap the button and while this page is open, your phone sends how it is turned and tilted, and its compass direction, about 16 times per second.',
          'It goes through our server to the filming phone. The server passes it on and does not keep it. This browser remembers the code of the test, so that this phone gets its letter back.',
          'The filming phone can save it in a file, together with the body points of the people it sees. The file has "Player A", the date and time and the version of your system and browser in it, not the name you type. No pictures, no sound, no location.',
          'It is used only to find out whether Light Ops can recognise players by their movement.',
          'You can stop at any time: close the page. Take part only if you are an adult and agree.',
        ]
      : [
          'Your camera picture stays on this phone. It is never sent and never saved.',
          'A recording holds body points (shoulders, elbows, hands, hips, head) with times, the date and time, the movement of the phones and your marks. Even without pictures it describes how real people move: treat the file as private.',
          'Film only adults who know about the test and agreed, also the people who are not players. Stop when somebody else walks into the picture.',
        ];
  return h('div', { class: 'card', testid: 'consent' }, h('h2', { text: 'What happens with the data' }), h('ul', null, ...items.map((text) => h('li', { text }))));
}

/** The page's own address. The file name keeps an older installed game from answering with its start page (ADR-0043). */
export function pageUrl(code = ''): string {
  return `${location.origin}/motion-test/index.html${code ? `#${code}` : ''}`;
}

/** The browser's storage without exceptions (it can be blocked). */
const storage = (area: () => Storage) => ({
  get(key: string): string {
    try {
      return area().getItem(`motion-test:${key}`) ?? '';
    } catch {
      return '';
    }
  },
  set(key: string, value: string): void {
    try {
      if (value) area().setItem(`motion-test:${key}`, value);
      else area().removeItem(`motion-test:${key}`);
    } catch {
      // Only means that a reload does not come back to the same place.
    }
  },
});
/** For this tab: the filming phone's test. */
export const store = storage(() => sessionStorage);
/** For this phone: a player who opens the link again in a new tab gets the same letter back. */
export const phoneStore = storage(() => localStorage);
