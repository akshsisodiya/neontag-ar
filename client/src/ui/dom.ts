// Small DOM helpers for the app-shell screens (plain DOM, no framework).
// User-provided strings (names) are only ever inserted with textContent.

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
// Icons (24x24, stroke based; drawn with currentColor)
// ---------------------------------------------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';

/** SVG path for a circle (paths keep the icon table uniform). */
function circle(cx: number, cy: number, r: number): string {
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
}

const ICONS = {
  check: ['M5 12.5l4.5 4.5L19 7'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
  share: ['M12 3v12', 'M7.5 7.5L12 3l4.5 4.5', 'M5 12v8h14v-8'],
  link: ['M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1', 'M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'],
  crown: ['M3 8l4.5 4L12 5l4.5 7L21 8l-2 10H5z'],
  play: ['M7 4.5v15l12-7.5z'],
  plus: ['M12 5v14', 'M5 12h14'],
  crosshair: [circle(12, 12, 7.5), 'M12 2v5', 'M12 17v5', 'M2 12h5', 'M17 12h5', circle(12, 12, 1)],
  shirt: ['M8.5 3.5L3 6.5l2 4.5 3-1.2V20.5h8V9.8l3 1.2 2-4.5-5.5-3c-.6 1.5-2 2.5-3.5 2.5s-2.9-1-3.5-2.5z'],
  users: [circle(9, 8, 3.5), 'M2.5 20a6.5 6.5 0 0 1 13 0', 'M15.5 4.8a3.5 3.5 0 0 1 0 6.4', 'M18 14.2a6.5 6.5 0 0 1 3.5 5.8'],
  back: ['M15 5l-7 7 7 7'],
  exit: ['M14 4h5v16h-5', 'M10 8l-4 4 4 4', 'M6 12h10'],
  download: ['M12 4v11', 'M7 10.5l5 4.5 5-4.5', 'M5 20h14'],
  info: [circle(12, 12, 9), 'M12 11v6', 'M12 7.2v.6'],
  trophy: ['M8 4h8v5a4 4 0 0 1-8 0z', 'M8 6H5a3 3 0 0 0 3 4', 'M16 6h3a3 3 0 0 1-3 4', 'M12 13v4', 'M8 20h8', 'M10 17h4'],
  qr: ['M4 4h6v6H4z', 'M14 4h6v6h-6z', 'M4 14h6v6H4z', 'M14 14h2v2h-2z', 'M18 18h2v2h-2z', 'M14 18h2', 'M18 14h2'],
  kick: [circle(9, 8, 3.8), 'M2.5 20a6.5 6.5 0 0 1 13 0', 'M17 8l4 4', 'M21 8l-4 4'],
  swap: ['M5 8h13l-3.5-3.5', 'M19 16H6l3.5 3.5'],
  settings: ['M4 7h9', 'M17 7h3', 'M4 17h3', 'M11 17h9', circle(15, 7, 2), circle(9, 17, 2)],
  sound: ['M4 9.5h4l5-4v13l-5-4H4z', 'M16.5 8.5a5 5 0 0 1 0 7', 'M19 6a8.5 8.5 0 0 1 0 12'],
  vibrate: ['M8 4h8v16H8z', 'M4 8v8', 'M20 8v8', 'M11 17h2'],
  hand: ['M8 13V5.5a1.5 1.5 0 0 1 3 0V12', 'M11 11V4.5a1.5 1.5 0 0 1 3 0V11', 'M14 11V6a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7 6 6 0 0 1-5-3l-2.5-4a1.5 1.5 0 0 1 2.5-1.6L8 15'],
  skeleton: [circle(12, 5, 2.5), 'M12 7.5v7', 'M6 10l6-1 6 1', 'M12 14.5l-3.5 6', 'M12 14.5l3.5 6'],
  chip: ['M7 7h10v10H7z', 'M10 3v4', 'M14 3v4', 'M10 17v4', 'M14 17v4', 'M3 10h4', 'M3 14h4', 'M17 10h4', 'M17 14h4'],
  refresh: ['M20 11a8 8 0 1 0-2.3 5.7', 'M20 4v7h-7'],
  wifi: ['M2.5 9a14 14 0 0 1 19 0', 'M5.5 12.5a9.5 9.5 0 0 1 13 0', 'M8.5 16a5 5 0 0 1 7 0', 'M12 19.5v.5'],
  addbox: ['M4.5 4.5h15v15h-15z', 'M12 8v8', 'M8 12h8'],
  more: ['M5.5 12h.5', 'M11.75 12h.5', 'M18 12h.5'],
  phone: ['M7 2.5h10v19H7z', 'M11 18.5h2'],
  timer: [circle(12, 13.5, 7.5), 'M12 9.5v4l2.5 2', 'M9.5 3h5', 'M18.5 6.5l1.5-1.5'],
} as const;

export type IconName = keyof typeof ICONS;

const FILLED_ICONS: ReadonlySet<IconName> = new Set<IconName>(['crown', 'play']);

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

/** The NeonTag logo mark: a neon crosshair inside a target ring (inline SVG, styled by CSS). */
export function logoMark(cls = ''): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `ui-logo${cls ? ` ${cls}` : ''}`);
  const parts: [string, string][] = [
    ['ui-logo__ring', circle(50, 50, 38)],
    ['ui-logo__inner', circle(50, 50, 22)],
    ['ui-logo__ticks', 'M50 4v18M50 78v18M4 50h18M78 50h18'],
    ['ui-logo__dot', circle(50, 50, 6)],
  ];
  for (const [cls2, d] of parts) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', cls2);
    svg.append(path);
  }
  return svg;
}
