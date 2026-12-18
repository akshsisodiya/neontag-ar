// Transient messages at the top of the screen (AppContext.toast).

import { h, icon, type IconName } from './dom';

export type ToastKind = 'info' | 'error' | 'success';

const ICON_FOR: Record<ToastKind, IconName> = { info: 'info', error: 'close', success: 'check' };
const MAX_VISIBLE = 3;

interface Entry {
  el: HTMLElement;
  message: string;
  timer: ReturnType<typeof setTimeout>;
}

export class Toaster {
  private readonly host: HTMLElement;
  private entries: Entry[] = [];

  constructor(parent: HTMLElement) {
    this.host = h('div', { class: 'app-toasts', attrs: { 'aria-live': 'polite', 'aria-atomic': 'false' }, testid: 'toasts' });
    parent.append(this.host);
  }

  show(message: string, kind: ToastKind = 'info', durationMs = kind === 'error' ? 4500 : 2800): void {
    // The same message again (e.g. repeated taps): extend the visible toast instead of stacking duplicates.
    const dup = this.entries.find((e) => e.message === message);
    if (dup) {
      clearTimeout(dup.timer);
      dup.timer = setTimeout(() => this.dismiss(dup), durationMs);
      dup.el.classList.remove('is-bump');
      void dup.el.offsetWidth; // restart the bump animation
      dup.el.classList.add('is-bump');
      return;
    }
    const el = h(
      'div',
      { class: `app-toast app-toast--${kind}`, attrs: { role: kind === 'error' ? 'alert' : 'status' }, testid: 'toast' },
      icon(ICON_FOR[kind], 'app-toast__icon'),
      h('span', { class: 'app-toast__text', text: message }),
    );
    const entry: Entry = { el, message, timer: setTimeout(() => this.dismiss(entry), durationMs) };
    el.addEventListener('click', () => this.dismiss(entry));
    this.entries.push(entry);
    this.host.append(el);
    while (this.entries.length > MAX_VISIBLE) this.dismiss(this.entries[0]);
  }

  private dismiss(entry: Entry): void {
    const i = this.entries.indexOf(entry);
    if (i < 0) return;
    this.entries.splice(i, 1);
    clearTimeout(entry.timer);
    entry.el.classList.add('is-leaving');
    setTimeout(() => entry.el.remove(), 200);
  }
}
