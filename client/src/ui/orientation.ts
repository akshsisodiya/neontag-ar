// Landscape-only app (SPEC §7.7, ADR-0033). The app — Home, Lobby, Results and the game — is laid out for a
// phone held sideways:
// - Android: the installed app is locked by the manifest (`orientation: landscape`); in a browser tab a button
//   that starts something (Create / Join / Practice / Start …, marked `data-lock-landscape`) asks for
//   fullscreen and then `screen.orientation.lock('landscape')` (Chrome only locks in fullscreen). Every failure is
//   ignored: the rotate prompt below covers it.
// - Everywhere (iPhone / iPad have no lock API; Portrait Orientation Lock keeps the page portrait even when the phone
//   is sideways; a refused lock): while a phone / tablet shows a portrait viewport, a full-screen "Turn your phone
//   sideways" prompt covers the app. The app under it stays mounted (a match keeps running and its session is kept)
//   but takes no input (`#app` is inert; the game releases its triggers). Never on desktop. No software rotation.
// - Exception (ADR-0038): the outfit scan may be used upright too. While it is shown main.ts calls
//   `setUprightAllowed(true)`: no prompt, and a landscape lock is replaced by `lock('any')`.
//
// The decisions are pure functions (unit-tested); OrientationGate wires them to the DOM.

import { h, icon } from './dom';
import { isIosDevice, isStandaloneDisplay } from './install';
import { button } from './widgets';
import type { OrientationApi } from '../types';

/** What the device tells us about itself. */
export interface DeviceTraits {
  userAgent: string;
  maxTouchPoints: number;
  /** `(pointer: coarse)`: the primary pointer is a finger. */
  coarsePointer: boolean;
  /** `(hover: hover)`: the primary pointer can hover (mouse, trackpad). */
  canHover: boolean;
}

/**
 * A phone or tablet (gets the rotate prompt and the landscape lock), as opposed to a desktop / laptop browser
 * (never gets the prompt, whatever the window's shape): iOS / iPadOS, Android, or any device whose primary pointer is
 * a finger that cannot hover. A touch-screen laptop has a fine, hovering primary pointer: desktop.
 */
export function isHandheld(t: DeviceTraits): boolean {
  if (isIosDevice(t.userAgent, t.maxTouchPoints)) return true;
  if (/Android/i.test(t.userAgent)) return true;
  if (/Mobi|Tablet|Silk|KFAPWI|PlayBook|BB10/i.test(t.userAgent) && t.maxTouchPoints > 0) return true;
  return t.coarsePointer && !t.canHover && t.maxTouchPoints > 0;
}

export interface ViewState {
  /** Layout viewport size (CSS px). */
  width: number;
  height: number;
  handheld: boolean;
  /** `screen.orientation.type` ('portrait-primary', 'landscape-secondary', …) or null when unknown. */
  screenType: string | null;
  /**
   * A text field has focus (soft keyboard probably open): the screen type when that started, else null / absent.
   * The keyboard shortens the viewport, so a phone turned upright while typing can show a viewport wider than tall.
   */
  editingFrom?: string | null;
  /** The current screen also works upright (the outfit scan, ADR-0038): never show the prompt. */
  uprightAllowed?: boolean;
}

/**
 * The rotate prompt covers the app: a handheld device with a portrait viewport — except when the screen itself is
 * landscape (split screen / Slide Over / a small floating window): turning the phone cannot help there, so the
 * app is shown as it is.
 */
export function needsRotatePrompt(v: ViewState): boolean {
  if (!v.handheld || v.uprightAllowed) return false;
  // Turned from landscape to portrait while the keyboard is up: the viewport may be wider than tall, but the screen
  // says portrait. (A portrait screen that was already portrait when typing started — e.g. the app in the
  // landscape-shaped half of a split screen — keeps the viewport rule below.)
  if (v.editingFrom?.startsWith('landscape') && v.screenType !== null && v.screenType.startsWith('portrait')) return v.width > 0;
  if (!(v.height > v.width) || v.width <= 0) return false;
  if (v.screenType !== null && v.screenType.startsWith('landscape')) return false;
  return true;
}

/**
 * How to keep the screen sideways after a user gesture:
 * - 'none': nothing to do (desktop, iOS — no lock API, no orientation lock API at all, or no fullscreen in a tab);
 * - 'lock': `screen.orientation.lock('landscape')` (an installed app, or a tab that is already fullscreen);
 * - 'fullscreen-lock': `requestFullscreen()` first (Chrome locks only in fullscreen), then lock.
 */
export type LockPlan = 'none' | 'lock' | 'fullscreen-lock';

export interface LockEnv {
  handheld: boolean;
  ios: boolean;
  /** `screen.orientation.lock` exists. */
  hasLockApi: boolean;
  /** Installed app (display-mode standalone / fullscreen / minimal-ui) rather than a browser tab. */
  installed: boolean;
  /** `document.fullscreenEnabled` and `requestFullscreen` exists. */
  fullscreenEnabled: boolean;
  /** `document.fullscreenElement` is set. */
  inFullscreen: boolean;
}

export function landscapeLockPlan(e: LockEnv): LockPlan {
  if (!e.handheld || e.ios || !e.hasLockApi) return 'none';
  if (e.installed || e.inFullscreen) return 'lock';
  return e.fullscreenEnabled ? 'fullscreen-lock' : 'none';
}

/** Which hint the prompt shows under its title. */
export type RotateHint = 'ios' | 'lock' | 'plain';

/** iOS: "turn off Portrait Orientation Lock"; Android with a usable lock: a "Play in landscape" button. */
export function rotateHint(e: LockEnv): RotateHint {
  if (e.ios) return 'ios';
  return landscapeLockPlan(e) === 'none' ? 'plain' : 'lock';
}

// ---------------------------------------------------------------------------------------------------------------

/** A focused element that brings up the soft keyboard. */
function isTextEntry(el: Element | null): boolean {
  if (!el) return false;
  if (el.tagName === 'TEXTAREA') return true;
  if ((el as HTMLElement).isContentEditable) return true;
  if (el.tagName !== 'INPUT') return false;
  const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
  return !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(type);
}

type LockableOrientation = ScreenOrientation & { lock?: (o: string) => Promise<void> };

export function readTraits(win: Window = window): DeviceTraits {
  const mm = (q: string): boolean => typeof win.matchMedia === 'function' && win.matchMedia(q).matches;
  return {
    userAgent: win.navigator.userAgent,
    maxTouchPoints: win.navigator.maxTouchPoints ?? 0,
    coarsePointer: mm('(pointer: coarse)'),
    canHover: mm('(hover: hover)'),
  };
}

/** Owns the rotate prompt and the landscape lock (created once by main.ts). */
/** The small curved arrow under the phone in the rotate prompt (decorative). */
function turnArrow(doc: Document): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 60 14');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', 'rotate-prompt__arrow');
  const path = doc.createElementNS(ns, 'path');
  path.setAttribute('d', 'M4 10Q30-2 56 10M50 4l6 6-8 1');
  svg.append(path);
  return svg;
}

export class OrientationGate implements OrientationApi {
  readonly el: HTMLElement;
  private readonly listeners = new Set<(blocked: boolean) => void>();
  private readonly lockBtn: HTMLButtonElement;
  private readonly traits: DeviceTraits;
  private isBlocked = false;
  /** A lock attempt from the prompt's own button failed: hide the button (the plain text stays). */
  private lockFailed = false;
  private uprightAllowed = false;
  private raf = 0;
  /** Screen type at the last evaluation with no text field focused (see ViewState.editingFrom). */
  private idleScreenType: string | null = null;

  constructor(
    private readonly win: Window = window,
    private readonly appRoot: HTMLElement | null = document.getElementById('app'),
  ) {
    this.traits = readTraits(win);
    const doc = win.document;
    this.lockBtn = button('Play in landscape', { variant: 'primary', icon: 'swap', testid: 'rotate-lock' });
    this.lockBtn.classList.add('rotate-prompt__lock');
    this.lockBtn.addEventListener('click', () => {
      void this.requestLandscape().then((ok) => {
        if (!ok) {
          this.lockFailed = true;
          this.render();
        }
      });
    });
    this.el = h(
      'div',
      { class: 'rotate-prompt', testid: 'rotate-prompt', hidden: true, attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'rotate-prompt-title' } },
      h('div', { class: 'rotate-prompt__art', attrs: { 'aria-hidden': 'true' } }, icon('phone', 'rotate-prompt__phone'), turnArrow(doc)),
      h('h2', { class: 'rotate-prompt__title', text: 'Turn your phone sideways', attrs: { id: 'rotate-prompt-title' } }),
      h('p', { class: 'rotate-prompt__text', text: 'Light Ops is played in landscape.' }),
      h('p', { class: 'rotate-prompt__hint', testid: 'rotate-ios-hint', hidden: true, text: 'Still upright? Turn off Portrait Orientation Lock in Control Center.' }),
      this.lockBtn,
    );
    doc.body.append(this.el);
    const update = (): void => this.scheduleUpdate();
    win.addEventListener('resize', update);
    win.addEventListener('orientationchange', update);
    win.screen?.orientation?.addEventListener?.('change', update);
    if (typeof win.matchMedia === 'function') win.matchMedia('(orientation: portrait)').addEventListener?.('change', update);
    doc.addEventListener('fullscreenchange', update);
    this.update();
  }

  get blocked(): boolean {
    return this.isBlocked;
  }

  onChange(cb: (blocked: boolean) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private lockEnv(): LockEnv {
    const doc = this.win.document;
    const so = this.win.screen?.orientation as LockableOrientation | undefined;
    return {
      handheld: isHandheld(this.traits),
      ios: isIosDevice(this.traits.userAgent, this.traits.maxTouchPoints),
      hasLockApi: typeof so?.lock === 'function',
      installed: isStandaloneDisplay(this.win),
      fullscreenEnabled: doc.fullscreenEnabled === true && typeof doc.documentElement.requestFullscreen === 'function',
      inFullscreen: doc.fullscreenElement != null,
    };
  }

  /**
   * The current screen may (true) or may not (false) be used upright (ADR-0038). Where the app can lock the screen
   * without a gesture (Android: installed, or already fullscreen) the lock follows: 'any' while allowed, else landscape.
   * `unlock()` would not do: in the installed app it returns to the manifest's landscape.
   */
  setUprightAllowed(allowed: boolean): void {
    if (allowed === this.uprightAllowed) return;
    this.uprightAllowed = allowed;
    if (landscapeLockPlan(this.lockEnv()) === 'lock') void this.requestLandscape();
    this.update();
  }

  /**
   * Call synchronously inside a user gesture (a click handler): fullscreen + landscape lock where the browser allows
   * it. Resolves true when the lock was applied; never rejects.
   */
  requestLandscape(): Promise<boolean> {
    const plan = landscapeLockPlan(this.lockEnv());
    if (plan === 'none') return Promise.resolve(false);
    const so = this.win.screen.orientation as LockableOrientation;
    const lock = (): Promise<boolean> =>
      Promise.resolve()
        // Read when the lock is applied: entering fullscreen takes a moment and the screen may have changed meanwhile.
        .then(() => so.lock?.(this.uprightAllowed ? 'any' : 'landscape'))
        .then(
          () => true,
          () => false,
        );
    if (plan === 'lock') return lock();
    let entering: Promise<void>;
    try {
      entering = this.win.document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    } catch {
      return Promise.resolve(false);
    }
    return Promise.resolve(entering).then(lock, () => false);
  }

  private scheduleUpdate(): void {
    if (this.raf) return;
    // Sizes settle after the rotation animation; read them on the next frame (and once more right away).
    this.update();
    this.raf = this.win.requestAnimationFrame(() => {
      this.raf = 0;
      this.update();
    });
  }

  /** Re-evaluates the prompt (exposed for tests and for callers that changed the layout). */
  update(): void {
    const so = this.win.screen?.orientation;
    const screenType = typeof so?.type === 'string' ? so.type : null;
    const editing = isTextEntry(this.win.document.activeElement);
    if (!editing) this.idleScreenType = screenType;
    const blocked = needsRotatePrompt({
      width: this.win.innerWidth,
      height: this.win.innerHeight,
      handheld: isHandheld(this.traits),
      screenType,
      editingFrom: editing ? this.idleScreenType : null,
      uprightAllowed: this.uprightAllowed,
    });
    const changed = blocked !== this.isBlocked;
    this.isBlocked = blocked;
    this.render();
    if (!changed) return;
    if (blocked) {
      // Closes the soft keyboard of a focused field (its layout would be squeezed under the prompt).
      const active = this.win.document.activeElement;
      if (active instanceof HTMLElement && active !== this.win.document.body) active.blur();
    }
    for (const cb of [...this.listeners]) cb(blocked);
  }

  private render(): void {
    const hint = rotateHint(this.lockEnv());
    if (this.el.hidden === this.isBlocked) this.el.hidden = !this.isBlocked;
    this.win.document.documentElement.dataset.rotate = this.isBlocked ? 'prompt' : 'ok';
    if (this.appRoot) this.appRoot.inert = this.isBlocked;
    const iosHint = this.el.querySelector<HTMLElement>('[data-testid=rotate-ios-hint]');
    if (iosHint) iosHint.hidden = hint !== 'ios';
    this.lockBtn.hidden = hint !== 'lock' || this.lockFailed;
  }
}
