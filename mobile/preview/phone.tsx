// What a scene can do with the pretended phone: start the app, press what is on the screen, let time pass, take pictures.

import { createRoot } from 'react-dom/client';
import App from '../App';
import { DEFAULT_LOCAL_SETTINGS, DEFAULT_SETTINGS, storeSettings, type GameSettings, type LocalSettings } from '../src/logic';
import { SERVER_STORAGE_KEY } from '../src/app/services';
import { advance, settle } from './clock';
import { device } from './device';
import { drawViews } from './fakes/SkiaPictureView';
import { NeonTagMotion, NeonTagStorage, NeonTagVision, clothes, outfit } from './fakes/native';
import { Bot, everybody, net } from './server';

const CODE = 'Y5WK';
const NAMES = ['Bob', 'Chris', 'Dana', 'Eli', 'Farah', 'Gita', 'Maximilian'];
const SWATCHES = ['#8e2f35', '#3f6f5a', '#6b7a86', '#b8892f', '#54507f', '#d9d4c8', '#27435e'];

declare global {
  interface Window {
    /** Given by shots.mjs. */
    takePicture(name: string): Promise<void>;
  }
}

export interface RoomOptions {
  /** Including this phone. */
  players?: number;
  /** This phone made the room (default); else the first of the others did. */
  host?: boolean;
  settings?: Partial<GameSettings>;
  /** This phone's outfit is scanned. */
  scanned?: boolean;
  /** That scan is from an older version of the app. */
  older?: boolean;
  /** One entry per other player, in order. Default: scanned and ready. */
  others?: Array<{ scanned?: boolean; ready?: boolean; offline?: boolean; name?: string; /** Which of the people in the photo it is. */ outfit?: number }>;
}

export class Phone {
  readonly device = device;
  readonly net = net;
  readonly motion = NeonTagMotion;
  readonly vision = NeonTagVision;
  bots: Bot[] = [];
  readonly me = 'Alice';

  /** The app as after a tap on its icon. */
  async start(settings: Partial<LocalSettings> = {}): Promise<void> {
    storeSettings({ ...DEFAULT_LOCAL_SETTINGS, name: this.me, ...settings }, NeonTagStorage);
    NeonTagStorage.setItem(SERVER_STORAGE_KEY, 'https://play.example');
    const root = document.getElementById('root');
    if (!root) throw new Error('no #root');
    createRoot(root).render(<App versionName="1.0.7" versionCode={7} />);
    await this.wait(200);
  }

  async wait(ms: number): Promise<void> {
    device.drawing = false;
    await advance(ms, () => {
      device.drawing = true;
    });
    drawViews();
  }

  find(testID: string): HTMLElement {
    const el = document.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
    if (!el) throw new Error(`nothing with testID ${testID} on the screen`);
    return el;
  }
  has(testID: string): boolean {
    return document.querySelector(`[data-testid="${testID}"]`) !== null;
  }
  async press(testID: string, ms = 300): Promise<void> {
    this.find(testID).click();
    await this.wait(ms);
  }
  async type(testID: string, text: string): Promise<void> {
    const el = this.find(testID) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await this.wait(50);
  }
  scrollToEnd(): void {
    for (const el of document.querySelectorAll('div')) if (el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto') el.scrollTop = el.scrollHeight;
  }

  /** A finger on a button of the match (these are not Pressables: one view takes all fingers). */
  finger(testID: string, down: boolean): void {
    const pad = this.find('hud');
    const r = this.find(testID).getBoundingClientRect();
    const touch = new Touch({ identifier: 1, target: pad, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, pageX: r.x + r.width / 2, pageY: r.y + r.height / 2 });
    pad.dispatchEvent(new TouchEvent(down ? 'touchstart' : 'touchend', { bubbles: true, cancelable: true, changedTouches: [touch], touches: down ? [touch] : [] }));
  }
  tap(testID: string): void {
    this.finger(testID, true);
    this.finger(testID, false);
  }
  /** Shoots once: one tap, whatever the weapon. */
  fire(): void {
    this.tap('hud-fire');
  }

  /** From Home into the lobby of a room with others. */
  async room({ players = 2, host = true, settings, scanned = true, older = false, others = [] }: RoomOptions = {}): Promise<void> {
    const add = (i: number, code: string | null): Bot => {
      const bot = new Bot(others[i]?.name ?? NAMES[i], code);
      this.bots.push(bot);
      return bot;
    };
    if (host) await this.press('home-create');
    else {
      add(0, null);
      await this.type('home-code', CODE);
      await this.press('home-join');
    }
    for (let i = this.bots.length; i < players - 1; i++) add(i, CODE);
    await this.wait(100);
    const patch = { ...DEFAULT_SETTINGS, ...settings };
    if (host) sendAsMe({ t: 'settings', settings: patch });
    else this.bots[0]?.send({ t: 'settings', settings: patch });
    if (scanned) sendAsMe({ t: 'signature', signature: outfit(1), swatch: '#5d6a72', outfit: older ? null : clothes(1).text });
    this.bots.forEach((b, i) => {
      const o = { scanned: true, ready: true, offline: false, ...others[i] };
      const person = o.outfit ?? (i === 0 ? 0 : i + 1);
      if (o.scanned) b.send({ t: 'signature', signature: outfit(person), swatch: SWATCHES[i], outfit: clothes(person).text });
      if (o.ready) b.send({ t: 'ready', ready: true, motion: i % 3 !== 1 });
      if (o.offline) b.offline();
    });
    // Longer than a "joined" message is shown and than the host's phone needs to look at its sensors.
    await this.wait(6000);
  }

  /** The phone has a scan from two days ago. */
  oldScan(): void {
    NeonTagStorage.setItem('neontag.signature', JSON.stringify({ signature: outfit(1), outfit: clothes(1).text, swatch: '#5d6a72', savedAt: Date.now() - 50 * 3_600_000 }));
  }

  /** From the lobby into the running match, after the countdown and the protection at the start. */
  async match(options: RoomOptions = {}): Promise<void> {
    await this.room({ ...options, settings: { place: 'private', bonuses: false, ...options.settings } });
    this.startMatch();
    await this.wait(7000);
  }
  startMatch(): void {
    if (this.has('lobby-start')) this.find('lobby-start').click();
    else this.bots[0].send({ t: 'start' });
  }
  /** This phone's id in the room. */
  get id(): string {
    return everybody(CODE).find((p) => p.name === this.me)?.id ?? '';
  }

  /** Takes a picture; the name of the scene and the screen's size come before `name`. */
  async shot(name = ''): Promise<void> {
    await settle();
    await Promise.all([...document.images].map((i) => i.decode().catch(() => undefined)));
    await document.fonts.ready;
    await settle();
    await window.takePicture(name);
  }
}

/** Over the app's own connection, for what a scene does not want to press. */
function sendAsMe(msg: object): void {
  [...net.sockets][0]?.send(JSON.stringify(msg));
}
