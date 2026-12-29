// The iPhone / iPad "Add to Home Screen" sheet (SPEC §7.5, ADR-0029): illustrated steps for the browser the player
// is in (Safari, a third-party browser's share menu, or "open in Safari" from an in-app browser) and why installing
// helps. All text is static or set with textContent.

import { h, icon, type IconName } from './dom';
import type { IosInstallGuide } from './install';
import { button, openSheet, type SheetHandle } from './widgets';

interface Step {
  icon: IconName;
  /** Text before / the highlighted label / text after. */
  before: string;
  strong: string;
  after: string;
}

function stepsFor(guide: IosInstallGuide): Step[] {
  switch (guide.method) {
    case 'safari':
      // Described by icon, not position: Safari's toolbar moves (bottom / top, landscape), and the default iOS 26
      // layout hides Share behind "•••". Safari 26 reports an older iOS version, so the text cannot be picked by it.
      return [
        { icon: 'share', before: 'Tap ', strong: 'Share', after: ' (the square with an arrow). Don\u2019t see it? Tap ••• first.' },
        { icon: 'addbox', before: 'Tap ', strong: 'Add to Home Screen', after: ' (scroll down, or tap View More / Edit Actions if it is not listed).' },
        { icon: 'check', before: 'Tap ', strong: 'Add', after: ' (if \u201cOpen as Web App\u201d is shown, leave it on), then open Light Ops from its icon on your Home Screen.' },
      ];
    case 'share-menu':
      return [
        {
          icon: 'share',
          before: 'Tap ',
          strong: 'Share',
          after: guide.browser === 'Chrome' ? ' in the address bar.' : ` in ${guide.browser}'s menu (•••).`,
        },
        { icon: 'addbox', before: 'Tap ', strong: 'Add to Home Screen', after: ' (scroll down or tap "More" if you do not see it).' },
        { icon: 'check', before: 'Tap ', strong: 'Add', after: ', then open Light Ops from its icon on your Home Screen.' },
      ];
    case 'open-in-safari':
      return [
        { icon: 'more', before: 'Tap the menu (', strong: '•••', after: ' or the compass / share button) of this app.' },
        { icon: 'link', before: 'Choose ', strong: 'Open in Safari', after: ' (or "Open in browser"). No such option? Copy the link below and paste it into Safari.' },
        { icon: 'addbox', before: 'In Safari tap ', strong: 'Share → Add to Home Screen', after: ' → Add.' },
      ];
  }
}

/**
 * Shown under the Safari steps: link previews in other apps (SFSafariViewController in Gmail, Slack, X, Discord, ...)
 * and some browsers look exactly like Safari but have no Add to Home Screen; the user agent cannot tell them apart.
 */
const SAFARI_LOOKALIKE_NOTE = 'No Add to Home Screen? You are in an app\u2019s browser: tap the Safari (compass) icon to open the page in Safari, or copy the link and paste it into Safari.';

function leadFor(guide: IosInstallGuide): string {
  if (guide.method !== 'open-in-safari') return 'Install Light Ops on this phone: it takes three taps.';
  if (guide.browser === 'this app') return 'This in-app browser cannot add apps to your Home Screen. Open the game in Safari first.';
  return `${guide.browser} can add apps to the Home Screen only on iOS 16.4 or later. Open the game in Safari instead.`;
}

/**
 * Opens the sheet. `onClose` runs however it is closed (Got it, ×, backdrop, system back).
 */
export function openIosInstallSheet(guide: IosInstallGuide, opts: { onClose?: () => void; onCopied?: (ok: boolean) => void } = {}): SheetHandle {
  const steps = stepsFor(guide).map((s, i) =>
    h(
      'li',
      { class: 'install-step' },
      h('span', { class: 'install-step__num', text: `Step ${i + 1}`, attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'install-step__icon' }, icon(s.icon)),
      h('span', { class: 'install-step__text' }, s.before, h('strong', { text: s.strong }), s.after),
    ),
  );
  // Why it helps, as three short chips below the steps.
  const why = h(
    'ul',
    { class: 'install-why' },
    h('li', { text: 'Full screen' }),
    h('li', { text: 'Camera permission remembered' }),
    h('li', { text: 'Starts instantly' }),
  );
  // An illustration of the target: the app icon on a phone's Home Screen.
  const art = h(
    'div',
    { class: 'install-art', attrs: { 'aria-hidden': 'true' } },
    h('div', { class: 'install-art__phone' }, h('img', { class: 'install-art__icon', attrs: { src: '/icons/icon-192.png', alt: '', width: '44', height: '44' } }), h('span', { class: 'install-art__label', text: 'Light Ops' })),
  );
  const done = button('Got it', { variant: 'primary', testid: 'ios-install-done' });
  const actions: HTMLElement[] = [done];
  if (guide.method !== 'share-menu') {
    const copy = button('Copy link', { variant: 'ghost', icon: 'copy', testid: 'ios-install-copy' });
    copy.addEventListener('click', () => {
      const url = `${location.origin}/`;
      const write = navigator.clipboard?.writeText ? navigator.clipboard.writeText(url) : Promise.reject(new Error('no clipboard'));
      write.then(
        () => opts.onCopied?.(true),
        () => opts.onCopied?.(false),
      );
    });
    actions.unshift(copy);
  }
  const sheet = openSheet({
    title: 'Add to Home Screen',
    testid: 'ios-install-sheet',
    onClose: opts.onClose,
    // Steps first, then the illustration and the reasons (hidden on short screens), then the actions in normal
    // flow: on a small iPhone the first screenful must show the instructions, not a sticky "Got it" bar over them.
    // (Sideways, where the sheet rarely fits, styles.css keeps the actions at the bottom of the panel instead.)
    body: [
      h('p', { class: 'ui-note install-lead', text: leadFor(guide) }),
      h('ol', { class: 'install-steps', testid: 'ios-install-steps', attrs: { 'data-method': guide.method } }, ...steps),
      ...(guide.method === 'safari' ? [h('p', { class: 'ui-note install-note', testid: 'ios-install-lookalike', text: SAFARI_LOOKALIKE_NOTE })] : []),
      h('div', { class: 'install-extra' }, art, why),
      h('div', { class: 'scr-actions scr-actions--inline' }, ...actions),
    ],
  });
  done.addEventListener('click', () => sheet.close());
  return sheet;
}
