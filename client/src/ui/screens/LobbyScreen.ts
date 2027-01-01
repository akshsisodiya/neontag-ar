// Lobby (ADR-0056): the squad stands together on one stage, the controls lie at the edges. Top bar: leave, code, invite, match length,
// settings, last results, connection. Bottom bar: outfit scan, motion, team, Ready / Start. A QR card stands beside up to four players.
// Everything else is in sheets: settings / rules, invite, one player, own character, motion.

import { LOOK_COUNT, MAX_PLAYERS, SETTINGS_OPTIONS, TEAM_COLORS, TEAM_NAMES, type GameSettings, type TeamId } from '../../../../shared/constants';
import type { PlayerState, RoomSnapshot } from '../../../../shared/protocol';
import { LookAlikeFinder } from '../../game/lookAlikes';
import { clearSavedSignature, isOldScan, loadSavedSignature, saveSignature, scanToSend, signatureMessage, wantsBetterScan, type SavedSignature } from '../../game/signatureStore';
import type { Screen } from '../../types';
import { Disposer, copyText, h, icon, setClass, setText } from '../dom';
import { fontsReady } from '../fonts';
import { durationLabel, inviteUrl, matchRule, placeLabel, placeRule, withPendingSettings, type PendingSettings } from '../format';
import { figureView } from '../lobby/figure';
import { KICK_SURE_MS, alikeNames, lookAlikeNote, mainButton, motionButton, motionQuestion, oldScanQuestion, playerCount, playerFacts, scanAge, scanButton, settingsFacts, settingsLine, stagePlayers, type MotionStatus } from '../lobby/lobbyView';
import { LOOKS, figureFor } from '../lobby/looks';
import { lobbyPicture } from '../lobby/pictures';
import { isSmallStage, type StagePlayer } from '../lobby/squad';
import { StageView, forgetTextWidths } from '../lobby/stage';
import { swatchBackground } from '../lobby/swatch';
import { MOTION_WHY, askMotion, motionRefused, willAskMotion } from '../motionConsent';
import { qrSvg } from '../qr';
import { connectionChip, type ShellContext } from '../shell';
import { button, confirmSheet, openSheet, segmented, setButtonLabel, type Segmented, type SheetHandle } from '../widgets';

/** Start stays disabled this long after a tap (a double tap would otherwise earn an INVALID_STATE error). */
const START_LOCK_MS = 2000;
/** The motion question comes once per start of the app, also where the phone answers neither yes nor no (desktop Chromium). */
let motionAnswered = false;
/** The old scan (its time) about which "Still wearing this?" opened by itself: once per start of the app. */
let askedAboutScan: number | null = null;
/** A tap on a setting or a character is shown this long while its snapshot is on the way (then the room's value wins again). */
const PENDING_MS = 2500;
/** The age of the scan on its button. */
const AGE_TICK_MS = 30_000;
/** How often the lobby looks whether the motion sensors deliver: until the first answer, and afterwards (a phone at rest sends nothing). */
const MOTION_PROBE_MS = 200;
const MOTION_WATCH_MS = 1000;
/** After this long the host's phone has reported its sensors, if it has any. */
const HOST_SETTLED_MS = 4000;
/** The room's word on this phone's movement is corrected at most this often; own Ready taps count as true for as long. */
const MOTION_REPORT_MS = 2500;

const NOT_CONNECTED = 'Not connected — try again in a moment';
/** Private place: the sensors only hold the bonus targets in the room (ADR-0034). */
const MOTION_WHY_TARGETS = 'With it, bonus targets stay where they are in the room when you turn your phone. The readings do not leave your phone.';

type SettingKey = keyof GameSettings;
type SheetKind = 'settings' | 'invite' | 'player' | 'look' | 'motion' | 'question' | 'scan' | 'leave';

/** A button of the bottom bar: picture, label, second line. */
function barButton(cls: string, testid: string, pictures: Node[], after: Node | null = null): { el: HTMLButtonElement; set(label: string, sub: string): void } {
  const label = h('span', { class: 'lob-bar__label' });
  const sub = h('span', { class: 'lob-bar__sub' });
  const el = h('button', { class: `lob-btn lob-bar ${cls}`, testid, attrs: { type: 'button' } }, ...pictures, h('span', { class: 'lob-bar__text' }, label, sub), after);
  return {
    el,
    set(l, s) {
      setText(label, l);
      setText(sub, s);
    },
  };
}

function lobButton(cls: string, testid: string, label: string | null, onClick: () => void, ...children: (Node | string)[]): HTMLButtonElement {
  const b = h('button', { class: `lob-btn${cls ? ` ${cls}` : ''}`, testid, attrs: { type: 'button' } }, ...children);
  if (label) b.setAttribute('aria-label', label);
  b.addEventListener('click', onClick);
  return b;
}

export function createLobbyScreen(ctx: ShellContext): Screen {
  const d = new Disposer();
  /** The open sheet; one at a time. */
  let sheet: { kind: SheetKind; handle: SheetHandle; update?: () => void } | null = null;

  function show(kind: SheetKind, make: (onClose: () => void) => SheetHandle, update?: () => void): void {
    sheet?.handle.close();
    const mine: { kind: SheetKind; handle: SheetHandle | null } = { kind, handle: null };
    const handle = make(() => {
      if (sheet?.handle === mine.handle) sheet = null;
    });
    mine.handle = handle;
    sheet = { kind, handle, update };
  }

  return {
    mount(root: HTMLElement) {
      const { store, conn } = ctx;
      let gone = false;
      d.add(() => (gone = true));
      const openedAt = Date.now();
      let small = false;

      // --- top bar ------------------------------------------------------------------------------------------
      const chip = connectionChip();
      const leaveBtn = lobButton('lob-btn--icon', 'lobby-leave', 'Leave the room', () => store.leave(), icon('exit'));
      const codeText = h('b', { class: 'lob-code__text', testid: 'lobby-code' });
      const codeBtn = lobButton('lob-code__copy', 'lobby-code-copy', null, () => void copy(store.room?.code ?? '', 'Room code copied'), codeText, icon('copy'));
      const count = h('em', { class: 'lob-code__count', testid: 'lobby-count' });
      const inviteWord = h('span', { class: 'lob-code__word', text: 'Invite' });
      const inviteBtn = lobButton('lob-code__invite', 'lobby-invite', null, () => openInvite(), icon('users'), inviteWord, count);
      const lengthBox = h('div', { class: 'lob-length', testid: 'lobby-length' });
      const settingsTitle = h('strong');
      const settingsSub = h('span', { class: 'lob-settings__sub', testid: 'lobby-settings-summary' });
      const settingsIcon = h('span', { class: 'lob-settings__icon' });
      const settingsBtn = lobButton('lob-settings', 'lobby-settings-edit', null, () => openSettings(), settingsIcon, h('span', { class: 'lob-settings__text' }, settingsTitle, settingsSub), icon('chevron', 'lob-chevron'));
      const resultsBtn = lobButton('lob-btn--icon', 'lobby-results', 'Last match results', () => ctx.navigate({ name: 'results' }), icon('trophy'));
      const header = h('header', { class: 'lob-top' }, leaveBtn, h('div', { class: 'lob-btn lob-code' }, codeBtn, inviteBtn), lengthBox, settingsBtn, resultsBtn, chip.el);

      /** Two outfits that the phones will mix up: one line under the top bar, before the match. */
      const finder = new LookAlikeFinder();
      const alikeText = h('span');
      const alikeNote = h('p', { class: 'lob-alike', testid: 'lobby-look-alike', attrs: { role: 'status' } }, icon('shirt'), alikeText);
      alikeNote.hidden = true;

      // --- stage --------------------------------------------------------------------------------------------
      const stage = new StageView({ player: (id) => (id === store.me()?.id && store.me()?.look !== undefined ? openLook() : openPlayer(id)), free: () => openInvite() });
      const qrBtn = h('button', { class: 'lob-qr__card', testid: 'lobby-qr', attrs: { type: 'button', 'aria-label': 'Show the QR code large' } });
      qrBtn.addEventListener('click', () => openInvite());
      const shareBtn = lobButton('lob-qr__btn', 'lobby-share', 'Share the invite link', () => void share(), icon('share'), h('span', { text: 'Share' }));
      const copyBtn = lobButton('lob-qr__btn', 'lobby-copy', 'Copy the invite link', () => void copy(link(), 'Invite link copied'), icon('link'), h('span', { text: 'Copy' }));
      const qrCard = h('div', { class: 'lob-qr' }, qrBtn, h('div', { class: 'lob-qr__actions' }, shareBtn, copyBtn));

      // --- bottom bar ---------------------------------------------------------------------------------------
      const swatch = h('i', { class: 'lob-swatch', attrs: { 'aria-hidden': 'true' } });
      const scanBtn = barButton('lob-scan', 'lobby-scan', [swatch, icon('shirt')], icon('chevron', 'lob-chevron'));
      scanBtn.el.addEventListener('click', () => {
        const old = store.me()?.signature ? null : oldScan();
        if (old) openOldScan(old);
        else ctx.navigate({ name: 'calibrate', returnTo: 'lobby' });
      });
      const motionBtn = barButton('lob-motion', 'lobby-motion', [icon('phone')]);
      motionBtn.el.addEventListener('click', () => openMotion());
      const teamBtns = ([0, 1] as const).map((team: TeamId) => {
        const n = h('em');
        const b = h('button', { class: 'lob-team__btn', attrs: { type: 'button', 'aria-pressed': 'false' } }, `${TEAM_NAMES[team]} `, n);
        b.style.setProperty('--tc', TEAM_COLORS[team]);
        b.addEventListener('click', () => {
          if (store.me()?.team !== team && !conn.send({ t: 'team', team })) ctx.toast(NOT_CONNECTED, 'error');
        });
        return { b, n, team };
      });
      const teamBox = h('div', { class: 'lob-btn lob-team', testid: 'lobby-team', attrs: { role: 'group', 'aria-label': 'Your team' } }, ...teamBtns.map((t) => t.b));
      const startBtn = barButton('lob-main', 'lobby-start', [icon('play')]);
      const readyBtn = barButton('lob-main', 'lobby-ready', [icon('check')]);
      for (const b of [startBtn, readyBtn]) b.el.dataset.lockLandscape = '';
      const dock = h('footer', { class: 'lob-dock' }, scanBtn.el, motionBtn.el, teamBox, h('span', { class: 'lob-dock__space' }), startBtn.el, readyBtn.el);

      // Guests: a polite live region, so a screen reader announces it when the host changes the length.
      const lengthLive = h('p', { class: 'sr-only', testid: 'lobby-length-value', attrs: { 'aria-live': 'polite' } });
      const scene = h('div', { class: 'lob-scene', attrs: { 'aria-hidden': 'true' } });
      scene.style.backgroundImage = `url("${lobbyPicture('lobby-arena')}")`;
      const view = h('main', { class: 'lob', testid: 'screen-lobby' }, scene, h('h1', { class: 'sr-only', text: 'Lobby' }), header, alikeNote, stage.el, qrCard, dock, lengthLive);
      root.append(view);

      // --- settings -----------------------------------------------------------------------------------------
      // Taps show at once (and in the rule note), and an older snapshot cannot flip them back while the newer one is on
      // the way; a tap the server refuses or ignores (no snapshot) falls back to the room's value after a moment.
      const pending: PendingSettings = {};
      const sendSetting = <K extends SettingKey>(key: K, value: GameSettings[K]): void => {
        const patch: Partial<GameSettings> = {};
        patch[key] = value;
        if (!conn.send({ t: 'settings', settings: patch })) {
          ctx.toast(NOT_CONNECTED, 'error');
          render(); // nothing was sent: show the room's value again
          return;
        }
        (pending as Record<SettingKey, { value: GameSettings[K]; until: number }>)[key] = { value, until: Date.now() + PENDING_MS };
        render();
        d.timeout(render, PENDING_MS + 50);
      };
      type Choice = string | number;
      const seg = <K extends SettingKey>(key: K, label: string, fmt: (v: GameSettings[K]) => string, testid = `lobby-setting-${key}`): Segmented<Choice> => {
        const options = SETTINGS_OPTIONS[key] as readonly GameSettings[K][];
        // A boolean setting (bonus targets) is "true" / "false" in the control.
        const wire = (v: GameSettings[K]): Choice => (typeof v === 'boolean' ? String(v) : (v as Choice));
        const s = segmented<Choice>({
          label,
          options: options.map((v) => ({ value: wire(v), label: fmt(v) })),
          value: wire(options[0]),
          testid,
          onChange: (c) => {
            const value = options.find((v) => wire(v) === c);
            if (value !== undefined) sendSetting(key, value);
          },
        });
        s.el.classList.add(`lob-seg--${key}`);
        return s;
      };
      const barLength = seg('durationSec', 'Match length', (v) => durationLabel(v), 'lobby-length-picker');
      lengthBox.append(barLength.el);
      for (const b of barLength.el.querySelectorAll('button')) {
        // "5 min" on the chosen one, bare numbers beside it; a screen reader always hears "min".
        b.setAttribute('aria-label', b.textContent ?? '');
        b.replaceChildren((b.textContent ?? '').replace(' min', ''), h('span', { text: ' min' }));
      }
      const segs: Partial<Record<SettingKey, Segmented<Choice>>> = {
        durationSec: seg('durationSec', 'Match length', durationLabel),
        place: seg('place', 'Place', placeLabel),
        mode: seg('mode', 'Mode', (v) => (v === 'teams' ? 'Teams' : 'Free for all')),
        killLimit: seg('killLimit', 'Kill limit', (v) => (v === 0 ? 'None' : String(v))),
        maxHealth: seg('maxHealth', 'Health', (v) => `${v}`),
        respawnSec: seg('respawnSec', 'Respawn', (v) => `${v} s`),
        bonuses: seg('bonuses', 'Bonus targets', (v) => (v ? 'On' : 'Off')),
      };
      const hostControls = h('div', { class: 'lob-segs', testid: 'lobby-settings-controls' }, ...Object.values(segs).map((s) => s.el));
      const facts = h('dl', { class: 'lob-facts' });
      const ruleNote = h('p', { class: 'ui-note', testid: 'lobby-rule-note' });
      const placeNote = h('p', { class: 'ui-note', testid: 'lobby-place-note' });
      const notes = h('div', { class: 'lob-rules' }, ruleNote, placeNote);
      const settingsHint = h('span', { class: 'lob-sheet__sub' });

      function openSettings(): void {
        const host = store.isHost();
        show(
          'settings',
          (onClose) => openSheet({ title: host ? 'Match settings' : 'Match rules', sub: settingsHint, cls: 'lob-sheet lob-sheet--settings', testid: 'lobby-settings', done: 'Done', body: [host ? hostControls : facts, notes], onClose }),
          // The host left and I am the new one (or the other way round): the other view.
          () => {
            if (store.isHost() !== host) openSettings();
          },
        );
        if (host) hostControls.append(notes);
      }

      // --- invite -------------------------------------------------------------------------------------------
      function openInvite(): void {
        const code = store.room?.code;
        if (!code) return;
        const here = h('span', { class: 'lob-sheet__sub' });
        const local = /^(localhost|127\.|\[?::1\]?)/.test(location.hostname);
        const big = lobButton('lob-invite__code', 'lobby-invite-code', `Room code ${spell(code)}. Tap to copy.`, () => void copy(code, 'Room code copied'), h('b', { text: code }), h('span', null, icon('copy'), 'Copy'));
        const shareLink = button('Share link', { variant: 'accent', icon: 'share', testid: 'lobby-invite-share', onClick: () => void share() });
        const copyLink = button('Copy link', { icon: 'link', testid: 'lobby-invite-copy', onClick: () => void copy(link(), 'Invite link copied') });
        const tip = local
          ? h('p', { class: 'ui-note is-warn', testid: 'lobby-localhost-hint', text: 'This page is open on localhost: other phones need the Network URL printed by the server (same Wi-Fi).' })
          : h('p', { class: 'ui-note', text: 'Wear different coloured tops so the game can tell you apart. Play in an open, well-lit space.' });
        const update = (): void => setText(here, `${store.room?.players.length ?? 0} of ${MAX_PLAYERS} here`);
        update();
        show(
          'invite',
          (onClose) =>
            openSheet({
              title: 'Invite players',
              sub: here,
              cls: 'lob-sheet lob-sheet--invite',
              testid: 'lobby-invite-sheet',
              body: [qrSvg(link(), `QR code to join room ${code}`), h('div', { class: 'lob-invite' }, big, h('div', { class: 'lob-actions' }, shareLink, copyLink), tip)],
              onClose,
            }),
          update,
        );
      }

      // --- one player ---------------------------------------------------------------------------------------
      function openPlayer(id: string): void {
        const find = (): StagePlayer | undefined => current().find((p) => p.id === id);
        const first = find();
        if (!first) return;
        const picture = figureView();
        const state = h('span', { class: 'lob-sheet__sub' });
        const list = h('div', { class: 'lob-person__facts' });
        const colours = h('i', { class: 'lob-swatch lob-person__colours', attrs: { 'aria-hidden': 'true' } });
        const kick = button('Remove from room', {
          variant: 'danger',
          icon: 'kick',
          testid: 'lobby-kick',
          onClick: () => {
            // Who was removed cannot come back into the room: it takes a second tap.
            if (!kick.classList.contains('is-sure')) {
              askKick(true);
              window.setTimeout(() => askKick(false), KICK_SURE_MS);
              return;
            }
            if (!conn.send({ t: 'kick', playerId: id })) ctx.toast(NOT_CONNECTED, 'error');
            sheet?.handle.close();
          },
        });
        const askKick = (sure: boolean): void => {
          setClass(kick, 'is-sure', sure);
          setButtonLabel(kick, sure ? 'Tap again to remove' : 'Remove from room');
          kick.setAttribute('aria-label', sure ? `Tap again to remove ${first.name} from the room` : `Remove ${first.name} from the room`);
        };
        askKick(false);
        let factsKey = '';
        const update = (): void => {
          const p = find();
          if (!p) {
            if (sheet?.kind === 'player') sheet.handle.close();
            return;
          }
          const pose = p.ready && !p.host && !p.offline ? 'ready' : 'idle';
          picture.set(figureFor(p.look, p.scanned, pose, p.swatch));
          setClass(picture.el, 'is-offline', p.offline);
          setText(state, [p.team === null ? '' : TEAM_NAMES[p.team], p.host ? 'Host' : p.offline ? 'Offline' : p.ready ? 'Ready' : 'Not ready'].filter(Boolean).join(' · '));
          const wire = store.player(id);
          colours.hidden = !p.scanned;
          colours.style.background = swatchBackground(wire?.swatch, wire?.outfit);
          const all = store.room?.players ?? [];
          const lines = playerFacts(p, alikeNames(finder.find(all), all, id));
          const key = JSON.stringify(lines);
          if (key !== factsKey) {
            factsKey = key;
            list.replaceChildren(...lines.map((f) => h('p', null, h('b', { text: f.title }), ` ${f.text}`)));
          }
          kick.hidden = p.me || !store.isHost();
          kick.disabled = conn.status !== 'open';
        };
        update();
        show('player', (onClose) => openSheet({ title: first.name, sub: state, cls: 'lob-sheet lob-sheet--person', testid: 'lobby-player-sheet', body: [h('div', { class: 'lob-person__stage' }, picture.el, colours), list, h('div', { class: 'lob-actions' }, kick)], onClose }), update);
      }

      // --- own character ------------------------------------------------------------------------------------
      let lookTap: { look: number; until: number } | null = null;
      function pickLook(look: number): void {
        const me = store.me();
        if (!me) return;
        if (!conn.send({ t: 'name', name: me.name, look })) {
          ctx.toast(NOT_CONNECTED, 'error');
          return;
        }
        ctx.saveSettings({ look });
        lookTap = { look, until: Date.now() + PENDING_MS };
        render();
        d.timeout(render, PENDING_MS + 50);
      }

      function openLook(): void {
        const mine = (): StagePlayer | undefined => current().find((p) => p.me);
        if (!mine()) return;
        const big = figureView();
        const note = h('p', { class: 'lob-look__note' });
        const heads = LOOKS.slice(0, LOOK_COUNT).map((l, i) => {
          const face = figureView('lob-fig--head');
          const b = h('button', { attrs: { type: 'button', role: 'radio', 'aria-label': l.name, 'data-look': String(i) } }, face.el, h('span', { class: 'lob-heads__check', attrs: { 'aria-hidden': 'true' } }, icon('check')));
          b.addEventListener('click', () => pickLook(i));
          return { b, face };
        });
        const group = h('div', { class: 'lob-heads', testid: 'lobby-looks', attrs: { role: 'radiogroup', 'aria-label': 'Character' } }, ...heads.map((x) => x.b));
        group.addEventListener('keydown', (ev) => {
          const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 5, ArrowUp: -5 }[ev.key];
          const me = mine();
          if (!step || !me) return;
          ev.preventDefault();
          const next = (me.look + step + LOOK_COUNT) % LOOK_COUNT;
          pickLook(next);
          heads[next].b.focus();
        });
        const update = (): void => {
          const me = mine();
          if (!me) return;
          big.set(figureFor(me.look, true, 'idle', me.swatch));
          setText(note, me.scanned ? 'Your top has the colour of your scan.' : 'Scan your outfit and the others see your character, with a top in your colour.');
          heads.forEach(({ b, face }, i) => {
            const on = i === me.look;
            face.set(figureFor(i, true, 'idle', me.swatch));
            b.setAttribute('aria-checked', on ? 'true' : 'false');
            b.tabIndex = on ? 0 : -1;
            setClass(b, 'is-on', on);
          });
        };
        update();
        show('look', (onClose) => openSheet({ title: 'Your character', cls: 'lob-sheet lob-sheet--look', testid: 'lobby-look-sheet', done: 'Done', body: [h('div', { class: 'lob-look__stage' }, big.el), h('div', { class: 'lob-look__pick' }, note, group)], onClose }), update);
      }

      // --- old outfit scan ----------------------------------------------------------------------------------
      let saved = loadSavedSignature();

      /** A saved scan from so long ago that the clothes are probably others: not used before the player says so. */
      function oldScan(): SavedSignature | null {
        return saved && isOldScan(saved) ? saved : null;
      }

      function openOldScan(scan: SavedSignature): void {
        askedAboutScan = scan.savedAt;
        const q = oldScanQuestion(scan.savedAt, Date.now());
        const yes = button(q.yes, {
          variant: 'accent',
          testid: 'lobby-old-scan-yes',
          onClick: () => {
            // Without storage the answer holds for this lobby. Without a connection main.ts sends the scan after the reconnect.
            saveSignature(scan);
            saved = { ...scan, savedAt: Date.now() };
            const send = scanToSend(saved, store.me());
            if (send) conn.send(signatureMessage(send));
            sheet?.handle.close();
            render();
          },
        });
        const no = button(q.no, {
          testid: 'lobby-old-scan-no',
          onClick: () => {
            clearSavedSignature();
            ctx.navigate({ name: 'calibrate', returnTo: 'lobby' });
          },
        });
        const colour = h('i', { class: 'lob-swatch lob-oldscan__colour', attrs: { 'aria-hidden': 'true' } });
        colour.style.background = swatchBackground(scan.swatch, scan.outfit);
        show('scan', (onClose) =>
          openSheet({ title: q.title, cls: 'lob-sheet lob-sheet--ask', testid: 'lobby-old-scan', body: [h('div', { class: 'lob-oldscan' }, colour, h('p', { class: 'ui-note', text: q.text })), h('div', { class: 'lob-actions' }, no, yes)], onClose }),
        );
      }

      // --- movement of this phone ---------------------------------------------------------------------------
      /** Whether the sensors deliver and may be used; null = not known yet. */
      let motionWorks: boolean | null = null;
      let probing = false;
      let reportedAt = -Infinity;
      /** A Ready tap whose snapshot may still be on the way: a report must not undo it. */
      let readyTap: { ready: boolean; until: number } | null = null;
      let startLockedUntil = 0;

      /**
       * Starts the sensors where no tap is needed and keeps looking whether they deliver: a phone that lies on a table may send
       * nothing until somebody picks it up. Once seen, they count as working.
       */
      function probeMotion(): void {
        if (gone || probing || store.room?.settings.place !== 'public' || (ctx.motion.needsGesture && !motionRefused(ctx))) return;
        probing = true;
        const refused = motionRefused(ctx);
        if (!refused) ctx.motion.start();
        const { state } = ctx.motion;
        const works = refused ? false : state === 'active' || (state === 'pending' ? motionWorks : motionWorks === true);
        if (works !== true || refused) {
          d.timeout(() => {
            probing = false;
            probeMotion();
          }, works === null ? MOTION_PROBE_MS : MOTION_WATCH_MS);
        } else probing = false;
        if (works === motionWorks) return;
        motionWorks = works;
        render();
      }

      /** Tells the room when it has the wrong idea about this phone. */
      function reportMotion(me: PlayerState): void {
        // Behind a Start the match has begun: there the data itself tells.
        if (store.room?.phase !== 'lobby' || Date.now() < startLockedUntil) return;
        if (motionWorks === null || (me.motion === 'ok') === motionWorks || Date.now() - reportedAt < MOTION_REPORT_MS) return;
        const ready = readyTap && Date.now() < readyTap.until ? readyTap.ready : me.ready;
        if (!conn.send({ t: 'ready', ready, motion: motionWorks })) return;
        reportedAt = Date.now();
        d.timeout(render, MOTION_REPORT_MS + 50);
      }

      function motionStatus(): MotionStatus {
        if (motionRefused(ctx)) return 'refused';
        if (ctx.motion.needsGesture) return 'ask';
        return motionWorks === false ? 'silent' : 'allowed';
      }

      function openMotion(): void {
        const text = h('p', { class: 'ui-note', testid: 'lobby-motion-text' });
        const allow = button('Allow', { variant: 'accent', testid: 'lobby-motion-allow' });
        allow.addEventListener('click', () => {
          // FIRST statement: iOS asks only inside a tap.
          void askMotion(ctx, true).then(() => {
            motionAnswered = true;
            if (gone) return;
            if (ctx.motion.permission === 'denied') ctx.toast('Motion access stays off. To be asked again, close the game and open it once more.');
            else if (sheet?.kind === 'motion') sheet.handle.close();
            probeMotion();
            render();
          });
        });
        const update = (): void => {
          const status = motionStatus();
          setText(
            text,
            status === 'refused'
              ? `This phone shares no movement: the others confirm you with a tap. You can play as usual. ${MOTION_WHY}`
              : status === 'silent'
                ? `No movement seen from this phone yet. Without it the others confirm you with a tap. ${MOTION_WHY}`
                : MOTION_WHY,
          );
          allow.hidden = status === 'allowed' || status === 'silent';
        };
        update();
        show('motion', (onClose) => openSheet({ title: 'Movement of this phone', cls: 'lob-sheet lob-sheet--ask', testid: 'lobby-motion-sheet', body: [text, h('div', { class: 'lob-actions' }, allow)], onClose }), update);
      }

      /**
       * Before the first Ready or Start: why the phone will ask for motion access. In a public place the others recognise this player by it
       * (ADR-0044), with bonus targets it holds them in the room (ADR-0034, A8). iOS asks only inside a tap, so "Allow" asks first thing.
       * Not allowed: the others confirm by tap and the targets float on the screen.
       */
      function withMotion(action: 'start' | 'ready', go: () => void): void {
        const s = store.room?.settings;
        if (!s || !(s.place === 'public' || s.bonuses) || motionAnswered || !willAskMotion(ctx)) {
          go();
          return;
        }
        const q = motionQuestion(action);
        const yes = button(q.yes, { variant: 'accent', testid: 'lobby-motion-yes', lockLandscape: true });
        const no = button(q.no, { testid: 'lobby-motion-no', lockLandscape: true });
        yes.addEventListener('click', () => {
          // FIRST statement: iOS asks only inside a tap.
          void askMotion(ctx, true).then(() => {
            if (gone) return;
            sheet?.handle.close();
            probeMotion();
            go();
          });
        });
        no.addEventListener('click', () => {
          // Remembered like a no to the phone's own question: only a tap on "Motion" asks again.
          ctx.saveSettings({ motionRefused: true });
          sheet?.handle.close();
          probeMotion();
          go();
        });
        show('question', (onClose) =>
          openSheet({ title: q.title, cls: 'lob-sheet lob-sheet--ask', testid: 'lobby-motion-question', body: [h('p', { class: 'ui-note', text: s.place === 'public' ? `${MOTION_WHY} Without it, the others confirm you with a tap.` : MOTION_WHY_TARGETS }), h('div', { class: 'lob-actions' }, no, yes)], onClose }),
        );
      }

      readyBtn.el.addEventListener('click', () => {
        const me = store.me();
        if (!me) return;
        const ready = !me.ready;
        const send = (): void => {
          if (conn.send({ t: 'ready', ready })) readyTap = { ready, until: Date.now() + MOTION_REPORT_MS };
          else ctx.toast(NOT_CONNECTED, 'error');
        };
        if (ready) withMotion('ready', send);
        else send();
      });
      startBtn.el.addEventListener('click', () =>
        withMotion('start', () => {
          if (Date.now() < startLockedUntil) return;
          if (!conn.send({ t: 'start' })) {
            ctx.toast(NOT_CONNECTED, 'error');
            return;
          }
          startLockedUntil = Date.now() + START_LOCK_MS;
          render();
          d.timeout(render, START_LOCK_MS + 50);
        }),
      );

      // --- helpers ------------------------------------------------------------------------------------------
      function link(): string {
        return inviteUrl(location.origin, store.room?.code ?? '');
      }

      async function copy(text: string, ok: string): Promise<void> {
        if (!text) return;
        if (await copyText(text)) ctx.toast(ok, 'success');
        else ctx.toast(`Could not copy — the code is ${store.room?.code ?? ''}`, 'error');
      }

      async function share(): Promise<void> {
        const code = store.room?.code;
        if (!code) return;
        const url = link();
        const data: ShareData = { title: 'Light Ops', text: `Join my Light Ops laser-tag room ${code}`, url };
        if (typeof navigator.share === 'function' && (typeof navigator.canShare !== 'function' || navigator.canShare(data))) {
          try {
            await navigator.share(data);
            return;
          } catch (err) {
            // The user closed the share sheet: nothing to do. Other failures fall back to copying.
            if (err instanceof DOMException && err.name === 'AbortError') return;
          }
        }
        await copy(url, 'Invite link copied');
      }

      const spell = (code: string): string => code.split('').join(' ');

      /** The players as the stage shows them, with a character tap that is on its way. */
      function current(): StagePlayer[] {
        const room = store.room;
        if (!room) return [];
        const players = stagePlayers(room, store.me()?.id ?? null, Date.now() - openedAt >= HOST_SETTLED_MS);
        const me = players.find((p) => p.me);
        if (lookTap && (Date.now() >= lookTap.until || me?.look === lookTap.look)) lookTap = null;
        if (lookTap && me) me.look = lookTap.look;
        return players;
      }

      /** Free places of the bars, read from the page: works with any notch, font and window. */
      function placeStage(players: readonly StagePlayer[]): void {
        const box = view.getBoundingClientRect();
        if (box.width === 0) return;
        const style = getComputedStyle(view);
        const left = parseFloat(style.paddingLeft);
        const right = box.width - parseFloat(style.paddingRight);
        const teams = players.some((p) => p.team !== null);
        const layout = stage.update(players, {
          width: box.width,
          height: box.height,
          left,
          right,
          top: (alikeNote.hidden ? header : alikeNote).getBoundingClientRect().bottom - box.top + 2,
          bottom: dock.getBoundingClientRect().top - box.top,
          gap: teams ? null : { left: motionBtn.el.hidden ? scanBtn.el.getBoundingClientRect().right - box.left : motionBtn.el.getBoundingClientRect().right - box.left, right: (startBtn.el.hidden ? readyBtn.el : startBtn.el).getBoundingClientRect().left - box.left },
        });
        qrCard.hidden = !layout.qr;
        if (layout.qr) qrCard.style.cssText = `left:${layout.qr.x}px;top:${layout.qr.y}px;width:${layout.qr.width}px;--h:${layout.qr.height}px`;
      }

      /** The compact form depends on the width between the notches. */
      function chooseSize(): void {
        const style = getComputedStyle(view);
        const width = view.getBoundingClientRect().width;
        small = isSmallStage(parseFloat(style.getPropertyValue('padding-left')), width - parseFloat(style.getPropertyValue('padding-right')));
        setClass(view, 'is-small', small);
      }

      let qrFor = '';
      function render(): void {
        const room = store.room;
        if (!room || gone) return; // left: main.ts navigates home
        const me = store.me() ?? null;
        const host = store.isHost();
        const online = conn.status === 'open';
        const players = current();
        const n = room.players.length;
        const teams = room.settings.mode === 'teams';
        // The host's unconfirmed taps overlay the room's settings (guests have none).
        const settings = withPendingSettings(room.settings, pending, Date.now());

        // Top bar
        setText(codeText, room.code);
        codeBtn.setAttribute('aria-label', `Room code ${spell(room.code)}. Tap to copy.`);
        setText(count, playerCount(n));
        inviteWord.hidden = n >= MAX_PLAYERS;
        inviteBtn.setAttribute('aria-label', `Invite players, ${n} of ${MAX_PLAYERS} here`);
        const withPicker = host && !small;
        lengthBox.hidden = !withPicker;
        const title = !host ? 'Rules' : small ? 'Settings' : 'All settings';
        setText(settingsTitle, title);
        settingsIcon.replaceChildren(icon(host ? 'settings' : 'info'));
        const line = settingsLine(settings, !withPicker);
        // What does not fit is left out as a whole (CSS): the button's name and the sheet have all of it.
        if (settingsSub.textContent !== line.join(' · ')) settingsSub.replaceChildren(...line.map((part, i) => h('span', { text: i ? ` · ${part}` : part })));
        settingsBtn.setAttribute('aria-label', `${host ? 'Match settings' : 'Match rules'}: ${line.join(', ')}`);
        resultsBtn.hidden = !room.results;
        chip.update(conn.status);

        // Settings sheet
        for (const key of Object.keys(segs) as SettingKey[]) {
          const s = segs[key];
          const v = settings[key];
          s?.set(typeof v === 'boolean' ? String(v) : v);
          s?.setDisabled(!host || !online);
        }
        barLength.set(settings.durationSec);
        barLength.setDisabled(!host || !online);
        const factRows = settingsFacts(settings);
        const factKey = JSON.stringify(factRows);
        if (facts.dataset.value !== factKey) {
          facts.dataset.value = factKey;
          facts.replaceChildren(...factRows.map((f) => h('div', null, h('dt', { text: f.label }), h('dd', { text: f.value }))));
        }
        setText(ruleNote, matchRule(settings, teams));
        setText(placeNote, placeRule(settings.place));
        setText(settingsHint, host ? 'Changes apply at once for everyone' : `Only ${store.player(room.hostId)?.name ?? 'the host'}, the host, can change them`);
        lengthLive.hidden = host;
        setText(lengthLive, `Match length: ${durationLabel(settings.durationSec)}`);

        // Bottom bar
        const scanned = !!me?.signature;
        const old = !scanned && oldScan() !== null;
        const better = wantsBetterScan(me);
        const age = saved && saved.swatch === me?.swatch ? scanAge(saved.savedAt, Date.now()) : null;
        const scan = scanButton(scanned, small, old, { better, age });
        scanBtn.set(scan.label, scan.sub);
        scanBtn.el.setAttribute('aria-label', old ? 'Outfit scan: still wearing this?' : better ? 'Scan my outfit again for better recognition' : scanned ? `Rescan my outfit${age ? `, scanned ${age}` : ''}` : 'Scan my outfit');
        setClass(scanBtn.el, 'is-next', !scanned);
        setClass(scanBtn.el, 'is-better', better);
        swatch.style.background = swatchBackground(me?.swatch, me?.outfit);
        motionBtn.el.hidden = room.settings.place !== 'public';
        const status = motionStatus();
        const motion = motionButton(status, small);
        motionBtn.set(motion.label, motion.sub);
        motionBtn.el.setAttribute('aria-label', `Movement of this phone: ${motion.sub}`);
        setClass(motionBtn.el, 'is-open', status !== 'allowed');
        teamBox.hidden = !teams;
        for (const t of teamBtns) {
          setText(t.n, String(room.players.filter((p) => p.team === t.team).length));
          setClass(t.b, 'is-on', me?.team === t.team);
          t.b.setAttribute('aria-pressed', me?.team === t.team ? 'true' : 'false');
          t.b.disabled = !online;
        }
        renderMain(room, me, host, online);
        setClass(view, 'is-teams', teams);

        // Stage
        if (qrFor !== room.code) {
          qrFor = room.code;
          qrBtn.replaceChildren(qrSvg(link(), `QR code to join room ${room.code}`), h('b', { text: 'Scan to join' }));
        }
        setClass(shareBtn, 'is-next', n < 2 && scanned);
        const note = lookAlikeNote(finder.find(room.players), room.players, me?.id ?? null);
        alikeNote.hidden = note === null;
        setText(alikeText, note ?? '');
        placeStage(players);
        sheet?.update?.();
        if (me) {
          probeMotion();
          if (room.settings.place === 'public') reportMotion(me);
        }
      }

      function renderMain(room: RoomSnapshot, me: PlayerState | null, host: boolean, online: boolean): void {
        startBtn.el.hidden = !host;
        readyBtn.el.hidden = host;
        const main = mainButton(room, me, { online, locked: Date.now() < startLockedUntil, small });
        const b = host ? startBtn : readyBtn;
        b.set(main.label, main.sub);
        b.el.disabled = main.disabled;
        setClass(b.el, 'is-next', main.filled && !main.disabled);
        setClass(b.el, 'is-on', main.action === 'cancel');
        if (!host) b.el.setAttribute('aria-pressed', main.action === 'cancel' ? 'true' : 'false');
      }

      const resized = (): void => {
        chooseSize();
        render();
      };
      resized();
      const observer = new ResizeObserver(resized);
      observer.observe(view);
      d.add(() => observer.disconnect());
      void fontsReady().then(() => {
        forgetTextWidths();
        render();
      });
      d.timeout(render, HOST_SETTLED_MS + 50);
      const ageTimer = window.setInterval(render, AGE_TICK_MS);
      d.add(() => window.clearInterval(ageTimer));
      d.add(store.subscribe(render));
      d.add(conn.onStatus(render));
      // The game screen starts them again.
      d.add(() => {
        if (motionWorks !== null || probing) ctx.motion.stop();
      });
      const old = oldScan();
      if (old && askedAboutScan !== old.savedAt) openOldScan(old);
    },

    unmount() {
      const open = sheet;
      sheet = null;
      open?.handle.close();
      d.dispose();
    },

    /** System back (ADR-0021): ask before leaving the room instead of closing the app. */
    onBack() {
      if (sheet) return;
      const ask = confirmSheet({ title: 'Leave the room?', text: 'You can join again with the room code.', okLabel: 'Leave', cancelLabel: 'Stay', testid: 'leave-sheet' });
      sheet = { kind: 'leave', handle: ask };
      void ask.result.then((ok) => {
        if (sheet?.handle === ask) sheet = null;
        if (ok) ctx.store.leave();
      });
    },
  };
}
