// "Update available" banner (SPEC §7.5, ADR-0028): shown over every screen while a new version waits and reloading
// is safe (Home, Lobby, Results — never during a countdown or a match). Update → UpdateManager.apply(); Later hides
// it until the app returns to the foreground.

import { h, icon } from './dom';
import type { UpdateManager } from './update';
import { button } from './widgets';

export interface UpdateBanner {
  el: HTMLElement;
  /** Shows a banner hidden with Later again (the app came back to the foreground). */
  reset(): void;
}

export function createUpdateBanner(updates: UpdateManager, parent: HTMLElement = document.body): UpdateBanner {
  let later = false;
  const apply = button('Update', { variant: 'primary', small: true, testid: 'update-apply' });
  const laterBtn = button('Later', { variant: 'ghost', small: true, testid: 'update-later' });
  const text = h('span', { class: 'app-update__text' }, h('strong', { text: 'Update available' }), h('span', { text: 'New version ready' }));
  const el = h('div', { class: 'app-update', testid: 'update-banner', hidden: true, attrs: { role: 'status' } }, icon('refresh', 'app-update__icon'), text, laterBtn, apply);

  const render = (): void => {
    el.hidden = later || !updates.available || !updates.isSafe;
  };
  apply.addEventListener('click', () => {
    apply.disabled = true;
    laterBtn.disabled = true;
    updates.apply();
  });
  laterBtn.addEventListener('click', () => {
    later = true;
    render();
  });
  updates.onChange(render);
  parent.append(el);
  render();
  return {
    el,
    reset() {
      later = false;
      render();
    },
  };
}
