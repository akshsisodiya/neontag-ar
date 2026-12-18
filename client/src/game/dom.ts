// Tiny DOM helpers for the game and calibration screens (plain DOM, no framework). User-provided strings
// are only ever inserted with textContent.

export type Child = Node | string | null | undefined | false;

export interface ElProps {
  class?: string;
  text?: string;
  /** Attributes (aria-*, data-*, type, role, ...). */
  attrs?: Record<string, string>;
  hidden?: boolean;
}

/** Creates an element with optional class, text, attributes and children. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElProps | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    if (props.class) el.className = props.class;
    if (props.text !== undefined) el.textContent = props.text;
    if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) el.setAttribute(k, v);
    if (props.hidden) el.hidden = true;
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c);
  }
  return el;
}

/** A <button type="button"> with a label and an optional test id. */
export function button(label: string, cls: string, testId?: string): HTMLButtonElement {
  const b = h('button', { class: cls, text: label, attrs: { type: 'button' } });
  if (testId) b.dataset.testid = testId;
  return b;
}

/** Sets textContent only when it changed (avoids needless layout / text node churn). */
export function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

export function setHidden(el: HTMLElement, hidden: boolean): void {
  if (el.hidden !== hidden) el.hidden = hidden;
}

export function toggleClass(el: Element, cls: string, on: boolean): void {
  if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on);
}

/**
 * Collects cleanup work (event listeners, timers, subscriptions) so a screen can release everything on
 * unmount with one call.
 */
export class Disposer {
  private fns: Array<() => void> = [];
  private disposed = false;

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Registers a cleanup function (runs immediately if already disposed). */
  add(fn: () => void): void {
    if (this.disposed) {
      safeRun(fn);
      return;
    }
    this.fns.push(fn);
  }

  on<K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: K,
    fn: (e: HTMLElementEventMap[K]) => void,
    opts?: AddEventListenerOptions,
  ): void;
  on<K extends keyof DocumentEventMap>(
    target: Document,
    type: K,
    fn: (e: DocumentEventMap[K]) => void,
    opts?: AddEventListenerOptions,
  ): void;
  on<K extends keyof WindowEventMap>(target: Window, type: K, fn: (e: WindowEventMap[K]) => void, opts?: AddEventListenerOptions): void;
  on(target: EventTarget, type: string, fn: (e: Event) => void, opts?: AddEventListenerOptions): void;
  on(target: EventTarget, type: string, fn: (e: Event) => void, opts?: AddEventListenerOptions): void {
    target.addEventListener(type, fn, opts);
    this.add(() => target.removeEventListener(type, fn, opts));
  }

  timeout(fn: () => void, ms: number): void {
    const id = setTimeout(fn, ms);
    this.add(() => clearTimeout(id));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const fns = this.fns;
    this.fns = [];
    for (let i = fns.length - 1; i >= 0; i--) safeRun(fns[i]);
  }
}

function safeRun(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    console.error('[game] cleanup failed', err);
  }
}
