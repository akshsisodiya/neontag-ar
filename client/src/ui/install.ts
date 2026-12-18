// PWA install support: captures `beforeinstallprompt` (Android / desktop Chrome) and detects iOS Safari, where
// installing means "Share -> Add to Home Screen". Created once by main.ts as early as possible, because the
// browser may fire `beforeinstallprompt` before the Home screen is shown.

const IOS_HINT_DISMISSED_KEY = 'neontag.iosInstallHintDismissed';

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

export class InstallManager {
  private deferred: BeforeInstallPromptEvent | null = null;
  private readonly listeners = new Set<() => void>();
  private iosHintDismissed: boolean;
  private installed = false;

  constructor(private readonly win: Window = window) {
    this.iosHintDismissed = readFlag(win, IOS_HINT_DISMISSED_KEY);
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

  /** iOS in a browser tab: show the manual "Share -> Add to Home Screen" hint. */
  get showIosHint(): boolean {
    return !this.iosHintDismissed && !this.standalone && !this.installed && isIosDevice(this.win.navigator.userAgent, this.win.navigator.maxTouchPoints ?? 0);
  }

  dismissIosHint(): void {
    this.iosHintDismissed = true;
    writeFlag(this.win, IOS_HINT_DISMISSED_KEY);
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

function readFlag(win: Window, key: string): boolean {
  try {
    return win.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeFlag(win: Window, key: string): void {
  try {
    win.localStorage.setItem(key, '1');
  } catch {
    // Storage blocked: the hint comes back next time, which is harmless.
  }
}
