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
// Icons (Graphite line style: 24x24, 1.5 stroke, round caps / joins — set in styles.css; drawn with currentColor)
// ---------------------------------------------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';

/** SVG path for a circle (paths keep the icon table uniform). */
function circle(cx: number, cy: number, r: number): string {
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
}

const ICONS = {
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  close: ['M6.5 6.5l11 11', 'M17.5 6.5l-11 11'],
  copy: ['M10 8.5h8a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 8.5 18v-8A1.5 1.5 0 0 1 10 8.5z', 'M15.5 8.5V6A1.5 1.5 0 0 0 14 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5'],
  share: ['M12 4v11', 'M8 8l4-4 4 4', 'M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5'],
  link: ['M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1', 'M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'],
  play: ['M7.5 5.5v13l11-6.5z'],
  plus: ['M12 5v14', 'M5 12h14'],
  crosshair: [circle(12, 12, 8), circle(12, 12, 4), circle(12, 12, 0.8)],
  shirt: [
    'M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8',
    'M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8',
    'M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16',
    'M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16',
    circle(12, 9.5, 2.2),
    'M8.5 17c.6-2.2 1.9-3.3 3.5-3.3s2.9 1.1 3.5 3.3',
  ],
  users: [circle(9, 9, 3), 'M3.5 19c.8-3 2.8-4.5 5.5-4.5s4.7 1.5 5.5 4.5', 'M16 6.5a3 3 0 0 1 0 5.5', 'M17.5 14.8c1.6.6 2.6 2 3 4.2'],
  exit: ['M15 5h3a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-3', 'M10 8l-4 4 4 4', 'M6 12h10'],
  download: ['M12 4.5v10.5', 'M7.5 10.5L12 15l4.5-4.5', 'M5 19.5h14'],
  info: [circle(12, 12, 8.5), 'M12 11v5', 'M12 8v.01'],
  trophy: ['M8 4.5h8V9a4 4 0 0 1-8 0z', 'M8 6.5H5.5a2.5 2.5 0 0 0 2.7 3.5', 'M16 6.5h2.5a2.5 2.5 0 0 1-2.7 3.5', 'M12 13v4', 'M8.5 19.5h7', 'M10 17h4'],
  kick: [circle(9.5, 8.5, 3.2), 'M3.5 19c.8-3 3-4.6 6-4.6s5.2 1.6 6 4.6', 'M16.5 9.5l4 4', 'M20.5 9.5l-4 4'],
  swap: ['M5 8.5h13', 'M14.5 5l3.5 3.5-3.5 3.5', 'M19 15.5H6', 'M9.5 12L6 15.5 9.5 19'],
  settings: ['M4 7h9', 'M17 7h3', 'M4 17h3', 'M11 17h9', circle(15, 7, 2), circle(9, 17, 2)],
  sound: ['M4.5 9.5h3L12 6v12l-4.5-3.5h-3z', 'M15.5 9.2a4 4 0 0 1 0 5.6', 'M18 6.7a7.5 7.5 0 0 1 0 10.6'],
  vibrate: ['M9.5 4.5h5A1.5 1.5 0 0 1 16 6v12a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 8 18V6a1.5 1.5 0 0 1 1.5-1.5z', 'M4.5 9v6', 'M19.5 9v6'],
  hand: ['M8 13V6a1.5 1.5 0 0 1 3 0v5.5', 'M11 11V4.5a1.5 1.5 0 0 1 3 0V11', 'M14 11V6.5a1.5 1.5 0 0 1 3 0v7.5a6.5 6.5 0 0 1-6.5 6.5 6 6 0 0 1-5-2.7l-2.2-3.6a1.5 1.5 0 0 1 2.5-1.6L8 15'],
  skeleton: [circle(12, 5, 2.2), 'M12 7.5v7', 'M6.5 10l5.5-1 5.5 1', 'M12 14.5L9 20', 'M12 14.5l3 5.5'],
  chip: ['M8.5 7h7A1.5 1.5 0 0 1 17 8.5v7a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 15.5v-7A1.5 1.5 0 0 1 8.5 7z', 'M10 4v3', 'M14 4v3', 'M10 17v3', 'M14 17v3', 'M4 10h3', 'M4 14h3', 'M17 10h3', 'M17 14h3'],
  addbox: ['M6.5 4.5h11a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2z', 'M12 8.5v7', 'M8.5 12h7'],
  more: [circle(5.5, 12, 0.7), circle(12, 12, 0.7), circle(18.5, 12, 0.7)],
  phone: ['M8.5 3h7A1.5 1.5 0 0 1 17 4.5v15a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 19.5v-15A1.5 1.5 0 0 1 8.5 3z', 'M11 6h2'],
  timer: [circle(12, 13.5, 7), 'M12 10v3.5l2.2 1.8', 'M10 3.5h4', 'M18 7l1.3-1.3'],
  arrow: ['M5 12h14', 'M13 6l6 6-6 6'],
} as const;

export type IconName = keyof typeof ICONS;

const FILLED_ICONS: ReadonlySet<IconName> = new Set<IconName>(['play']);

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
    ['ui-logo__ring', circle(15, 15, 13.3)],
    ['ui-logo__inner', circle(15, 15, 6.5)],
    ['ui-logo__ticks', 'M15 1.7v5.2M15 23.1v5.2M1.7 15h5.2M23.1 15h5.2'],
    ['ui-logo__dot', circle(15, 15, 1.4)],
  ];
  for (const [cls2, d] of parts) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', cls2);
    svg.append(path);
  }
  return svg;
}
