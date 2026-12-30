// Small DOM helpers for the app-shell screens (plain DOM, no framework).
// User-provided strings (names) are only ever inserted with textContent.

import { FILLED_ICONS, ICONS, LOGO, type IconName } from './icons';

export type { IconName };
export type Child = Node | string | number | null | undefined | false;

export interface Props {
  class?: string;
  text?: string;
  /** Attributes (aria-*, type, role, ...). */
  attrs?: Record<string, string>;
  /** data-testid (stable hooks for end-to-end tests). */
  testid?: string;
  hidden?: boolean;
  /** Element-local listeners (they live and die with the element). */
  on?: { [K in keyof HTMLElementEventMap]?: (ev: HTMLElementEventMap[K]) => void };
}

/** Creates an element with optional props and children. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props | null = null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    if (props.class) el.className = props.class;
    if (props.text !== undefined) el.textContent = props.text;
    if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) el.setAttribute(k, v);
    if (props.testid) el.dataset.testid = props.testid;
    if (props.hidden) el.hidden = true;
    if (props.on) {
      for (const [type, fn] of Object.entries(props.on)) {
        if (fn) el.addEventListener(type, fn as EventListener);
      }
    }
  }
  append(el, children);
  return el;
}

export function append(el: Element, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'number' ? String(c) : c);
  }
}

/** Sets textContent only when it changed (avoids needless layout work on frequent re-renders). */
export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** Toggles a class only when needed. */
export function setClass(el: Element, cls: string, on: boolean): void {
  if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on);
}

/** Collects cleanup callbacks (global listeners, subscriptions, timers) and runs them once. */
export class Disposer {
  private fns: (() => void)[] = [];

  add(fn: () => void): void {
    this.fns.push(fn);
  }

  listen<K extends keyof WindowEventMap>(target: Window, type: K, fn: (ev: WindowEventMap[K]) => void, opts?: AddEventListenerOptions): void;
  listen<K extends keyof DocumentEventMap>(target: Document, type: K, fn: (ev: DocumentEventMap[K]) => void, opts?: AddEventListenerOptions): void;
  listen(target: EventTarget, type: string, fn: (ev: Event) => void, opts?: AddEventListenerOptions): void;
  listen(target: EventTarget, type: string, fn: (ev: never) => void, opts?: AddEventListenerOptions): void {
    const listener = fn as EventListener;
    target.addEventListener(type, listener, opts);
    this.fns.push(() => target.removeEventListener(type, listener, opts));
  }

  timeout(fn: () => void, ms: number): void {
    const id = setTimeout(fn, ms);
    this.fns.push(() => clearTimeout(id));
  }

  interval(fn: () => void, ms: number): void {
    const id = setInterval(fn, ms);
    this.fns.push(() => clearInterval(id));
  }

  dispose(): void {
    const fns = this.fns;
    this.fns = [];
    for (const fn of fns.reverse()) {
      try {
        fn();
      } catch (err) {
        console.error('[neontag] cleanup failed', err);
      }
    }
  }
}

/** Copies text to the clipboard (Clipboard API with a legacy fallback). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission denied / not focused: try the legacy path below.
  }
  try {
    const ta = h('textarea', { attrs: { readonly: '', 'aria-hidden': 'true' } });
    ta.value = text;
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;';
    document.body.append(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Icons (Graphite line style: 24x24, 1.5 stroke, round caps / joins — set in styles.css; drawn with currentColor)
// ---------------------------------------------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Inline SVG icon (decorative: aria-hidden). */
export function icon(name: IconName, cls = ''): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', `ui-icon${FILLED_ICONS.has(name) ? ' ui-icon--filled' : ''}${cls ? ` ${cls}` : ''}`);
  for (const d of ICONS[name]) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/**
 * The Light Ops brand mark (Graphite, #57): a crosshair in a circle — a quiet outer ring, an accent inner ring, four
 * ticks and a centre dot. Inline SVG, coloured by CSS (.ui-logo__*).
 */
export function logoMark(cls = ''): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 30 30');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', `ui-logo${cls ? ` ${cls}` : ''}`);
  const parts: [string, string][] = [
    ['ui-logo__ring', LOGO.ring],
    ['ui-logo__inner', LOGO.inner],
    ['ui-logo__ticks', LOGO.ticks],
    ['ui-logo__dot', LOGO.dot],
  ];
  for (const [cls2, d] of parts) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', cls2);
    svg.append(path);
  }
  return svg;
}
