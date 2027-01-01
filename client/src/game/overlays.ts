// Modal layers of the game / calibration screens: loading progress, error with Retry (camera / AR start-up),
// the in-game menu sheet and a confirm dialog. Plain DOM; names and messages go through textContent.

import { Disposer, h, setHidden, setText } from './dom';
import { icon, ICONS } from './Hud';

/** Full-screen "starting AR" panel with a progress bar and stage text. */
export class LoadingOverlay {
  readonly el: HTMLElement;
  private readonly stage: HTMLElement;
  private readonly fill: HTMLElement;
  private readonly d = new Disposer();

  constructor(title: string, exitLabel: string, onExit: () => void) {
    this.stage = h('div', { class: 'nt-loading__stage', text: 'Starting camera…' });
    this.fill = h('div', { class: 'nt-progress__fill' });
    const exit = h('button', { class: 'nt-btn nt-btn--ghost', text: exitLabel, attrs: { type: 'button', 'data-testid': 'loading-exit' } });
    this.d.on(exit, 'click', onExit);
    this.el = h(
      'div',
      { class: 'nt-layer nt-loading', attrs: { role: 'dialog', 'aria-live': 'polite', 'data-testid': 'loading-overlay' } },
      h(
        'div',
        { class: 'nt-card' },
        h('div', { class: 'nt-loading__spinner', attrs: { 'aria-hidden': 'true' } }),
        h('div', { class: 'nt-card__title', text: title }),
        this.stage,
        h('div', { class: 'nt-progress', attrs: { 'aria-hidden': 'true' } }, this.fill),
        h('div', { class: 'nt-card__hint', text: 'The first start downloads the pose AI (a few MB).' }),
        exit,
      ),
    );
  }

  get visible(): boolean {
    return !this.el.hidden;
  }

  set(stage: string, fraction: number | null): void {
    setText(this.stage, stage);
    const f = fraction === null || !Number.isFinite(fraction) ? 0 : Math.max(0, Math.min(1, fraction));
    this.fill.style.transform = `scaleX(${f.toFixed(3)})`;
    this.el.classList.toggle('is-indeterminate', fraction === null);
  }

  show(): void {
    setHidden(this.el, false);
  }

  hide(): void {
    setHidden(this.el, true);
  }

  dispose(): void {
    this.d.dispose();
    this.el.remove();
  }
}

export interface ErrorContent {
  /** Short machine-readable kind (data attribute for tests), e.g. 'camera:denied'. */
  kind: string;
  title: string;
  lines: string[];
  retryLabel?: string;
  onRetry?: () => void;
  exitLabel: string;
  onExit: () => void;
}

/** Full-screen error card with Retry / Exit buttons. */
export class ErrorOverlay {
  readonly el: HTMLElement;
  private readonly card: HTMLElement;
  private d = new Disposer();
  private current: string | null = null;

  constructor() {
    this.card = h('div', { class: 'nt-card nt-card--error' });
    this.el = h('div', { class: 'nt-layer nt-error', hidden: true, attrs: { role: 'alertdialog', 'data-testid': 'error-overlay' } }, this.card);
  }

  /** The kind of the error being shown, or null. */
  get kind(): string | null {
    return this.current;
  }

  show(c: ErrorContent): void {
    this.d.dispose();
    this.d = new Disposer();
    this.current = c.kind;
    this.el.dataset.kind = c.kind;
    this.card.replaceChildren(
      h('div', { class: 'nt-card__badge', text: '!' }),
      h('div', { class: 'nt-card__title', text: c.title }),
      ...c.lines.map((line) => h('p', { class: 'nt-card__text', text: line })),
    );
    const actions = h('div', { class: 'nt-card__actions' });
    if (c.onRetry) {
      const retry = h('button', { class: 'nt-btn nt-btn--primary', text: c.retryLabel ?? 'Retry', attrs: { type: 'button', 'data-testid': 'error-retry' } });
      const onRetry = c.onRetry;
      this.d.on(retry, 'click', () => onRetry());
      actions.append(retry);
    }
    const exit = h('button', { class: 'nt-btn nt-btn--ghost', text: c.exitLabel, attrs: { type: 'button', 'data-testid': 'error-exit' } });
    this.d.on(exit, 'click', () => c.onExit());
    actions.append(exit);
    this.card.append(actions);
    setHidden(this.el, false);
  }

  hide(): void {
    this.current = null;
    delete this.el.dataset.kind;
    setHidden(this.el, true);
  }

  dispose(): void {
    this.d.dispose();
    this.el.remove();
  }
}

export interface MenuItem {
  id: string;
  label: string;
  /** Toggle items show an on/off state. */
  toggle?: boolean;
  danger?: boolean;
  onSelect: () => void;
}

/** In-game menu (bottom sheet). Items are rebuilt every time it opens (host status etc. may change). */
export class MenuSheet {
  readonly el: HTMLElement;
  private readonly list: HTMLElement;
  private d = new Disposer();
  private readonly base = new Disposer();

  constructor(title: string, onClose: () => void) {
    this.list = h('div', { class: 'nt-menu__list' });
    const close = h('button', { class: 'nt-iconbtn nt-menu__close', attrs: { type: 'button', 'aria-label': 'Close menu', 'data-testid': 'menu-close' } }, icon(ICONS.close));
    this.base.on(close, 'click', onClose);
    const sheet = h(
      'div',
      { class: 'nt-menu__sheet nt-panel', attrs: { role: 'dialog', 'aria-label': title } },
      h('div', { class: 'nt-menu__head' }, h('div', { class: 'nt-menu__title', text: title }), close),
      this.list,
    );
    this.el = h('div', { class: 'nt-layer nt-menu', hidden: true, attrs: { 'data-testid': 'menu' } }, sheet);
    // Tap on the dimmed backdrop closes the menu.
    this.base.on(this.el, 'click', (e) => {
      if (e.target === this.el) onClose();
    });
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  open(items: MenuItem[]): void {
    this.d.dispose();
    this.d = new Disposer();
    this.list.replaceChildren(
      ...items.map((it) => {
        const b = h('button', {
          class: `nt-btn nt-menu__item${it.danger ? ' nt-btn--danger' : ''}`,
          attrs: { type: 'button', 'data-testid': `menu-${it.id}` },
        });
        b.append(h('span', { text: it.label }));
        if (it.toggle !== undefined) {
          b.append(h('span', { class: `nt-toggle${it.toggle ? ' is-on' : ''}`, text: it.toggle ? 'ON' : 'OFF' }));
          b.setAttribute('aria-pressed', String(it.toggle));
        }
        this.d.on(b, 'click', () => it.onSelect());
        return b;
      }),
    );
    setHidden(this.el, false);
  }

  close(): void {
    this.d.dispose();
    this.d = new Disposer();
    setHidden(this.el, true);
  }

  dispose(): void {
    this.d.dispose();
    this.base.dispose();
    this.el.remove();
  }
}

/** Yes / no dialog. ask() resolves true on confirm, false on cancel (or when superseded / disposed). */
export class ConfirmDialog {
  readonly el: HTMLElement;
  private readonly title: HTMLElement;
  private readonly text: HTMLElement;
  private readonly ok: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private readonly d = new Disposer();
  private resolve: ((v: boolean) => void) | null = null;

  constructor() {
    this.title = h('div', { class: 'nt-card__title' });
    this.text = h('p', { class: 'nt-card__text' });
    this.ok = h('button', { class: 'nt-btn nt-btn--danger', attrs: { type: 'button', 'data-testid': 'confirm-ok' } });
    this.cancel = h('button', { class: 'nt-btn nt-btn--ghost', attrs: { type: 'button', 'data-testid': 'confirm-cancel' } });
    this.el = h(
      'div',
      { class: 'nt-layer nt-confirm', hidden: true, attrs: { role: 'alertdialog', 'data-testid': 'confirm' } },
      h('div', { class: 'nt-card' }, this.title, this.text, h('div', { class: 'nt-card__actions' }, this.ok, this.cancel)),
    );
    this.d.on(this.ok, 'click', () => this.finish(true));
    this.d.on(this.cancel, 'click', () => this.finish(false));
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  ask(title: string, text: string, okLabel: string, cancelLabel = 'Cancel', danger = true): Promise<boolean> {
    this.finish(false);
    this.ok.classList.toggle('nt-btn--danger', danger);
    this.ok.classList.toggle('nt-btn--primary', !danger);
    setText(this.title, title);
    setText(this.text, text);
    setText(this.ok, okLabel);
    setText(this.cancel, cancelLabel);
    setHidden(this.el, false);
    return new Promise<boolean>((resolve) => {
      this.resolve = resolve;
    });
  }

  /** Closes the dialog as if cancelled (system back button). */
  dismiss(): void {
    this.finish(false);
  }

  dispose(): void {
    this.finish(false);
    this.d.dispose();
    this.el.remove();
  }

  private finish(v: boolean): void {
    setHidden(this.el, true);
    const r = this.resolve;
    this.resolve = null;
    r?.(v);
  }
}
