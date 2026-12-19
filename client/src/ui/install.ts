// PWA install support (SPEC §7.5, ADR-0029): captures `beforeinstallprompt` (Android / desktop Chrome) and, on
// iPhone / iPad, decides how the player can add the app to the Home Screen (iOS has no install prompt API: Share →
// Add to Home Screen). Created once by main.ts as early as possible, because the browser may fire
// `beforeinstallprompt` before the Home screen is shown.

/** Since ADR-0029: `{ dismissedAt, count }` of the iOS install sheet. */
const IOS_PROMPT_KEY = 'neontag.iosInstallPrompt';
/** Before ADR-0029: '1' once the small iOS hint was dismissed (migrated to one dismissal). */
const LEGACY_IOS_HINT_KEY = 'neontag.iosInstallHintDismissed';

/** The iOS install sheet opens by itself again this long after it was dismissed... */
export const IOS_PROMPT_RESHOW_MS = 3 * 24 * 60 * 60 * 1000;
/** ...until it was dismissed this many times (the Home entry stays). */
export const IOS_PROMPT_MAX_AUTO = 3;

/** Chrome's install prompt event (not in the TS DOM lib). */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function isInstallPromptEvent(ev: Event): ev is BeforeInstallPromptEvent {
  return typeof (ev as Partial<BeforeInstallPromptEvent>).prompt === 'function';
}

/** iPhone / iPad / iPod, including iPadOS that reports itself as a Mac. */
export function isIosDevice(userAgent: string, maxTouchPoints: number): boolean {
  return /iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1);
}

/** Running as an installed app (home-screen icon) rather than in a browser tab. */
export function isStandaloneDisplay(win: Window = window): boolean {
  const nav = win.navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  const mm = (q: string): boolean => typeof win.matchMedia === 'function' && win.matchMedia(q).matches;
  return mm('(display-mode: standalone)') || mm('(display-mode: fullscreen)') || mm('(display-mode: minimal-ui)');
}

/**
 * How a player on iOS can install the app from the browser they are in:
 * - 'safari': Share → Add to Home Screen → Add;
 * - 'share-menu': Chrome / Edge / Firefox on iOS 16.4+, which offer Add to Home Screen in their share menu;
 * - 'open-in-safari': in-app browsers (Instagram, Facebook, Gmail, TikTok, ... — web views without the Safari
 *   token) and third-party browsers before iOS 16.4 cannot add to the Home Screen: open the page in Safari first.
 */
export type IosInstallMethod = 'safari' | 'share-menu' | 'open-in-safari';

export interface IosInstallGuide {
  method: IosInstallMethod;
  /** Browser name for the instructions ('Safari', 'Chrome', 'Edge', 'Firefox', 'this app'). */
  browser: string;
}

/** In-app browsers of social / mail / messaging apps (they cannot add to the Home Screen). */
const IN_APP_UA = /FBAN|FBAV|FB_IAB|FBIOS|Instagram|LinkedInApp|Twitter|\bLine\/|MicroMessenger|Snapchat|musical_ly|BytedanceWebview|TikTok|GSA\/|Pinterest|DuckDuckGo\/|YaBrowser/i;

/** iOS / iPadOS version from the user agent ("OS 17_2 like Mac OS X", or "Version/17.2" on iPad desktop mode). */
export function iosVersion(userAgent: string): { major: number; minor: number } | null {
  const m = /OS (\d+)[_.](\d+)/.exec(userAgent) ?? /Version\/(\d+)\.(\d+)/.exec(userAgent);
  return m ? { major: Number(m[1]), minor: Number(m[2]) } : null;
}

/** null when the device is not an iPhone / iPad. */
export function iosInstallGuide(userAgent: string, maxTouchPoints: number): IosInstallGuide | null {
  if (!isIosDevice(userAgent, maxTouchPoints)) return null;
  if (IN_APP_UA.test(userAgent) || !/Safari\//.test(userAgent)) return { method: 'open-in-safari', browser: 'this app' };
  const other = /CriOS\//.test(userAgent) ? 'Chrome' : /EdgiOS\//.test(userAgent) ? 'Edge' : /FxiOS\//.test(userAgent) ? 'Firefox' : /OPiOS|OPT\//.test(userAgent) ? 'Opera' : null;
  if (!other) return { method: 'safari', browser: 'Safari' };
  const v = iosVersion(userAgent);
  // No readable version (e.g. an iPad in desktop mode, whose UA claims macOS): assume a current iOS.
  const shareMenu = v === null || v.major > 16 || (v.major === 16 && v.minor >= 4);
  return shareMenu ? { method: 'share-menu', browser: other } : { method: 'open-in-safari', browser: other };
}

export interface IosPromptRecord {
  /** Last dismissal (ms since epoch), or null. */
  dismissedAt: number | null;
  /** How often the sheet was dismissed. */
  count: number;
}

/** Should the iOS install sheet open by itself now? (Never dismissed, or dismissed long enough ago and not too often.) */
export function shouldAutoShowIosPrompt(record: IosPromptRecord, now: number): boolean {
  if (record.count >= IOS_PROMPT_MAX_AUTO) return false;
  if (record.dismissedAt === null) return true;
  return now - record.dismissedAt >= IOS_PROMPT_RESHOW_MS;
}

/** Parses the stored record; anything unreadable counts as never dismissed. */
export function parseIosPromptRecord(raw: string | null, legacyDismissed: boolean, now: number): IosPromptRecord {
  if (raw) {
    try {
      const v = JSON.parse(raw) as Partial<IosPromptRecord>;
      const at = typeof v.dismissedAt === 'number' && Number.isFinite(v.dismissedAt) ? v.dismissedAt : null;
      const count = typeof v.count === 'number' && Number.isFinite(v.count) ? Math.max(0, Math.floor(v.count)) : 0;
      return { dismissedAt: at, count };
    } catch {
      // fall through
    }
  }
  return legacyDismissed ? { dismissedAt: now, count: 1 } : { dismissedAt: null, count: 0 };
}

export class InstallManager {
  private deferred: BeforeInstallPromptEvent | null = null;
  private readonly listeners = new Set<() => void>();
  private iosPrompt: IosPromptRecord;
  private installed = false;

  constructor(private readonly win: Window = window) {
    this.iosPrompt = parseIosPromptRecord(readItem(win, IOS_PROMPT_KEY), readItem(win, LEGACY_IOS_HINT_KEY) === '1', Date.now());
    win.addEventListener('beforeinstallprompt', (ev) => {
      if (!isInstallPromptEvent(ev)) return;
      // Keep the browser's mini-infobar from appearing; we show our own "Install app" button instead.
      ev.preventDefault();
      this.deferred = ev;
      this.emit();
    });
    win.addEventListener('appinstalled', () => {
      this.deferred = null;
      this.installed = true;
      this.emit();
    });
  }

  get standalone(): boolean {
    return isStandaloneDisplay(this.win);
  }

  /** The browser offered an install prompt we can trigger from a button. */
  get canPrompt(): boolean {
    return this.deferred !== null && !this.standalone && !this.installed;
  }

  /** iPhone / iPad in a browser tab (not installed): how to add the app to the Home Screen; else null. */
  get iosGuide(): IosInstallGuide | null {
    if (this.standalone || this.installed) return null;
    return iosInstallGuide(this.win.navigator.userAgent, this.win.navigator.maxTouchPoints ?? 0);
  }

  /** The iOS install sheet should open by itself (Home decides when: never in a room or a match). */
  get shouldAutoShowIos(): boolean {
    return this.iosGuide !== null && shouldAutoShowIosPrompt(this.iosPrompt, Date.now());
  }

  /** The player closed the iOS install sheet: it opens by itself again after a few days. */
  dismissIosPrompt(): void {
    this.iosPrompt = { dismissedAt: Date.now(), count: this.iosPrompt.count + 1 };
    writeItem(this.win, IOS_PROMPT_KEY, JSON.stringify(this.iosPrompt));
    this.emit();
  }

  /** Shows the browser's install dialog (must run inside a user gesture). */
  async prompt(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
    const ev = this.deferred;
    if (!ev) return 'unavailable';
    // The event can only be used once.
    this.deferred = null;
    this.emit();
    try {
      await ev.prompt();
      const choice = await ev.userChoice;
      if (choice.outcome === 'accepted') this.installed = true;
      this.emit();
      return choice.outcome;
    } catch {
      return 'unavailable';
    }
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private emit(): void {
    for (const cb of [...this.listeners]) cb();
  }
}

function readItem(win: Window, key: string): string | null {
  try {
    return win.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeItem(win: Window, key: string, value: string): void {
  try {
    win.localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the sheet comes back next time, which is harmless.
  }
}
