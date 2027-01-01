// Home: name, create / join (room code boxes), practice, outfit scan, settings sheet, how to play, PWA install.

import { MAX_NAME_LENGTH, ROOM_CODE_LENGTH } from '../../../../shared/constants';
import { isValidRoomCode, normalizeRoomCode, sanitizeName } from '../../../../shared/rules';
import { formatMegabytes, formatSize, type PrefetchSnapshot } from '../../ar/assetPrefetch';
import { loadSavedSignature } from '../../game/signatureStore';
import { clampName } from '../../state/settings';
import type { Screen } from '../../types';
import { accountEntry, openAccountSheet } from '../accountSheet';
import { keepRoomCode } from '../accountView';
import { Disposer, h, icon, logoMark, setClass, setText } from '../dom';
import { routeForPhase } from '../routing';
import { connectionChip, type ShellContext } from '../shell';
import { openIosInstallSheet } from '../installSheet';
import { MOTION_WHY, askMotion, willAskMotion } from '../motionConsent';
import { button, iconButton, openSheet, openSheetCount, rowButton, segmented, setButtonLabel, toggleRow, type SheetHandle } from '../widgets';

/** A create/join that could not be sent for this long (no connection) is abandoned with an error toast. */
const REQUEST_TIMEOUT_MS = 12_000;
/** The iOS install sheet opens by itself this long after Home appears (ADR-0029). */
const IOS_SHEET_DELAY_MS = 1_200;
/** It opens by itself at most once per app start. */
let iosSheetAutoShown = false;

export function createHomeScreen(ctx: ShellContext): Screen {
  const d = new Disposer();
  let sheet: SheetHandle | null = null;
  let disposedHome = false;
  let requestTimer: ReturnType<typeof setTimeout> | null = null;

  const clearRequestTimer = (): void => {
    if (requestTimer !== null) clearTimeout(requestTimer);
    requestTimer = null;
  };

  return {
    mount(root: HTMLElement) {
      disposedHome = false;
      const { store, conn } = ctx;

      // --- header -------------------------------------------------------------------------------------------
      const chip = connectionChip();
      const settingsBtn = iconButton('settings', 'Settings', { testid: 'home-settings', onClick: () => openSettings() });
      // Brand mark + word mark on the left; status chips and Settings on the right (the "AR ready" chip joins them).
      const headerEnd = h('div', { class: 'home-top__end' }, chip.el, settingsBtn);
      const header = h(
        'header',
        { class: 'home-top' },
        h(
          'div',
          { class: 'home-brand', attrs: { role: 'img', 'aria-label': 'Light Ops' } },
          logoMark('home-brand__mark'),
          h('span', { class: 'home-brand__name', text: 'Light Ops', attrs: { 'aria-hidden': 'true' } }),
        ),
        headerEnd,
      );

      // --- name ---------------------------------------------------------------------------------------------
      const nameInput = h('input', {
        class: 'ui-input',
        testid: 'home-name',
        attrs: {
          type: 'text',
          id: 'home-name',
          placeholder: 'Your callsign',
          autocomplete: 'nickname',
          autocapitalize: 'words',
          spellcheck: 'false',
          enterkeyhint: 'done',
          maxlength: String(MAX_NAME_LENGTH * 2),
        },
      });
      nameInput.value = ctx.settings.name;
      nameInput.addEventListener('input', () => {
        const v = clampName(nameInput.value);
        if (v !== nameInput.value) nameInput.value = v;
        ctx.saveSettings({ name: v });
      });
      nameInput.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') nameInput.blur();
      });
      const nameCount = h('span', { class: 'ui-field__count', attrs: { 'aria-hidden': 'true' } });
      const renderNameCount = (): void => {
        const text = `${Array.from(nameInput.value).length}/${MAX_NAME_LENGTH}`;
        if (nameCount.textContent !== text) nameCount.textContent = text;
      };
      nameInput.addEventListener('input', renderNameCount);
      renderNameCount();
      // Optional sign-in (ADR-0059): on the line of the label, so that nothing moves when it appears.
      const accountText = h('span');
      const accountBtn = h('button', { class: 'home-account', hidden: true, testid: 'home-account', attrs: { type: 'button' }, on: { click: () => openAccount() } }, accountText, icon('chevron'));
      const renderAccount = (): void => {
        const entry = accountEntry(ctx);
        accountBtn.hidden = entry === null;
        if (entry) setText(accountText, entry.label);
        // The name of the account has just come.
        if (nameInput.value !== ctx.settings.name) {
          nameInput.value = ctx.settings.name;
          renderNameCount();
        }
      };
      const nameField = h(
        'div',
        { class: 'ui-field home-name' },
        h('div', { class: 'home-name__head' }, h('label', { class: 'ui-field__label', text: 'Callsign', attrs: { for: 'home-name' } }), accountBtn),
        h('div', { class: 'ui-field__box' }, nameInput, nameCount),
      );

      // --- hero: what the game is, and your callsign ------------------------------------------------------------
      const hero = h(
        'section',
        { class: 'home-hero' },
        h('span', { class: 'ui-kicker', text: 'Open World Laser Tag' }),
        h('h1', { class: 'home-title' }, h('span', { text: 'The world is' }), ' ', h('span', { text: 'your arena.' })),
        h('p', { class: 'home-tagline', text: 'Point your phone at friends and tag them out. Two to eight players, one room code.' }),
        nameField,
      );

      // --- create / join ------------------------------------------------------------------------------------
      const createBtn = button('Create room', { variant: 'primary', icon: 'plus', testid: 'home-create', lockLandscape: true, onClick: () => submit('create') });
      createBtn.querySelector('.ui-btn__text')?.append(h('span', { class: 'ui-btn__aside', text: 'You host' }));

      const codeInput = h('input', {
        class: 'codebox__input',
        testid: 'home-code',
        attrs: {
          type: 'text',
          inputmode: 'text',
          autocomplete: 'off',
          autocapitalize: 'characters',
          autocorrect: 'off',
          spellcheck: 'false',
          enterkeyhint: 'go',
          maxlength: '12',
          'aria-label': 'Room code (4 characters)',
        },
      });
      const cells = Array.from({ length: ROOM_CODE_LENGTH }, () => h('span', { class: 'codebox__cell', attrs: { 'aria-hidden': 'true' } }));
      const codeBox = h('div', { class: 'codebox' }, h('div', { class: 'codebox__cells' }, ...cells), codeInput);
      const joinBtn = button('Join', { variant: 'accent', testid: 'home-join', lockLandscape: true, onClick: () => submit('join') });
      joinBtn.append(icon('arrow', 'ui-btn__trail'));
      // Only where Join makes the phone ask (iPhone, not refused before).
      const motionNote = h('p', { class: 'ui-note', text: `Your phone may ask for motion access. ${MOTION_WHY}`, hidden: !willAskMotion(ctx), testid: 'home-motion-note' });
      const joinSection = h('div', { class: 'home-join' }, h('div', { class: 'ui-divider' }, h('span', { text: 'or join with a code' })), codeBox, joinBtn, motionNote);

      const renderCode = (): void => {
        const v = codeInput.value;
        const focused = document.activeElement === codeInput;
        cells.forEach((c, i) => {
          const ch = v[i] ?? '';
          if (c.textContent !== ch) c.textContent = ch;
          setClass(c, 'is-filled', ch !== '');
          setClass(c, 'is-active', focused && i === Math.min(v.length, ROOM_CODE_LENGTH - 1) && v.length < ROOM_CODE_LENGTH);
        });
        setClass(codeBox, 'is-complete', isValidRoomCode(v));
        setClass(codeBox, 'is-focused', focused);
        renderBusy();
      };
      const keepCaretAtEnd = (): void => {
        const n = codeInput.value.length;
        codeInput.setSelectionRange(n, n);
      };
      codeInput.addEventListener('input', () => {
        // Normalize as you type: uppercase, only the unambiguous alphabet, 4 characters.
        const v = normalizeRoomCode(codeInput.value);
        if (v !== codeInput.value) codeInput.value = v;
        ctx.shell.joinCode = v;
        keepCaretAtEnd();
        renderCode();
        if (isValidRoomCode(v)) setClass(joinSection, 'is-ready', true);
      });
      codeInput.addEventListener('focus', () => {
        keepCaretAtEnd();
        renderCode();
      });
      codeInput.addEventListener('blur', renderCode);
      codeInput.addEventListener('click', keepCaretAtEnd);
      codeInput.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          // The keyboard's Go key joins without a tap on Join: request the landscape lock here too (a keydown is a
          // user activation), like the capture-phase click listener in main.ts does for [data-lock-landscape].
          void ctx.orientation.requestLandscape();
          submit('join');
        }
      });

      // Practice / Outfit scan join the card at its foot (built below).
      const mainCard = h('section', { class: 'ui-card home-card', attrs: { 'aria-label': 'Play' } }, createBtn, joinSection);

      // --- rejoin / in-room notice --------------------------------------------------------------------------
      const noticeText = h('span', { class: 'home-notice__text' });
      const returnBtn = button('Return', { variant: 'primary', small: true, testid: 'home-return', lockLandscape: true });
      const notice = h('div', { class: 'home-notice', hidden: true, attrs: { role: 'status' } }, h('span', { class: 'ui-spinner', attrs: { 'aria-hidden': 'true' } }), noticeText, returnBtn);
      returnBtn.addEventListener('click', () => {
        const room = store.room;
        if (room) ctx.navigate(routeForPhase(room.phase));
        // The stored session could not be resumed (e.g. after an app update): drop it.
        else store.leave();
      });

      // --- practice / outfit --------------------------------------------------------------------------------
      const saved = loadSavedSignature();
      const practiceBtn = button('Practice', {
        variant: 'ghost',
        icon: 'crosshair',
        sub: 'Solo · drones + people as targets',
        testid: 'home-practice', lockLandscape: true,
        onClick: () => {
          // FIRST statement: iOS grants motion sensors (world-locked practice drones, ADR-0031) only inside a tap.
          void askMotion(ctx, true);
          ctx.navigate({ name: 'game', mode: 'practice' });
        },
      });
      const scanBtn = button(saved ? 'Rescan outfit' : 'Scan outfit', {
        variant: 'ghost',
        icon: 'shirt',
        sub: saved ? 'Saved on this phone' : 'Helps the game spot you',
        testid: 'home-scan',
        onClick: () => ctx.navigate({ name: 'calibrate', returnTo: 'home' }),
      });
      if (saved) {
        const sw = h('span', { class: 'ui-swatch', attrs: { 'aria-hidden': 'true' } });
        sw.style.setProperty('--swatch', saved.swatch);
        scanBtn.append(sw);
      }
      const tools = h('div', { class: 'home-tools' }, practiceBtn, scanBtn);
      mainCard.append(tools);

      // --- AR data (first-load download, ADR-0027) -----------------------------------------------------------
      const assetsText = h('span', { class: 'home-assets__text' });
      const assetsBar = h('span', { class: 'home-assets__fill' });
      const assetsRetry = button('Retry', { variant: 'ghost', small: true, testid: 'home-assets-retry', onClick: () => ctx.assets.retry() });
      const assets = h(
        'section',
        { class: 'home-assets', testid: 'home-assets', hidden: true, attrs: { role: 'status' } },
        h('div', { class: 'home-assets__row' }, icon('chip', 'home-assets__icon'), assetsText, assetsRetry),
        h('span', { class: 'home-assets__bar', attrs: { 'aria-hidden': 'true' } }, assetsBar),
      );
      const renderAssets = (s: PrefetchSnapshot): void => {
        assets.dataset.state = s.state;
        assets.hidden = s.state === 'idle' || s.state === 'unsupported';
        const pct = Math.floor(s.fraction * 100);
        let text = '';
        let retry: string | null = null;
        switch (s.state) {
          case 'checking':
            text = 'Checking AR data…';
            break;
          case 'downloading':
            text = `Downloading AR data… ${pct}% · ${formatMegabytes(s.loaded, s.total)}`;
            break;
          case 'retrying':
            text = `AR data download interrupted (${pct}%) — retrying…`;
            retry = 'Retry now';
            break;
          case 'error':
            text =
              s.errorKind === 'storage'
                ? `Not enough space on this phone for the AR data (${formatSize(s.total)}) — free some space, then Retry`
                : 'AR data download failed — check your connection';
            retry = 'Retry';
            break;
          case 'paused':
            text =
              s.pauseReason === 'ios-tab'
                ? `AR data (${formatSize(s.total)}) downloads when you play. Add to Home Screen first to download it only once.`
                : `Data saver is on: AR data (${formatSize(s.total)}) downloads when you play`;
            retry = 'Download';
            break;
          case 'ready':
            text = 'AR ready';
            break;
        }
        if (assetsText.textContent !== text) assetsText.textContent = text;
        assetsRetry.hidden = retry === null;
        if (retry) setButtonLabel(assetsRetry, retry);
        assetsBar.style.transform = `scaleX(${s.state === 'ready' ? 1 : s.fraction})`;
        // Ready: a small "AR ready" chip in the header, next to the connection chip; otherwise a full-width row
        // right under the header (the download progress must be visible without scrolling, #46).
        const inHeader = assets.parentElement === headerEnd;
        if (s.state === 'ready' && !inHeader) headerEnd.insertBefore(assets, chip.el);
        else if (s.state !== 'ready' && inHeader) header.after(assets);
      };

      // --- install (PWA) ------------------------------------------------------------------------------------
      const installBtn = button('Install app', { variant: 'ghost', icon: 'download', sub: 'Full screen, starts instantly', testid: 'home-install' });
      installBtn.addEventListener('click', () => {
        void ctx.install.prompt().then((outcome) => {
          if (outcome === 'accepted') ctx.toast('Light Ops installed — find it on your home screen', 'success');
        });
      });
      // iPhone / iPad: a permanent entry that opens the illustrated "Add to Home Screen" sheet (ADR-0029).
      const iosBtn = button('Add to Home Screen', { variant: 'ghost', icon: 'addbox', sub: 'Full screen, starts instantly', testid: 'home-ios-install' });
      iosBtn.addEventListener('click', () => openIosSheet(false));
      const installSection = h('section', { class: 'home-install' }, installBtn, iosBtn);
      const renderInstall = (): void => {
        installBtn.hidden = !ctx.install.canPrompt;
        iosBtn.hidden = ctx.install.canPrompt || ctx.install.iosGuide === null;
        installSection.hidden = installBtn.hidden && iosBtn.hidden;
      };
      function openIosSheet(auto: boolean): void {
        const guide = ctx.install.iosGuide;
        if (!guide || sheet) return;
        sheet = openIosInstallSheet(guide, {
          onClose: () => {
            sheet = null;
            // Only a sheet that opened by itself counts: it comes back after a few days.
            if (auto) ctx.install.dismissIosPrompt();
          },
          onCopied: (ok) => ctx.toast(ok ? 'Link copied — paste it into Safari' : 'Could not copy — open the menu and choose Open in Safari', ok ? 'success' : 'error'),
        });
      }

      // --- how to play --------------------------------------------------------------------------------------
      const step = (title: string, text: string): HTMLElement => h('li', null, h('strong', { text: title }), ' ', text);
      const howTo = h(
        'details',
        { class: 'ui-card home-howto', testid: 'home-howto' },
        h('summary', null, icon('info'), h('span', { text: 'How to play' })),
        h(
          'ol',
          { class: 'home-howto__steps' },
          step('Gather.', 'One player taps Create room and shares the code, link or QR code. Everyone else joins with it.'),
          step('Dress apart.', 'Wear clearly different coloured tops, then tap Scan my outfit in the lobby so the game can recognise you.'),
          step('Hunt.', 'When the match starts, point your phone at other players: their name and health float above their heads.'),
          step('Fire.', 'Put the crosshair on a player and tap FIRE. Headshots hit hardest; the scope helps at long range.'),
          step('Say who it is.', 'In a public place names appear only for players the game is sure about. A ring instead of the cross means: no name, shots do not count. If it asks “Anna?”, tap FIRE for yes or ✕ for no.'),
          step('Play safe.', 'Pick an open space, keep an eye on your surroundings and never run while looking at the screen.'),
        ),
      );

      const view = h(
        'main',
        { class: 'scr scr--home', testid: 'screen-home' },
        header,
        // Right under the header: the download progress must be visible without scrolling (#46); once ready the
        // row shrinks to a small chip.
        assets,
        hero,
        notice,
        mainCard,
        installSection,
        howTo,
        h(
          'footer',
          { class: 'home-foot' },
          h('span', { text: 'Light Ops · the camera picture never leaves your phone.' }),
          h('a', { attrs: { href: '/privacy/' }, text: 'Privacy' }),
          h('a', { attrs: { href: '/support/' }, text: 'Support' }),
        ),
      );
      root.append(view);

      // --- behaviour ----------------------------------------------------------------------------------------
      /** Which request is in flight (for the button labels). */
      let lastKind: 'create' | 'join' | null = null;
      const pendingKind = (): 'create' | 'join' | null => (store.busy ? lastKind : null);

      function submit(kind: 'create' | 'join'): void {
        // Joining (perhaps a running match): iOS grants the motion sensors only inside a tap. They let others recognise this
        // player in a public place (ADR-0044) and hold the bonus targets in the room (ADR-0034). The lobby asks too.
        if (kind === 'join') void askMotion(ctx);
        if (store.busy || store.resuming || store.room) return;
        lastKind = kind;
        const name = sanitizeName(nameInput.value, '');
        if (kind === 'join') {
          const code = normalizeRoomCode(codeInput.value);
          if (!isValidRoomCode(code)) {
            ctx.toast(`Enter the ${ROOM_CODE_LENGTH}-character room code`, 'error');
            codeInput.focus();
            return;
          }
          store.join(code, name);
        } else {
          store.create(name);
        }
        conn.connect();
        clearRequestTimer();
        requestTimer = setTimeout(() => {
          requestTimer = null;
          if (store.busy && conn.status !== 'open') {
            store.cancelRequest();
            ctx.toast('Cannot reach the game server — check your connection', 'error');
          }
        }, REQUEST_TIMEOUT_MS);
        renderBusy();
      }

      function renderBusy(): void {
        const busy = store.busy;
        const blocked = busy || store.resuming || store.session !== null || store.room !== null;
        const pending = store.busy ? (conn.status === 'open' ? 'Contacting server…' : 'Connecting…') : undefined;
        createBtn.disabled = blocked;
        joinBtn.disabled = blocked || !isValidRoomCode(codeInput.value);
        setClass(createBtn, 'is-busy', busy && pendingKind() === 'create');
        setClass(joinBtn, 'is-busy', busy && pendingKind() === 'join');
        setButtonLabel(createBtn, 'Create room', pendingKind() === 'create' ? pending : undefined);
        setButtonLabel(joinBtn, 'Join', pendingKind() === 'join' ? pending : undefined);

        const room = store.room;
        if (room) {
          notice.hidden = false;
          noticeText.textContent = `You are in room ${room.code}`;
          returnBtn.hidden = false;
          setButtonLabel(returnBtn, 'Return');
          setClass(notice, 'is-spinning', false);
        } else if (store.session) {
          // Waiting for the socket / the resume answer, or the resume failed without expiring the session.
          const stuck = conn.status === 'open' && !store.resuming;
          notice.hidden = false;
          noticeText.textContent = stuck ? `Could not rejoin room ${store.session.code}` : `Rejoining room ${store.session.code}…`;
          returnBtn.hidden = !stuck;
          setButtonLabel(returnBtn, 'Forget');
          setClass(notice, 'is-spinning', !stuck);
        } else {
          notice.hidden = true;
        }
      }


      function openAccount(): void {
        sheet?.close();
        sheet = openAccountSheet(ctx, {
          leave: (url) => {
            keepRoomCode(ctx.tabStorage, normalizeRoomCode(codeInput.value));
            location.assign(url);
          },
          onClose: () => (sheet = null),
        });
      }

      function openSettings(): void {
        if (sheet) return;
        const s = ctx.settings;
        const model = segmented<'lite' | 'full'>({
          label: 'Detection quality',
          options: [
            { value: 'lite', label: 'Lite · fast' },
            { value: 'full', label: 'Full · accurate' },
          ],
          value: s.model,
          testid: 'settings-model',
          onChange: (v) => {
            ctx.saveSettings({ model: v });
            model.set(v);
          },
        });
        const accountRow = rowButton({ label: '', hint: '', icon: 'users', testid: 'settings-account', onClick: openAccount });
        const renderRow = (): void => {
          const entry = accountEntry(ctx);
          accountRow.el.hidden = entry === null;
          if (entry) accountRow.set(entry.label, entry.detail);
        };
        renderRow();
        const offRow = ctx.account.onChange(renderRow);
        sheet = openSheet({
          title: 'Settings',
          testid: 'settings-sheet',
          onClose: () => {
            offRow();
            sheet = null;
          },
          body: [
            accountRow.el,
            toggleRow({ label: 'Sound', icon: 'sound', checked: !s.muted, testid: 'settings-sound', onChange: (on) => ctx.saveSettings({ muted: !on }) }).el,
            toggleRow({ label: 'Vibration', icon: 'vibrate', hint: 'On hits and shots (Android)', checked: s.haptics, testid: 'settings-haptics', onChange: (on) => ctx.saveSettings({ haptics: on }) }).el,
            toggleRow({ label: 'Left-handed controls', icon: 'hand', hint: 'Fire button on the left', checked: s.leftHanded, testid: 'settings-lefthanded', onChange: (on) => ctx.saveSettings({ leftHanded: on }) }).el,
            toggleRow({ label: 'Show pose skeletons', icon: 'skeleton', hint: 'Debug view of what the AI sees', checked: s.showSkeleton, testid: 'settings-skeleton', onChange: (on) => ctx.saveSettings({ showSkeleton: on }) }).el,
            h('div', { class: 'ui-sheet__group' }, model.el, h('p', { class: 'ui-note', text: 'Lite runs smoothly on most phones. Full spots people further away and in odd poses, but needs a recent phone. The model downloads once (5–9 MB).' })),
          ],
        });
      }

      // --- initial state & subscriptions --------------------------------------------------------------------
      const prefill = normalizeRoomCode(ctx.shell.joinCode);
      codeInput.value = prefill;
      renderCode();
      renderInstall();
      chip.update(conn.status);
      d.add(conn.onStatus((st) => {
        chip.update(st);
        renderBusy();
      }));
      d.add(store.subscribe(() => {
        renderBusy();
        renderAccount();
      }));
      renderAccount();
      d.add(ctx.account.onChange(renderAccount));
      d.add(store.onError(() => clearRequestTimer()));
      // Leaving / losing the room while Home is already shown (e.g. the automatic resume at start-up answers
      // SESSION_EXPIRED, or "Forget"): main.ts sets shell.joinCode, but Home only read it at mount. Pick it up
      // after main.ts's listener ran, unless the player is typing a code.
      d.add(store.onLeft(() => {
        queueMicrotask(() => {
          if (disposedHome || codeInput.value !== '' || document.activeElement === codeInput) return;
          const code = normalizeRoomCode(ctx.shell.joinCode);
          if (!code) return;
          codeInput.value = code;
          renderCode();
          renderBusy();
        });
      }));
      d.add(ctx.install.onChange(renderInstall));
      renderAssets(ctx.assets.snapshot);
      d.add(ctx.assets.onChange(renderAssets));

      // iPhone / iPad in a browser: open the install sheet by itself (first visit, then again after a few days), but
      // not over a room link the player is about to join, nor while a room is being joined or resumed.
      if (!iosSheetAutoShown && ctx.install.shouldAutoShowIos && !ctx.shell.focusJoin && !store.room && !store.session) {
        const timer = setTimeout(() => {
          if (disposedHome || iosSheetAutoShown || openSheetCount() > 0 || store.room || store.session || store.busy) return;
          if (document.visibilityState !== 'visible' || !ctx.install.shouldAutoShowIos) return;
          iosSheetAutoShown = true;
          openIosSheet(true);
        }, IOS_SHEET_DELAY_MS);
        d.add(() => clearTimeout(timer));
      }
      d.add(clearRequestTimer);

      if (ctx.shell.focusJoin) {
        ctx.shell.focusJoin = false;
        setClass(joinSection, 'is-ready', true);
        // Deep link: the code is filled in, the Join button is focused (Enter / tap joins).
        if (isValidRoomCode(prefill)) joinBtn.focus({ preventScroll: true });
        else codeInput.focus({ preventScroll: true });
        joinSection.scrollIntoView({ block: 'center' });
      }
    },

    unmount() {
      disposedHome = true;
      d.dispose();
      sheet?.close();
      sheet = null;
    },
  };
}
