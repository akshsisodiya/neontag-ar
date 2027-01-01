// Reusable UI controls for the app-shell screens: buttons, segmented controls, switches, bottom sheets.

import { h, icon, setClass, setText, type Child, type IconName } from './dom';

export type ButtonVariant = 'primary' | 'accent' | 'ghost' | 'danger' | 'good';

export interface ButtonOptions {
  variant?: ButtonVariant;
  icon?: IconName;
  testid?: string;
  small?: boolean;
  /** Secondary line under the label (e.g. a disabled reason). */
  sub?: string;
  ariaLabel?: string;
  onClick?: (ev: MouseEvent) => void;
  /** The tap starts something: on Android it also enters fullscreen + locks landscape (ADR-0033, main.ts). */
  lockLandscape?: boolean;
}

/** A Graphite button. Its label lives in `.ui-btn__label` so it can be updated with setButtonLabel(). */
export function button(label: string, opts: ButtonOptions = {}): HTMLButtonElement {
  const cls = ['ui-btn', `ui-btn--${opts.variant ?? 'ghost'}`];
  if (opts.small) cls.push('ui-btn--small');
  const b = h(
    'button',
    { class: cls.join(' '), attrs: { type: 'button' }, testid: opts.testid },
    opts.icon ? icon(opts.icon) : null,
    h('span', { class: 'ui-btn__text' }, h('span', { class: 'ui-btn__label', text: label }), h('span', { class: 'ui-btn__sub', text: opts.sub ?? '', hidden: !opts.sub })),
  );
  if (opts.ariaLabel) b.setAttribute('aria-label', opts.ariaLabel);
  if (opts.lockLandscape) b.dataset.lockLandscape = '';
  if (opts.onClick) b.addEventListener('click', opts.onClick);
  return b;
}

export function setButtonLabel(b: HTMLButtonElement, label: string, sub?: string): void {
  const l = b.querySelector('.ui-btn__label');
  if (l && l.textContent !== label) l.textContent = label;
  const s = b.querySelector<HTMLElement>('.ui-btn__sub');
  if (s) {
    const text = sub ?? '';
    if (s.textContent !== text) s.textContent = text;
    s.hidden = !text;
  }
}

/** Round icon-only button (needs an accessible label). */
export function iconButton(name: IconName, label: string, opts: { testid?: string; onClick?: (ev: MouseEvent) => void; cls?: string } = {}): HTMLButtonElement {
  const b = h('button', { class: `ui-iconbtn${opts.cls ? ` ${opts.cls}` : ''}`, attrs: { type: 'button', 'aria-label': label, title: label }, testid: opts.testid }, icon(name));
  if (opts.onClick) b.addEventListener('click', opts.onClick);
  return b;
}

// ---------------------------------------------------------------------------------------------------------------
// Segmented control (radio group)
// ---------------------------------------------------------------------------------------------------------------

export interface SegmentOption<T> {
  value: T;
  label: string;
}

export interface Segmented<T> {
  el: HTMLElement;
  set(value: T): void;
  setDisabled(disabled: boolean): void;
}

export function segmented<T extends string | number>(opts: {
  label: string;
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  testid?: string;
}): Segmented<T> {
  let current = opts.value;
  let disabled = false;
  const buttons = opts.options.map((o) => {
    const b = h('button', {
      class: 'ui-seg__opt',
      text: o.label,
      attrs: { type: 'button', role: 'radio', 'data-value': String(o.value) },
    });
    b.addEventListener('click', () => {
      if (disabled || o.value === current) return;
      opts.onChange(o.value);
    });
    return b;
  });
  const group = h('div', { class: 'ui-seg__opts', attrs: { role: 'radiogroup', 'aria-label': opts.label } }, ...buttons);
  // Arrow keys move between options (radio-group keyboard pattern).
  group.addEventListener('keydown', (ev) => {
    if (disabled || (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft')) return;
    const idx = opts.options.findIndex((o) => o.value === current);
    const next = opts.options[(idx + (ev.key === 'ArrowRight' ? 1 : opts.options.length - 1)) % opts.options.length];
    ev.preventDefault();
    opts.onChange(next.value);
    // Focus follows the selection (set() moved tabIndex 0 to it), or stays put if onChange did not select it.
    const sel = opts.options.findIndex((o) => o.value === current);
    if (sel >= 0 && document.activeElement !== buttons[sel]) buttons[sel].focus();
  });
  const el = h('div', { class: 'ui-seg', testid: opts.testid }, h('div', { class: 'ui-seg__label', text: opts.label }), group);
  const set = (value: T): void => {
    current = value;
    opts.options.forEach((o, i) => {
      const on = o.value === value;
      buttons[i].setAttribute('aria-checked', on ? 'true' : 'false');
      buttons[i].tabIndex = on ? 0 : -1;
      setClass(buttons[i], 'is-on', on);
    });
  };
  set(current);
  return {
    el,
    set,
    setDisabled(d: boolean) {
      disabled = d;
      for (const b of buttons) b.disabled = d;
      setClass(el, 'is-disabled', d);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Switch row
// ---------------------------------------------------------------------------------------------------------------

export interface Toggle {
  el: HTMLElement;
  input: HTMLInputElement;
  set(on: boolean): void;
}

export function toggleRow(opts: { label: string; hint?: string; icon?: IconName; checked: boolean; onChange: (on: boolean) => void; testid?: string }): Toggle {
  const input = h('input', { class: 'ui-switch__input', attrs: { type: 'checkbox', role: 'switch' }, testid: opts.testid });
  input.checked = opts.checked;
  input.addEventListener('change', () => opts.onChange(input.checked));
  const el = h(
    'label',
    { class: 'ui-toggle' },
    opts.icon ? icon(opts.icon, 'ui-toggle__icon') : null,
    h('span', { class: 'ui-toggle__text' }, h('span', { class: 'ui-toggle__label', text: opts.label }), opts.hint ? h('span', { class: 'ui-toggle__hint', text: opts.hint }) : null),
    h('span', { class: 'ui-switch' }, input, h('span', { class: 'ui-switch__track', attrs: { 'aria-hidden': 'true' } })),
  );
  return {
    el,
    input,
    set(on: boolean) {
      input.checked = on;
    },
  };
}

/** A row that opens something: looks like a switch row, with an arrow. */
export function rowButton(opts: { label: string; hint: string; icon: IconName; onClick: () => void; testid?: string }): { el: HTMLButtonElement; set(label: string, hint: string): void } {
  const label = h('span', { class: 'ui-toggle__label', text: opts.label });
  const hint = h('span', { class: 'ui-toggle__hint', text: opts.hint });
  const el = h(
    'button',
    { class: 'ui-toggle ui-rowbtn', attrs: { type: 'button' }, testid: opts.testid, on: { click: opts.onClick } },
    icon(opts.icon, 'ui-toggle__icon'),
    h('span', { class: 'ui-toggle__text' }, label, hint),
    icon('chevron', 'ui-toggle__icon'),
  );
  return {
    el,
    set(l, t) {
      setText(label, l);
      setText(hint, t);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Bottom sheet (modal)
// ---------------------------------------------------------------------------------------------------------------

export interface SheetHandle {
  el: HTMLElement;
  close(): void;
}

/** Close functions of the open sheets, newest last (the system back button closes the newest, ADR-0021). */
const openSheets: (() => void)[] = [];
let sheetsListener: (() => void) | null = null;

/** Number of sheets currently open. */
export function openSheetCount(): number {
  return openSheets.length;
}

/** Closes the newest open sheet; false when none is open. */
export function closeTopSheet(): boolean {
  const close = openSheets[openSheets.length - 1];
  if (!close) return false;
  close();
  return true;
}

/** Called whenever a sheet opens or closes (main.ts re-syncs its history guard). One listener. */
export function onSheetsChange(cb: (() => void) | null): void {
  sheetsListener = cb;
}

/**
 * A yes / no sheet. `result` resolves true on OK; false on cancel, close, Escape, backdrop, system back or close()
 * (screens close it when they unmount).
 */
export function confirmSheet(opts: { title: string; text: string; okLabel: string; cancelLabel?: string; testid?: string }): SheetHandle & { result: Promise<boolean> } {
  let handle: SheetHandle | null = null;
  const result = new Promise<boolean>((resolve) => {
    let answer = false;
    const ok = button(opts.okLabel, { variant: 'danger', testid: 'confirm-sheet-ok' });
    const cancel = button(opts.cancelLabel ?? 'Cancel', { variant: 'ghost', testid: 'confirm-sheet-cancel' });
    const sheet = openSheet({
      title: opts.title,
      testid: opts.testid ?? 'confirm-sheet',
      body: [h('p', { class: 'ui-note', text: opts.text }), h('div', { class: 'scr-actions' }, ok, cancel)],
      onClose: () => resolve(answer),
    });
    ok.addEventListener('click', () => {
      answer = true;
      sheet.close();
    });
    cancel.addEventListener('click', () => sheet.close());
    handle = sheet;
  });
  // The executor ran synchronously, so the sheet exists.
  const sheet = handle as unknown as SheetHandle;
  return { el: sheet.el, close: sheet.close, result };
}

/** Opens a modal bottom sheet over the whole app. Escape / backdrop / close button dismiss it. */
export function openSheet(opts: {
  title: string;
  body: Child[];
  testid?: string;
  onClose?: () => void;
  /** Small text beside the title. */
  sub?: Child;
  /** Extra class of the sheet (its panel may then have its own size). */
  cls?: string;
  /** A button with this word instead of the X. */
  done?: string;
}): SheetHandle {
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let closed = false;
  const titleId = `sheet-title-${Math.random().toString(36).slice(2, 8)}`;
  const closeBtn = opts.done ? button(opts.done, { testid: 'sheet-close' }) : iconButton('close', 'Close', { testid: 'sheet-close' });
  const panel = h(
    'div',
    { class: 'ui-sheet__panel', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1' } },
    h('div', { class: 'ui-sheet__head' }, h('h2', { class: 'ui-sheet__title', text: opts.title, attrs: { id: titleId } }), opts.sub, closeBtn),
    h('div', { class: 'ui-sheet__body' }, ...opts.body),
  );
  const backdrop = h('div', { class: 'ui-sheet__backdrop' });
  const root = h('div', { class: `ui-sheet${opts.cls ? ` ${opts.cls}` : ''}`, testid: opts.testid }, backdrop, panel);

  const onKey = (ev: KeyboardEvent): void => {
    // Only the newest: a question over a sheet closes alone.
    if (ev.key === 'Escape' && openSheets[openSheets.length - 1] === close) {
      ev.preventDefault();
      close();
    }
  };
  const close = (): void => {
    if (closed) return;
    closed = true;
    const i = openSheets.indexOf(close);
    if (i >= 0) openSheets.splice(i, 1);
    document.removeEventListener('keydown', onKey, true);
    root.classList.add('is-closing');
    // Let the exit animation play (it is disabled with prefers-reduced-motion).
    const remove = (): void => root.remove();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) remove();
    else setTimeout(remove, 180);
    previousFocus?.focus({ preventScroll: true });
    opts.onClose?.();
    sheetsListener?.();
  };
  closeBtn.addEventListener('click', close);
  backdrop.addEventListener('click', close);
  document.addEventListener('keydown', onKey, true);
  document.body.append(root);
  panel.focus({ preventScroll: true });
  openSheets.push(close);
  sheetsListener?.();
  return { el: root, close };
}
