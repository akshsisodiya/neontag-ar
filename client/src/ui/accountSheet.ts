// "Your account" (ADR-0059): the sign-in buttons for a guest, the profile for somebody signed in. Opened from Home and from Settings,
// never by itself.
//
// Buttons: both the same size, Apple first. Apple's rules: white on a dark page, title 43% of the height, logo file as high as the
// button. Google's: the coloured G only on white, so its light button (#FFFFFF, line #747775, text #1F1F1F). Logos: assets/signin/README.md.

import { signInStart, type AuthProvider } from '../../../shared/account';
import googleG from '../assets/signin/google-g.png?url';
import {
  ACCOUNT_TITLE,
  DELETE_FAILED,
  DELETE_LABEL,
  DELETE_QUESTION,
  DOWN_TEXT,
  SAME_BUTTON_TEXT,
  SAVED_TEXT,
  SIGN_IN_WHY,
  SIGN_OUT_FAILED,
  SIGN_OUT_LABEL,
  UNSAVED_TEXT,
  deletedMessage,
  signInLabel,
  signInMessage,
  signedInText,
} from './accountText';
import { accountView, type AccountView } from './accountView';
import { h, icon, setText } from './dom';
import { LOOKS, figureFor } from './lobby/looks';
import { figureView } from './lobby/figure';
import { loadSavedSignature } from '../game/signatureStore';
import type { ShellContext } from './shell';
import { button, confirmSheet, openSheet, setButtonLabel, type SheetHandle } from './widgets';

// Words only the web app needs so far.
export const SIGN_IN_ENTRY = 'Sign in';
const SIGNED_OUT = 'Signed out';
const NO_CALLSIGN = 'No callsign yet';
const ENDED = 'You were already signed out. To delete the account, sign in again first';

/** Apple's file is missing so far (see the README): the glob finds it as soon as it is there. */
const appleLogo = Object.values(import.meta.glob<string>('../assets/signin/apple-logo-text-black.svg', { eager: true, query: '?url', import: 'default' }))[0];
const LOGOS: Record<AuthProvider, string | undefined> = { apple: appleLogo, google: googleG };

function providerButton(provider: AuthProvider): HTMLButtonElement {
  const logo = LOGOS[provider];
  return h(
    'button',
    { class: `acc-provider acc-provider--${provider}`, attrs: { type: 'button' }, testid: `account-${provider}` },
    logo && h('img', { class: 'acc-provider__logo', attrs: { src: logo, alt: '', draggable: 'false' } }),
    h('span', { text: signInLabel(provider) }),
  );
}

export const currentAccountView = (ctx: ShellContext): AccountView =>
  accountView(ctx.account.store.state, ctx.store.room !== null || ctx.store.session !== null || ctx.store.busy);

/** The quiet word beside "Callsign" and the row in Settings; null: nothing to show. */
export function accountEntry(ctx: ShellContext): { label: string; detail: string } | null {
  const view = currentAccountView(ctx);
  if (view.kind === 'none') return null;
  return view.kind === 'sign-in' ? { label: SIGN_IN_ENTRY, detail: 'Keeps your callsign and character' } : { label: ACCOUNT_TITLE, detail: signedInText(view.provider) };
}

/** `leave` changes the page to the given address. */
export function openAccountSheet(ctx: ShellContext, opts: { leave(url: string): void; onClose(): void }): SheetHandle {
  const { store } = ctx.account;
  const body = h('div', { class: 'acc' });
  let shown = '';
  let closed = false;
  let question: SheetHandle | null = null;
  let update = (): void => undefined;

  const signIn = (providers: readonly AuthProvider[]): void => {
    const buttons = providers.map((p) => {
      const b = providerButton(p);
      b.addEventListener('click', () => {
        // Without a connection the browser's own error page would replace the game.
        const problem = ctx.conn.status !== 'open' ? signInMessage('unavailable') : null;
        if (problem) return ctx.toast(problem.text, problem.kind);
        for (const other of buttons) other.disabled = true;
        b.classList.add('is-busy');
        opts.leave(signInStart(p, { client: 'web' }));
      });
      return b;
    });
    body.replaceChildren(
      h('p', { class: 'ui-note', text: SIGN_IN_WHY }),
      h('div', { class: 'acc-providers' }, ...buttons),
      h('p', { class: 'ui-note acc-small' }, providers.length > 1 && `${SAME_BUTTON_TEXT} `, h('a', { attrs: { href: '/privacy/' }, text: 'Privacy' })),
    );
  };

  const profile = (provider: AuthProvider): void => {
    const face = figureView();
    const picture = h('div', { class: 'acc-face', attrs: { role: 'img' } }, face.el);
    const name = h('strong', { class: 'acc-me__name', testid: 'account-name' });
    const note = h('p', { class: 'ui-note acc-state', attrs: { role: 'status' }, testid: 'account-note' });
    const out = button(SIGN_OUT_LABEL, { icon: 'exit', testid: 'account-sign-out' });
    const del = button(DELETE_LABEL, { variant: 'danger', testid: 'account-delete' });
    const working = (b: HTMLButtonElement | null): void => {
      out.disabled = del.disabled = b !== null;
      for (const x of [out, del]) x.classList.toggle('is-busy', x === b);
    };
    out.addEventListener('click', () => {
      working(out);
      void store.signOut().then((ok) => {
        working(null);
        ctx.toast(ok ? SIGNED_OUT : SIGN_OUT_FAILED, ok ? 'success' : 'error');
        if (ok) sheet.close();
      });
    });
    del.addEventListener('click', () => {
      const ask = confirmSheet({ title: DELETE_QUESTION.title, text: DELETE_QUESTION.text, okLabel: DELETE_QUESTION.ok, cancelLabel: DELETE_QUESTION.cancel, testid: 'account-delete-sheet' });
      question = ask;
      void ask.result.then(async (yes) => {
        question = null;
        if (!yes || closed) return;
        working(del);
        setButtonLabel(del, 'Deleting…');
        const done = await store.deleteAccount();
        working(null);
        setButtonLabel(del, DELETE_LABEL);
        if (done) ctx.toast(deletedMessage(done, provider), 'success', 8_000);
        else ctx.toast(store.state.account ? DELETE_FAILED : ENDED, 'error');
        if (done) sheet.close();
      });
    });
    body.replaceChildren(
      h('div', { class: 'acc-me' }, picture, h('div', { class: 'acc-me__text' }, name, h('span', { class: 'acc-me__with' }, icon('check'), signedInText(provider)), note)),
      h('div', { class: 'scr-actions' }, out, del),
    );
    update = () => {
      const view = currentAccountView(ctx);
      const { name: callsign, look } = ctx.settings;
      const saved = loadSavedSignature();
      setText(name, callsign.trim() || NO_CALLSIGN);
      // No character picked yet: the grey figure, as in the lobby before a scan.
      face.set(figureFor(look ?? 0, look !== null, 'idle', saved?.swatch ?? null));
      picture.setAttribute('aria-label', look === null ? 'No character yet' : `Your character: ${LOOKS[look]?.name ?? ''}`);
      if (view.kind === 'profile') setText(note, { saved: SAVED_TEXT, unsaved: UNSAVED_TEXT, down: DOWN_TEXT }[view.note]);
    };
  };

  const render = (): void => {
    if (closed) return;
    const view = currentAccountView(ctx);
    const key = view.kind === 'sign-in' ? view.providers.join() : view.kind === 'profile' ? `me ${view.provider}` : 'none';
    if (key !== shown) {
      shown = key;
      update = () => undefined;
      if (view.kind === 'sign-in') signIn(view.providers);
      else if (view.kind === 'profile') profile(view.provider);
      // A room was joined or taken up again behind the sheet.
      else if (store.state.options?.status === 'ready') queueMicrotask(() => sheet.close());
      else body.replaceChildren(h('p', { class: 'ui-note', text: DOWN_TEXT }));
    }
    update();
  };
  // Back from Apple with the browser's Back button: the old page may come back as it was, with its buttons off.
  const shownAgain = (ev: PageTransitionEvent): void => {
    if (!ev.persisted) return;
    shown = '';
    render();
  };

  render();
  const offs = [ctx.account.onChange(render), ctx.store.subscribe(render)];
  window.addEventListener('pageshow', shownAgain);
  const sheet = openSheet({
    title: ACCOUNT_TITLE,
    testid: 'account-sheet',
    cls: 'acc-sheet',
    body: [body],
    onClose: () => {
      closed = true;
      for (const off of offs) off();
      window.removeEventListener('pageshow', shownAgain);
      question?.close();
      opts.onClose();
    },
  });
  return sheet;
}
