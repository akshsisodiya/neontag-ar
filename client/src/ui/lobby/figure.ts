// One lobby character as DOM: the painted picture has a hole where the top is; the scanned colour lies below it, under a grey picture
// with the folds and lights ("hard light").

import { h } from '../dom';
import type { Figure } from './looks';
import { lobbyPicture } from './pictures';

function layer(f: Figure): HTMLElement {
  const img = h('img', { attrs: { src: lobbyPicture(f.picture), alt: '', draggable: 'false' } });
  const el = h('span', { class: 'lob-fig__pose' }, img);
  if (f.topPicture) {
    const url = `url("${lobbyPicture(f.topPicture)}")`;
    const top = h('i', { class: 'lob-fig__top' });
    top.style.backgroundImage = `${url}, linear-gradient(var(--top), var(--top))`;
    top.style.setProperty('mask-image', url);
    top.style.setProperty('-webkit-mask-image', url);
    el.prepend(top);
  }
  return el;
}

export interface FigureView {
  el: HTMLElement;
  /** `next`: a picture that may follow soon (the other pose), loaded in advance. */
  set(f: Figure, next?: Figure): void;
}

/** A 4:5 box that shows a figure and changes it only when the new picture has arrived. Decorative: the words stand beside it. */
export function figureView(cls = ''): FigureView {
  const el = h('span', { class: `lob-fig${cls ? ` ${cls}` : ''}`, attrs: { 'aria-hidden': 'true' } });
  const layers = new Map<string, HTMLElement>();
  let wanted = '';
  const ensure = (f: Figure): HTMLElement => {
    let l = layers.get(f.picture);
    if (!l) {
      l = layer(f);
      layers.set(f.picture, l);
      el.append(l);
    }
    return l;
  };
  return {
    el,
    set(f, next) {
      el.style.setProperty('--top', f.topColor);
      if (wanted === f.picture) return;
      wanted = f.picture;
      const show = ensure(f);
      if (next) ensure(next);
      const swap = (): void => {
        if (wanted !== f.picture) return;
        for (const [name, l] of layers) {
          l.classList.toggle('is-on', l === show);
          if (l === show || name === next?.picture) continue;
          layers.delete(name);
          l.remove();
        }
      };
      const img = show.querySelector('img');
      if (!img || img.complete) swap();
      else {
        img.addEventListener('load', swap, { once: true });
        img.addEventListener('error', swap, { once: true });
      }
    },
  };
}
