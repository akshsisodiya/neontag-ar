// Lobby: room code (copy / share / QR), match length (host picks up front, guests see it), player list, outfit scan,
// ready, team switch, the other host settings and start.

import { KILL_POINTS, BONUS_POINTS, MAX_PLAYERS, SETTINGS_OPTIONS, TEAM_COLORS, TEAM_NAMES, type GameSettings, type TeamId } from '../../../../shared/constants';
import { isLegacyClient } from '../../game/targeting';
import type { PlayerState, RoomSnapshot } from '../../../../shared/protocol';
import type { Screen } from '../../types';
import { Disposer, copyText, h, icon, setClass, setText } from '../dom';
import { confirmedByTapOnly, durationLabel, inviteUrl, killLimitLabel, outfitScanMatters, placeLabel, placeRule, settingsSummary, startBlockReason, unscannedWarning, withPendingSettings, type PendingSettings } from '../format';
import { MOTION_WHY, askMotion, motionRefused } from '../motionConsent';
import { qrSvg } from '../qr';
import { connectionChip, type ShellContext } from '../shell';
import { button, confirmSheet, iconButton, segmented, setButtonLabel, type Segmented, type SheetHandle } from '../widgets';

/** How long the kick button stays armed after the first tap. */
const KICK_ARM_MS = 3000;
/** Start stays disabled this long after a tap (a double tap would otherwise earn an INVALID_STATE error). */
const START_LOCK_MS = 2000;
/** A host's settings tap is shown this long while its snapshot is on the way (then the room's value wins again). */
const SETTING_PENDING_MS = 2500;
/** How often the lobby looks whether the motion sensors deliver: until the first answer, and afterwards (a phone at rest sends nothing). */
const MOTION_PROBE_MS = 200;
const MOTION_WATCH_MS = 1000;
/** After this long the host's phone has reported its sensors, if it has any. */
const HOST_SETTLED_MS = 4000;
/** The room's word on this phone's movement is corrected at most this often; own Ready taps count as true for as long. */
const MOTION_REPORT_MS = 2500;

interface Row {
  el: HTMLLIElement;
  avatar: HTMLElement;
  name: HTMLElement;
  crown: HTMLElement;
  you: HTMLElement;
  team: HTMLElement;
  outfit: HTMLElement;
  swatch: HTMLElement;
  outfitText: HTMLElement;
  offline: HTMLElement;
  /** An old app version in a room with bonus targets (ADR-0034). */
  legacy: HTMLElement;
  /** Public place: no movement from this phone, the others confirm the player by tap (ADR-0044). */
  tap: HTMLElement;
  ready: HTMLElement;
  kick: HTMLButtonElement;
  kickArmed: ReturnType<typeof setTimeout> | null;
}

type SettingKey = keyof GameSettings;

/**
 * The lobby's rule note. With bonus targets (ADR-0034) the kill limit is a score limit (KILL_POINTS per kill), and the
 * mild catch-up is disclosed.
 */
export function matchRule(settings: GameSettings, teams: boolean): string {
  const length = durationLabel(settings.durationSec);
  let rule: string;
  if (settings.killLimit === 0) rule = `Time limit only: ${length}.`;
  else if (settings.bonuses) rule = `First to ${settings.killLimit * KILL_POINTS} points${teams ? ' (team total)' : ''} (${KILL_POINTS} per kill, ${BONUS_POINTS} per bonus) or best after ${length}.`;
  else rule = `First to ${killLimitLabel(settings.killLimit)}${teams ? ' (team total)' : ''} or best after ${length}.`;
  if (settings.bonuses) rule += ' Shoot your gold ◆ bonus targets for a weapon, shield or heal; trailing players find them slightly more often.';
  return rule;
}

export function createLobbyScreen(ctx: ShellContext): Screen {
  const d = new Disposer();
  const rows = new Map<string, Row>();
  let leaveAsk: SheetHandle | null = null;

  return {
    mount(root: HTMLElement) {
      const { store, conn } = ctx;

      // --- header -------------------------------------------------------------------------------------------
      const chip = connectionChip();
      const leaveBtn = iconButton('exit', 'Leave the room', { testid: 'lobby-leave', onClick: () => store.leave() });
      const hostTag = h('span', { class: 'ui-tag scr-top__tag', text: 'You host', hidden: true });
      const header = h('header', { class: 'scr-top' }, leaveBtn, h('div', { class: 'scr-top__title', text: 'Lobby' }), hostTag, chip.el);
      const offlineBanner = h('div', { class: 'app-banner', hidden: true, attrs: { role: 'status' } }, h('span', { class: 'ui-spinner', attrs: { 'aria-hidden': 'true' } }), h('span', { text: 'Connection lost — reconnecting…' }));

      // --- invite card --------------------------------------------------------------------------------------
      const codeBtn = h('button', { class: 'lobby-code', testid: 'lobby-code', attrs: { type: 'button' } });
      codeBtn.addEventListener('click', () => void copy(store.room?.code ?? '', 'Room code copied'));
      const copyBtn = button('Copy link', { variant: 'ghost', small: true, icon: 'link', testid: 'lobby-copy', onClick: () => void copy(link(), 'Invite link copied') });
      const shareBtn = button('Share', { variant: 'accent', small: true, icon: 'share', testid: 'lobby-share', onClick: () => void share() });
      const qrHost = h('div', { class: 'lobby-qr__code' });
      const localHint = h('p', { class: 'lobby-invite__hint', hidden: true, testid: 'lobby-localhost-hint' });
      const invite = h(
        'section',
        { class: 'ui-card lobby-invite' },
        h(
          'div',
          { class: 'lobby-invite__main' },
          h('div', { class: 'ui-kicker', text: 'Room code' }),
          codeBtn,
          h('div', { class: 'lobby-invite__tap', text: 'Tap the code to copy it' }),
          h('div', { class: 'lobby-invite__actions' }, copyBtn, shareBtn),
        ),
        h('figure', { class: 'lobby-qr' }, qrHost, h('figcaption', { text: 'Scan to join' })),
        localHint,
      );

      // --- players ------------------------------------------------------------------------------------------
      const count = h('span', { class: 'ui-count', testid: 'lobby-count' });
      const readyCount = h('span', { class: 'lobby-section__meta' });
      const list = h('ul', { class: 'lobby-list', testid: 'lobby-players' });
      const warn = h('p', { class: 'lobby-warn', hidden: true, testid: 'lobby-scan-warning', attrs: { role: 'note' } });
      const players = h('section', { class: 'lobby-players' }, h('div', { class: 'lobby-section' }, h('h2', { class: 'lobby-section__title', text: 'Players' }), count, readyCount), list, warn);

      // --- me: outfit + team --------------------------------------------------------------------------------
      const mySwatch = h('span', { class: 'ui-swatch ui-swatch--lg', attrs: { 'aria-hidden': 'true' } });
      const myOutfitText = h('span', { class: 'lobby-me__status' });
      const scanBtn = button('Scan', { variant: 'accent', small: true, icon: 'shirt', testid: 'lobby-scan', onClick: () => ctx.navigate({ name: 'calibrate', returnTo: 'lobby' }) });
      const teamSeg = segmented<TeamId>({
        label: 'Your team',
        options: [
          { value: 0, label: TEAM_NAMES[0] },
          { value: 1, label: TEAM_NAMES[1] },
        ],
        value: 0,
        testid: 'lobby-team',
        onChange: (team) => {
          if (conn.send({ t: 'team', team })) teamSeg.set(team);
        },
      });
      teamSeg.el.classList.add('lobby-teamseg');
      // Public place (ADR-0044): what this phone sends and why, before it asks. "Allow" also helps the host, who has no Ready.
      const motionText = h('p', { class: 'ui-note', testid: 'lobby-motion-text' });
      const motionBtn = button('Allow', { variant: 'ghost', small: true, testid: 'lobby-motion-allow' });
      motionBtn.addEventListener('click', () => {
        // FIRST statement: iOS asks only inside a tap.
        void askMotion(ctx, true).then(() => {
          if (gone) return;
          if (ctx.motion.permission === 'denied') ctx.toast('Motion access stays off. To be asked again, close the game and open it once more.');
          probeMotion();
        });
      });
      const motionBox = h('div', { class: 'lobby-me__motion', hidden: true, testid: 'lobby-motion' }, motionText, motionBtn);
      const meCard = h(
        'section',
        { class: 'ui-card lobby-me' },
        h('div', { class: 'lobby-me__outfit' }, mySwatch, h('div', { class: 'lobby-me__text' }, h('div', { class: 'ui-kicker', text: 'Your outfit' }), myOutfitText), scanBtn),
        teamSeg.el,
        motionBox,
      );

      // --- settings -----------------------------------------------------------------------------------------
      // Taps show at once (and in the rule note), and an older snapshot cannot flip them back while the newer one is on
      // the way; a tap the server refuses or ignores (no snapshot) falls back to the room's value after a moment.
      const pending: PendingSettings = {};
      const sendSetting = <K extends SettingKey>(key: K, value: GameSettings[K]): void => {
        const patch: Partial<GameSettings> = {};
        patch[key] = value;
        if (!conn.send({ t: 'settings', settings: patch })) {
          ctx.toast('Not connected — try again in a moment', 'error');
          render(); // nothing was sent: show the room's value again
          return;
        }
        (pending as Record<SettingKey, { value: GameSettings[K]; until: number }>)[key] = { value, until: Date.now() + SETTING_PENDING_MS };
        render();
        d.timeout(render, SETTING_PENDING_MS + 50);
      };
      const seg = <K extends SettingKey>(key: K, label: string, options: readonly GameSettings[K][], fmt: (v: GameSettings[K]) => string): Segmented<GameSettings[K] & (string | number)> => {
        const s = segmented<GameSettings[K] & (string | number)>({
          label,
          options: options.map((v) => ({ value: v as GameSettings[K] & (string | number), label: fmt(v) })),
          value: options[0] as GameSettings[K] & (string | number),
          testid: `lobby-setting-${key}`,
          onChange: (v) => sendSetting(key, v),
        });
        return s;
      };
      // The match length is not in the Edit panel: it has its own card up front (issue #53).
      const segs = {
        place: seg('place', 'Place', SETTINGS_OPTIONS.place, placeLabel),
        mode: seg('mode', 'Mode', SETTINGS_OPTIONS.mode, (v) => (v === 'teams' ? 'Teams' : 'Free for all')),
        killLimit: seg('killLimit', 'Kill limit', SETTINGS_OPTIONS.killLimit, (v) => (v === 0 ? 'None' : String(v))),
        maxHealth: seg('maxHealth', 'Health', SETTINGS_OPTIONS.maxHealth, (v) => `${v}`),
        respawnSec: seg('respawnSec', 'Respawn', SETTINGS_OPTIONS.respawnSec, (v) => `${v}s`),
      };
      // Bonus targets (ADR-0034): a boolean setting, so its own two-way picker.
      const bonusSeg = segmented<'on' | 'off'>({
        label: 'Bonus targets',
        options: [
          { value: 'on', label: 'On' },
          { value: 'off', label: 'Off' },
        ],
        value: 'on',
        testid: 'lobby-setting-bonuses',
        onChange: (v) => sendSetting('bonuses', v === 'on'),
      });
      const hostControls = h('div', { class: 'lobby-settings__grid', attrs: { id: 'lobby-settings-controls' } }, ...Object.values(segs).map((s) => s.el), bonusSeg.el);
      const summary = h('ul', { class: 'lobby-settings__chips', testid: 'lobby-settings-summary' });
      const settingsNote = h('p', { class: 'ui-note' });
      const placeNote = h('p', { class: 'ui-note', testid: 'lobby-place-note' });
      // The host edits in a collapsible panel so the lobby stays short on phones.
      let editing = false;
      const editBtn = button('Edit', { variant: 'ghost', small: true, icon: 'settings', testid: 'lobby-settings-edit' });
      editBtn.setAttribute('aria-controls', 'lobby-settings-controls');
      editBtn.addEventListener('click', () => {
        editing = !editing;
        render();
      });
      const settingsCard = h(
        'section',
        { class: 'ui-card lobby-settings', testid: 'lobby-settings' },
        h('div', { class: 'lobby-section' }, h('h2', { class: 'lobby-section__title', text: 'Match settings' }), editBtn),
        summary,
        hostControls,
        placeNote,
        settingsNote,
      );

      // --- match length (issue #53): one tap for the host, read-only for guests ----------------------------------
      const lengthSeg = seg('durationSec', 'Match length', SETTINGS_OPTIONS.durationSec, durationLabel);
      lengthSeg.el.classList.add('lobby-length__picker');
      lengthSeg.el.dataset.testid = 'lobby-length-picker';
      const lengthValue = h('span', { class: 'lobby-length__value', testid: 'lobby-length-value' });
      // Guests: a polite live region, so a screen reader announces it when the host changes the length.
      const lengthFixed = h('div', { class: 'lobby-length__fixed', attrs: { 'aria-live': 'polite' } }, lengthValue, h('span', { class: 'lobby-length__note', text: 'Set by the host' }));
      const lengthCard = h(
        'section',
        { class: 'ui-card lobby-length', testid: 'lobby-length', attrs: { 'aria-labelledby': 'lobby-length-title' } },
        h('div', { class: 'lobby-length__head' }, icon('timer', 'lobby-length__icon'), h('h2', { class: 'lobby-section__title', text: 'Match length', attrs: { id: 'lobby-length-title' } })),
        lengthSeg.el,
        lengthFixed,
      );

      // --- tip ----------------------------------------------------------------------------------------------
      const resultsBtn = button('Last match results', { variant: 'ghost', small: true, icon: 'trophy', testid: 'lobby-results', onClick: () => ctx.navigate({ name: 'results' }) });
      resultsBtn.classList.add('lobby-results-btn');
      const tip = h(
        'section',
        { class: 'lobby-tip' },
        icon('info', 'lobby-tip__icon'),
        h(
          'div',
          null,
          h('p', { text: 'Wear different coloured tops. Everyone should scan their outfit so the game can tell you apart, and from other people in the room.' }),
          h('p', { class: 'lobby-tip__sub', text: 'The host starts the match once at least 2 players are connected. Play in an open, well-lit space and point your phone at the others.' }),
        ),
      );

      // --- footer -------------------------------------------------------------------------------------------
      // The motion sensors hold bonus targets in the room (ADR-0034, A8) and let the others recognise this player in a public
      // place (ADR-0044). iOS asks only inside a tap, so Ready / Start ask first thing. Denied or never asked: the targets float
      // on screen and the others confirm by tap.
      const askOnTap = (): void => {
        const s = store.room?.settings;
        if (s && (s.bonuses || s.place === 'public')) void askMotion(ctx).then(probeMotion);
      };
      const readyBtn = button('Ready', { variant: 'good', icon: 'check', testid: 'lobby-ready', lockLandscape: true });
      readyBtn.addEventListener('click', () => {
        askOnTap();
        const me = store.me();
        if (!me) return;
        const ready = !me.ready;
        if (conn.send({ t: 'ready', ready })) readyTap = { ready, until: Date.now() + MOTION_REPORT_MS };
        else ctx.toast('Not connected — try again in a moment', 'error');
      });
      const startBtn = button('Start match', { variant: 'primary', icon: 'play', testid: 'lobby-start', lockLandscape: true });
      let startLockedUntil = 0;
      startBtn.addEventListener('click', () => {
        askOnTap();
        if (Date.now() < startLockedUntil) return;
        if (!conn.send({ t: 'start' })) {
          ctx.toast('Not connected — try again in a moment', 'error');
          return;
        }
        startLockedUntil = Date.now() + START_LOCK_MS;
        render();
        d.timeout(render, START_LOCK_MS + 50);
      });
      const footer = h('footer', { class: 'scr-actions' }, readyBtn, startBtn);

      const view = h(
        'main',
        { class: 'scr scr--lobby', testid: 'screen-lobby' },
        header,
        offlineBanner,
        // Landscape (ADR-0033): two columns — the invite code, Start / Ready, the settings and the tip on the left, the
        // match length above the players on the right (in view without scrolling), so the columns stay balanced as
        // people join. One column: the columns dissolve and CSS `order` puts the match length and then the players right
        // after the invite (desktop portrait windows); on the narrowest landscape phones the compact length card goes
        // first, so the host can tap it without scrolling.
        // Graphite (#57): Start / Ready sits right under the room code in the left column (sticky at the bottom of the
        // screen while the column scrolls); your outfit and team follow the player list on the right.
        h('div', { class: 'lobby-grid' }, h('div', { class: 'lobby-col' }, invite, footer, settingsCard, tip), h('div', { class: 'lobby-col' }, lengthCard, players, meCard, resultsBtn)),
      );
      root.append(view);

      // --- movement of this phone (public place) ------------------------------------------------------------
      /** Whether the sensors deliver and may be used; null = not known yet. */
      let motionWorks: boolean | null = null;
      let probing = false;
      let gone = false;
      d.add(() => (gone = true));
      let reportedAt = -Infinity;
      const openedAt = Date.now();
      /** A Ready tap whose snapshot may still be on the way: a report must not undo it. */
      let readyTap: { ready: boolean; until: number } | null = null;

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

      function renderMotion(room: RoomSnapshot, me: PlayerState | null): void {
        const open = room.settings.place === 'public';
        motionBox.hidden = !open;
        if (!open || !me) return;
        const refused = motionRefused(ctx);
        setText(
          motionText,
          refused
            ? 'This phone shares no movement: the others confirm you with a tap. You can play as usual.'
            : motionWorks === false
              ? `No movement seen from this phone yet. Without it the others confirm you with a tap. ${MOTION_WHY}`
              : MOTION_WHY,
        );
        motionBtn.hidden = !(ctx.motion.needsGesture || refused);
        probeMotion();
        reportMotion(me);
      }

      // --- helpers ------------------------------------------------------------------------------------------
      let qrFor = '';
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
        const data: ShareData = { title: 'NeonTag AR', text: `Join my NeonTag AR laser-tag room ${code}`, url };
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

      function render(): void {
        const room = store.room;
        if (!room) return; // left: main.ts navigates home
        const me = store.me();
        const host = store.isHost();
        const online = conn.status === 'open';

        // Invite
        setText(codeBtn, room.code);
        codeBtn.setAttribute('aria-label', `Room code ${room.code.split('').join(' ')}. Tap to copy.`);
        if (qrFor !== room.code) {
          qrFor = room.code;
          qrHost.replaceChildren(qrSvg(link(), `QR code to join room ${room.code}`));
        }
        const isLocal = /^(localhost|127\.|\[?::1\]?)/.test(location.hostname);
        localHint.hidden = !isLocal;
        if (isLocal) setText(localHint, 'This page is open on localhost: other phones need the Network URL printed by the server (same Wi-Fi).');

        // Players
        renderPlayers(room, host);
        setText(count, `${room.players.length}/${MAX_PLAYERS}`);
        const nReady = room.players.filter((p) => p.ready).length;
        setText(readyCount, `${nReady} ready`);
        const w = unscannedWarning(room.players, room.settings.place);
        warn.hidden = !w;
        if (w) setText(warn, w);

        // Me
        const scanned = !!me?.signature;
        mySwatch.style.setProperty('--swatch', me?.swatch ?? 'transparent');
        setClass(mySwatch, 'is-empty', !me?.swatch);
        setText(myOutfitText, scanned ? 'Scanned' : 'Not scanned yet');
        setClass(myOutfitText, 'is-warn', !scanned && outfitScanMatters(room.players.length));
        setButtonLabel(scanBtn, scanned ? 'Rescan' : 'Scan');
        scanBtn.setAttribute('aria-label', scanned ? 'Rescan my outfit' : 'Scan my outfit');
        setClass(scanBtn, 'ui-btn--accent', !scanned);
        setClass(scanBtn, 'ui-btn--ghost', scanned);
        const teams = room.settings.mode === 'teams';
        teamSeg.el.hidden = !teams;
        if (teams && me && me.team !== null) teamSeg.set(me.team);
        teamSeg.setDisabled(!online);
        renderMotion(room, me ?? null);

        // Settings
        if (!host) editing = false;
        editBtn.hidden = !host;
        setButtonLabel(editBtn, editing ? 'Done' : 'Edit');
        editBtn.setAttribute('aria-expanded', editing ? 'true' : 'false');
        hostControls.hidden = !editing;
        summary.hidden = editing;
        // The host's unconfirmed taps overlay the room's settings (guests have none).
        const settings = withPendingSettings(room.settings, pending, Date.now());
        for (const key of Object.keys(segs) as (keyof typeof segs)[]) {
          const s = segs[key] as Segmented<string | number>;
          s.set(settings[key]);
          s.setDisabled(!host || !online);
        }
        bonusSeg.set(settings.bonuses ? 'on' : 'off');
        bonusSeg.setDisabled(!host || !online);
        // Match length: the host's picker works without Edit; guests get the value in large type.
        lengthSeg.el.hidden = !host;
        lengthSeg.set(settings.durationSec);
        lengthSeg.setDisabled(!host || !online);
        lengthFixed.hidden = host;
        setText(lengthValue, durationLabel(settings.durationSec));
        const chips = settingsSummary(settings).join('|');
        if (summary.dataset.value !== chips) {
          summary.dataset.value = chips;
          summary.replaceChildren(...settingsSummary(settings).map((t) => h('li', { class: 'ui-chip', text: t })));
        }
        setText(placeNote, placeRule(settings.place));
        const rule = matchRule(settings, teams);
        setText(settingsNote, host ? rule : `${rule} Only the host (${store.player(room.hostId)?.name ?? '—'}) can change the settings.`);

        // Footer
        hostTag.hidden = !host;
        readyBtn.hidden = host;
        startBtn.hidden = !host;
        if (me) {
          setButtonLabel(readyBtn, me.ready ? 'Ready!' : 'I’m ready', me.ready ? 'Tap to cancel' : 'Tap when you are set');
          setClass(readyBtn, 'is-on', me.ready);
          readyBtn.setAttribute('aria-pressed', me.ready ? 'true' : 'false');
        }
        readyBtn.disabled = !online || !me;
        const block = startBlockReason(room);
        startBtn.disabled = !online || block !== null || Date.now() < startLockedUntil;
        setButtonLabel(startBtn, 'Start match', !online ? 'Reconnecting…' : (block ?? `${room.players.length} players · ${nReady} ready`));

        resultsBtn.hidden = !room.results;
        offlineBanner.hidden = online;
        chip.update(conn.status);
      }

      function renderPlayers(room: RoomSnapshot, host: boolean): void {
        const seen = new Set<string>();
        room.players.forEach((p, i) => {
          seen.add(p.id);
          let row = rows.get(p.id);
          if (!row) {
            row = createRow(p.id);
            rows.set(p.id, row);
          }
          updateRow(row, p, room, host);
          if (list.children[i] !== row.el) list.insertBefore(row.el, list.children[i] ?? null);
        });
        for (const [id, row] of rows) {
          if (seen.has(id)) continue;
          if (row.kickArmed) clearTimeout(row.kickArmed);
          row.el.remove();
          rows.delete(id);
        }
      }

      function createRow(id: string): Row {
        const kick = h('button', { class: 'lobby-player__kick', attrs: { type: 'button' }, testid: 'lobby-kick' }, icon('kick'), h('span', { class: 'lobby-player__kicklabel', text: 'Kick?' }));
        const swatch = h('span', { class: 'ui-swatch', attrs: { 'aria-hidden': 'true' } });
        const outfitText = h('span');
        const row: Row = {
          el: h('li', { class: 'lobby-player', testid: 'lobby-player' }),
          avatar: h('span', { class: 'lobby-player__avatar', attrs: { 'aria-hidden': 'true' } }),
          name: h('span', { class: 'lobby-player__name', testid: 'lobby-player-name' }),
          crown: h('span', { class: 'lobby-player__crown ui-tag ui-tag--off', text: 'Host', attrs: { title: 'Host' } }),
          you: h('span', { class: 'ui-tag', text: 'You' }),
          team: h('span', { class: 'ui-tag ui-tag--team' }),
          outfit: h('span', { class: 'lobby-player__outfit' }, swatch, outfitText),
          swatch,
          outfitText,
          offline: h('span', { class: 'ui-tag ui-tag--off', text: 'Offline' }),
          legacy: h('span', { class: 'ui-tag ui-tag--warn', text: 'Update app · no bonuses', testid: 'lobby-player-legacy', attrs: { title: 'This player runs an older app version: no bonus targets for them' } }),
          tap: h('span', { class: 'ui-tag ui-tag--off', text: 'Confirm by tap', testid: 'lobby-player-tap', attrs: { title: 'This phone shares no movement: tap FIRE at “name?” to confirm the player' } }),
          ready: h('span', { class: 'lobby-player__ready', testid: 'lobby-player-ready' }),
          kick,
          kickArmed: null,
        };
        row.el.dataset.playerId = id;
        row.el.append(
          row.avatar,
          h('div', { class: 'lobby-player__main' }, h('div', { class: 'lobby-player__line' }, row.name, row.crown, row.you), h('div', { class: 'lobby-player__meta' }, row.team, row.outfit, row.offline, row.legacy, row.tap)),
          row.ready,
          kick,
        );
        kick.addEventListener('click', () => {
          if (row.kickArmed) {
            clearTimeout(row.kickArmed);
            row.kickArmed = null;
            setClass(kick, 'is-armed', false);
            if (!conn.send({ t: 'kick', playerId: id })) ctx.toast('Not connected — try again in a moment', 'error');
            return;
          }
          // First tap arms the button; a second tap within KICK_ARM_MS kicks.
          setClass(kick, 'is-armed', true);
          row.kickArmed = setTimeout(() => {
            row.kickArmed = null;
            setClass(kick, 'is-armed', false);
          }, KICK_ARM_MS);
        });
        return row;
      }

      function updateRow(row: Row, p: PlayerState, room: RoomSnapshot, host: boolean): void {
        const isMe = p.id === store.myId;
        const teamColor = p.team !== null ? TEAM_COLORS[p.team] : null;
        row.el.style.setProperty('--pc', p.color);
        row.el.style.setProperty('--tc', teamColor ?? p.color);
        setClass(row.el, 'is-me', isMe);
        setClass(row.el, 'is-offline', !p.connected);
        setClass(row.el, 'is-ready', p.ready);
        setText(row.avatar, Array.from(p.name.trim()).slice(0, 2).join('').toUpperCase() || '?');
        setText(row.name, p.name);
        row.crown.hidden = room.hostId !== p.id;
        row.you.hidden = !isMe;
        row.team.hidden = p.team === null;
        if (p.team !== null) setText(row.team, TEAM_NAMES[p.team]);
        row.swatch.style.setProperty('--swatch', p.swatch ?? 'transparent');
        const scanMatters = outfitScanMatters(room.players.length);
        setClass(row.outfit, 'is-missing', !p.signature && scanMatters);
        setClass(row.outfit, 'is-unscanned', !p.signature && !scanMatters);
        setText(row.outfitText, p.signature ? 'Outfit scanned' : scanMatters ? 'Scan needed' : 'Not scanned');
        row.offline.hidden = p.connected;
        const isHostRow = room.hostId === p.id;
        row.legacy.hidden = !(room.settings.bonuses && isLegacyClient(p));
        row.tap.hidden = !confirmedByTapOnly(p, room, Date.now() - openedAt >= HOST_SETTLED_MS);
        setText(row.ready, isHostRow ? 'Host' : p.ready ? 'Ready' : 'Not ready');
        setClass(row.ready, 'is-host', isHostRow);
        row.kick.hidden = !host || isMe;
        row.kick.setAttribute('aria-label', `Remove ${p.name} from the room`);
        row.kick.disabled = conn.status !== 'open';
      }

      render();
      d.timeout(render, HOST_SETTLED_MS + 50);
      d.add(store.subscribe(render));
      d.add(conn.onStatus(render));
      d.add(() => {
        for (const row of rows.values()) if (row.kickArmed) clearTimeout(row.kickArmed);
        rows.clear();
        // The game screen starts them again.
        if (motionWorks !== null || probing) ctx.motion.stop();
      });
    },

    unmount() {
      leaveAsk?.close();
      leaveAsk = null;
      d.dispose();
    },

    /** System back (ADR-0021): ask before leaving the room instead of closing the app. */
    onBack() {
      if (leaveAsk) return;
      const ask = confirmSheet({ title: 'Leave the room?', text: 'You can join again with the room code.', okLabel: 'Leave', cancelLabel: 'Stay', testid: 'leave-sheet' });
      leaveAsk = ask;
      void ask.result.then((ok) => {
        if (leaveAsk === ask) leaveAsk = null;
        if (ok) ctx.store.leave();
      });
    },
  };
}
