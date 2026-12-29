// Hidden page for the movement test of issue #94 / docs/motion-test.md. Not linked from the game and not part of its bundle
// (vite.motion-test.config.ts). Removed again after the decision in issue #91 (ADR-0043).

import { h } from '../src/ui/dom';
import { filmPage } from './filmPage';
import { playerPage } from './playerPage';

const app = document.getElementById('app');
if (!app) throw new Error('#app missing');
const root: HTMLElement = app;

function choose(): void {
  root.replaceChildren(
    h(
      'main',
      { class: 'page', testid: 'choose' },
      h('h1', { text: 'Light Ops movement test' }),
      h('p', { text: 'This page checks one question: do the hands that a camera sees move like the phone in them? One phone films, two or more others send how they move. It is not the game.' }),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'main', text: 'This phone films', testid: 'choose-film', on: { click: () => filmPage(root) } }),
        h('button', { text: 'This phone is a player', testid: 'choose-player', on: { click: () => playerPage(root, '') } }),
      ),
    ),
  );
}

const code = decodeURIComponent(location.hash.slice(1)).trim().toUpperCase();
if (/^[A-Z0-9]{6}$/.test(code)) playerPage(root, code);
else choose();
// Another QR code scanned while the page is open.
addEventListener('hashchange', () => location.reload());
