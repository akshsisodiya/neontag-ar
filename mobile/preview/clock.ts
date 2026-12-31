// Time in the preview page stands still until a scene moves it on: timers, animation frames, Date and performance.now() follow this clock,
// so the same scene gives the same picture on every machine. Import it before anything else.

const real = {
  frame: window.requestAnimationFrame.bind(window),
  timeout: window.setTimeout.bind(window),
};
/** A usual moment: the shown clock times and the server's times start here. */
const START = Date.UTC(2026, 0, 15, 18, 30, 0);
const FRAME_MS = 1000 / 60;

interface Timer {
  at: number;
  every: number | null;
  run(): void;
}
let now = 1000;
let nextId = 1;
const timers = new Map<number, Timer>();
let frames = new Map<number, (t: number) => void>();

const plan = (cb: unknown, ms: unknown, args: unknown[], repeat: boolean): number => {
  const wait = Math.max(0, Number(ms) || 0);
  const id = nextId++;
  timers.set(id, { at: now + wait, every: repeat ? Math.max(1, wait) : null, run: () => (cb as (...a: unknown[]) => void)(...args) });
  return id;
};
const forget = (id: unknown): void => void timers.delete(id as number);

const RealDate = Date;
class PreviewDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(START + now);
    else super(...(args as [number]));
  }
  static override now(): number {
    return START + now;
  }
}

let seed = 20260115;
Object.assign(window, {
  setTimeout: (cb: unknown, ms?: unknown, ...args: unknown[]) => plan(cb, ms, args, false),
  setInterval: (cb: unknown, ms?: unknown, ...args: unknown[]) => plan(cb, ms, args, true),
  clearTimeout: forget,
  clearInterval: forget,
  requestAnimationFrame: (cb: (t: number) => void) => {
    const id = nextId++;
    frames.set(id, cb);
    return id;
  },
  cancelAnimationFrame: (id: number) => void frames.delete(id),
  Date: PreviewDate,
});
performance.now = () => now;
Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

const channel = new MessageChannel();
const waiting: Array<() => void> = [];
channel.port1.onmessage = () => waiting.shift()?.();
/** Lets promises and React's own queue run. */
const macrotask = (): Promise<void> =>
  new Promise((resolve) => {
    waiting.push(resolve);
    channel.port2.postMessage(0);
  });

function runTimers(): void {
  for (;;) {
    let due: [number, Timer] | null = null;
    for (const entry of timers) if (entry[1].at <= now && (!due || entry[1].at < due[1].at)) due = entry;
    if (!due) return;
    const [id, t] = due;
    if (t.every === null) timers.delete(id);
    else t.at += t.every;
    t.run();
  }
}

/** Waits for the browser's layout (and what React Native Web learns from it) without moving the time on. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await new Promise<void>((resolve) => real.frame(() => resolve()));
    runTimers();
    await macrotask();
    await macrotask();
  }
}

/** Moves the time on, frame by frame. `last` is called before the last frame. */
export async function advance(ms: number, last: () => void): Promise<void> {
  const end = now + ms;
  await settle();
  let n = 0;
  while (now < end - 0.001) {
    now = Math.min(end, now + FRAME_MS);
    runTimers();
    await macrotask();
    if (now >= end - 0.001) last();
    const run = frames;
    frames = new Map();
    for (const cb of run.values()) cb(now);
    await macrotask();
    if (++n % 12 === 0) await settle();
  }
  await settle();
}

export const realTimeout = real.timeout;
