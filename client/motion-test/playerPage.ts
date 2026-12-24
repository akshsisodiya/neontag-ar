// Player phone: agree, type the code, hold the phone as in the game (issue #94).

import { h, setText } from '../src/ui/dom';
import { MT_CODE_LENGTH, slotLetter } from '../../shared/motionTest';
import { RelayLink } from './link';
import { consent, createSensorFeed, deviceName, keepScreenOn, phoneStore } from './page';

/** Without an answer for this long the player is told. */
const SLOW_MS = 5000;

export function playerPage(root: HTMLElement, code: string): void {
  const feed = createSensorFeed();
  const codeInput = h('input', { class: 'code', testid: 'join-code', attrs: { maxlength: String(MT_CODE_LENGTH), autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' } });
  codeInput.value = code;
  const nameInput = h('input', { testid: 'join-name', attrs: { maxlength: '16', autocomplete: 'off', placeholder: 'Player A, B, C ... (given by itself)' } });
  const error = h('p', { class: 'error', testid: 'join-error', attrs: { role: 'alert' } });
  const progress = h('p', { testid: 'join-progress', attrs: { role: 'status' } });
  const button = h('button', { class: 'main', text: 'I agree: send my movement', testid: 'join-go', attrs: { type: 'submit' } });
  const form = h(
    'form',
    null,
    h('label', null, 'Code from the filming phone', codeInput),
    h('label', null, 'Name shown on the filming phone (not saved, may stay empty)', nameInput),
    button,
    progress,
    error,
  );
  root.replaceChildren(h('main', { class: 'page' }, h('h1', { text: 'Player phone' }), consent('player'), form));

  form.addEventListener('submit', (ev) => {
    // First of all, still inside the tap: iPhones ask for motion access only then.
    const asked = feed.request();
    ev.preventDefault();
    const c = codeInput.value.trim().toUpperCase();
    if (c.length !== MT_CODE_LENGTH) {
      setText(error, `The code has ${MT_CODE_LENGTH} characters. It is on the filming phone.`);
      return;
    }
    setText(error, '');
    button.disabled = true;
    void asked.finally(() => join(c, nameInput.value));
  });

  function join(joinCode: string, name: string): void {
    const awake = keepScreenOn();
    const beganAt = performance.now();
    const saved = phoneStore.get('join').split(' ');
    let key = saved[0] === joinCode ? (saved[1] ?? '') : '';
    let slot = -1;
    let hostOn = false;
    let recording = false;
    let batches = 0;
    let lastSentAt = -Infinity;

    const letter = h('div', { class: 'sending__letter', testid: 'player-letter' });
    const who = h('div', { class: 'quiet', testid: 'player-name' });
    const state = h('div', { class: 'sending__state', testid: 'player-state', attrs: { role: 'status' } });
    const detail = h('div', { testid: 'player-detail' });
    const numbers = h('div', { class: 'quiet numbers', testid: 'player-numbers' });
    const hint = h('div', { class: 'warn', testid: 'player-hint' });
    const again = h('button', { text: 'Allow motion access', testid: 'player-again', hidden: true, on: { click: () => void feed.request() } });
    const stop = h('button', { text: 'Stop and leave', testid: 'player-stop' });
    const box = h('main', { class: 'sending', testid: 'player' }, letter, who, state, detail, numbers, hint, h('div', { class: 'row' }, again, stop));

    const link = new RelayLink(() => ({ t: 'join', code: joinCode, name, device: deviceName(navigator.userAgent), ...(key ? { key } : {}) }));
    link.onMessage = (msg) => {
      if (msg.t === 'joined') {
        key = msg.key;
        phoneStore.set('join', `${joinCode} ${key}`);
        slot = msg.slot;
        setText(letter, slotLetter(slot));
        setText(who, msg.name);
        if (!box.isConnected) root.replaceChildren(box);
      } else if (msg.t === 'state') {
        hostOn = msg.host;
        recording = msg.recording;
      }
      draw();
    };
    link.onStatus = (s) => {
      if (s === 'closed' && link.testOver) phoneStore.set('join', '');
      if (s === 'closed' && slot < 0) {
        clearInterval(timer);
        setText(progress, '');
        setText(error, link.reason || 'The server closed the connection.');
        button.disabled = false;
      }
      draw();
    };
    stop.addEventListener('click', () => {
      phoneStore.set('join', '');
      link.close();
      location.reload();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') link.wake();
    });
    feed.start(link.clock, (t0, s) => {
      if (slot < 0) return;
      if (link.send({ t: 'motion', t0, s, compass: feed.motion.source, clockErr: link.clock.errorMs, screen: feed.screenAngle })) {
        batches++;
        lastSentAt = performance.now();
      }
    });
    const timer = setInterval(draw, 250);
    link.connect();
    draw();

    function draw(): void {
      if (slot < 0) {
        if (link.status !== 'closed') setText(progress, performance.now() - beganAt < SLOW_MS ? 'Connecting ...' : 'No connection to the server, trying again. Check the internet connection.');
        return;
      }
      const sensor = feed.health;
      let kind: 'sending' | 'waiting' | 'problem' = 'waiting';
      let title = 'Connecting ...';
      let text = '';
      if (link.status === 'closed') {
        [kind, title, text] = ['problem', 'Not sending', link.reason || 'The test has ended.'];
      } else if (sensor === 'denied') {
        [kind, title, text] = ['problem', 'No motion access', 'iPhone: close this tab, open the link again and tap "Allow". You keep your letter. Android: allow "Motion sensors" in the site settings.'];
      } else if (sensor === 'nothing' || sensor === 'frozen') {
        [kind, title, text] = ['problem', 'The sensors give nothing', 'Move the phone. If this stays, tell the operator: this phone or browser cannot take part.'];
      } else if (link.status !== 'open') {
        title = 'Connection lost, trying again ...';
      } else if (sensor === 'ok' && performance.now() - lastSentAt < 1500) {
        [kind, title] = ['sending', recording ? 'Sending · being recorded' : 'Sending'];
        text = hostOn ? 'Hold the phone sideways with both hands, as in the game.' : 'The filming phone is not connected right now.';
      } else {
        title = 'Starting ...';
      }
      box.dataset.state = kind;
      setText(state, title);
      setText(detail, text);
      again.hidden = sensor !== 'denied' && sensor !== 'nothing';
      const m = feed.latest;
      setText(
        numbers,
        m
          ? `turn ${Math.round(((m.yaw % 360) + 360) % 360)}° · tilt ${Math.round(m.pitch)}° · compass ${m.heading === null ? 'none' : `${Math.round(((m.heading % 360) + 360) % 360)}°`} · clock ±${link.clock.errorMs} ms · ${batches} sent`
          : `clock ±${link.clock.errorMs} ms · ${batches} sent`,
      );
      const hints = [];
      if (kind === 'sending' && innerHeight > innerWidth) hints.push('Turn the phone sideways.');
      if (kind === 'sending' && m && m.heading === null) hints.push('No compass on this phone: the test works, but only by movement.');
      if (!awake()) hints.push('The screen may switch off: touch it now and then.');
      setText(hint, hints.join(' '));
    }
  }
}
