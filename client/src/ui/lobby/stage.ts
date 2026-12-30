// The squad stage as DOM. layoutStage() says where everything stands; this file only writes it into elements and CSS variables. One player =
// one list item with one button, in join order (keyboard, screen reader); what lies in front of what is z-index.

import { TEAM_COLORS, TEAM_NAMES } from '../../../../shared/constants';
import { h, icon, setClass } from '../dom';
import { DISPLAY_STACK, UI_STACK } from '../../fx/text';
import { figureView, type FigureView } from './figure';
import { describePlayer } from './lobbyView';
import { figureFor } from './looks';
import { layoutStage, type MeasureText, type StageArea, type StageFigure, type StageLayout, type StagePlayer, type Word } from './squad';

interface PlayerEl {
  li: HTMLLIElement;
  button: HTMLButtonElement;
  figure: FigureView;
  mark: HTMLElement;
  label: HTMLElement;
  labelKey: string;
  ready: boolean;
}

const widths = new Map<string, number>();
let measureCtx: CanvasRenderingContext2D | null = null;

/** Real widths of the app fonts; names (over 12 px) are in the display font. */
const measureText: MeasureText = (text, px) => {
  const key = `${px}|${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    measureCtx ??= document.createElement('canvas').getContext('2d');
    if (!measureCtx) return text.length * px * 0.6;
    measureCtx.font = `600 ${px}px ${px > 12 ? DISPLAY_STACK : UI_STACK}`;
    w = measureCtx.measureText(text).width + 1;
    if (widths.size > 500) widths.clear();
    widths.set(key, w);
  }
  return w;
};

/** The fonts have arrived: earlier widths came from a fallback font. */
export function forgetTextWidths(): void {
  widths.clear();
}

const TESTIDS: Partial<Record<Word['kind'], string>> = { ready: 'lobby-player-ready', notReady: 'lobby-player-ready', tap: 'lobby-player-tap', old: 'lobby-player-legacy', offline: 'lobby-player-offline', scan: 'lobby-player-scan' };

const px = (n: number): string => `${n.toFixed(1)}px`;

export class StageView {
  readonly el: HTMLElement;
  private readonly list = h('ul', { class: 'lob-squad', testid: 'lobby-players', attrs: { 'aria-label': 'Players' } });
  private readonly ground = h('div', { class: 'lob-ground', attrs: { 'aria-hidden': 'true' } });
  private readonly free = h('div', { class: 'lob-free' });
  private readonly players = new Map<string, PlayerEl>();
  private groundKey = '';
  private freeKey = '';
  private filled = false;

  constructor(private readonly on: { player(id: string): void; free(): void }) {
    this.el = h('section', { class: 'lob-stage', attrs: { 'aria-label': 'Stage' } }, this.ground, this.free, this.list);
  }

  update(players: readonly StagePlayer[], area: StageArea): StageLayout {
    const layout = layoutStage(players, area, measureText);
    const byId = new Map(layout.figures.map((f) => [f.id, f]));
    players.forEach((p, i) => {
      const f = byId.get(p.id);
      if (!f) return;
      let view = this.players.get(p.id);
      const added = !view;
      if (!view) {
        view = this.create(p.id);
        this.players.set(p.id, view);
      }
      this.write(view, p, f);
      if (this.list.children[i] !== view.li) this.list.insertBefore(view.li, this.list.children[i] ?? null);
      // Who is there when the lobby opens just stands there; who comes in later drops in.
      if (added && this.filled) setClass(view.li, 'is-new', true);
    });
    for (const [id, view] of this.players) {
      if (byId.has(id)) continue;
      view.li.remove();
      this.players.delete(id);
    }
    this.filled = true;
    this.writeGround(layout);
    this.writeFree(layout);
    return layout;
  }

  private create(id: string): PlayerEl {
    const figure = figureView();
    const mark = h('span', { class: 'lob-mark', attrs: { 'aria-hidden': 'true' } }, icon('shirt'), h('span', { text: 'Scan needed' }));
    const label = h('span', { class: 'lob-label', attrs: { 'aria-hidden': 'true' } });
    const button = h(
      'button',
      { class: 'lob-player', attrs: { type: 'button' } },
      h('span', { class: 'lob-player__hit' }),
      h('span', { class: 'lob-player__shade' }),
      h('span', { class: 'lob-player__feet' }),
      h('span', { class: 'lob-player__ring' }),
      h('span', { class: 'lob-player__ring lob-player__ring--own' }),
      figure.el,
      mark,
      label,
    );
    button.addEventListener('click', () => this.on.player(id));
    const li = h('li', { testid: 'lobby-player' }, button);
    li.dataset.playerId = id;
    return { li, button, figure, mark, label, labelKey: '', ready: false };
  }

  private write(view: PlayerEl, p: StagePlayer, f: StageFigure): void {
    const { button } = view;
    const vars: Record<string, string> = {
      '--x': px(f.x),
      '--y': px(f.y),
      '--b': px(f.size),
      '--t': px(f.headY),
      '--lean': `${f.figure.lean}deg`,
      '--lx': px(f.label.x - f.x),
      '--ly': px(f.headY - f.label.bottom),
      '--mx': px(f.scanMarkX),
      '--z': String(f.depth),
      '--ring': f.ring === 'team' ? TEAM_COLORS[p.team ?? 0] : f.ring === 'scan' ? '#e2b866' : 'var(--accent)',
    };
    for (const [k, v] of Object.entries(vars)) if (button.style.getPropertyValue(k) !== v) button.style.setProperty(k, v);
    setClass(button, 'is-me', p.me);
    setClass(button, 'is-offline', p.offline);
    setClass(button, 'is-grey', !p.scanned);
    setClass(button, 'is-mirrored', f.mirrored);
    setClass(button, 'has-ring', f.ring !== null);
    view.mark.dataset.form = f.scanMark ?? 'none';
    const text = describePlayer(p);
    button.setAttribute('aria-label', `${text}. ${p.me ? 'Change your character' : 'Details'}`);
    view.figure.set(f.figure, figureFor(p.look, p.scanned, f.figure.pose === 'ready' ? 'idle' : 'ready', p.swatch));
    const ready = f.figure.pose === 'ready';
    if (ready !== view.ready) setClass(button, 'is-cheering', ready);
    view.ready = ready;

    const key = JSON.stringify([f.label.name, f.label.lines, p.me]);
    if (key === view.labelKey) return;
    view.labelKey = key;
    view.label.replaceChildren(
      ...f.label.lines.map((words, i) =>
        h(
          'span',
          { class: 'lob-label__line' },
          i === 0 ? h('b', { class: 'lob-label__name', text: f.label.name, testid: 'lobby-player-name' }) : null,
          ...words.flatMap((w, k) => [i > 0 && k > 0 ? h('i', { text: '·' }) : null, this.word(w, p)]),
        ),
      ),
    );
  }

  private word(w: Word, p: StagePlayer): HTMLElement {
    const el = h('span', { class: `lob-word lob-word--${w.kind}`, testid: TESTIDS[w.kind] }, w.icon ? icon(w.icon) : null, w.text);
    if (w.kind === 'team') el.style.color = TEAM_COLORS[p.team ?? 0];
    return el;
  }

  private writeGround(layout: StageLayout): void {
    const key = JSON.stringify(layout.teams);
    if (key === this.groundKey) return;
    this.groundKey = key;
    this.ground.replaceChildren(
      ...layout.teams.flatMap((t) => {
        const zone = h('span', { class: 'lob-zone' });
        zone.style.cssText = `left:${px(t.x)};top:${px(t.y)};width:${px(t.width)};height:${px(t.height)};--tc:${TEAM_COLORS[t.team]}`;
        if (!t.word) return [zone];
        const word = h('span', { class: 'lob-zone__word', text: TEAM_NAMES[t.team] });
        word.style.cssText = `left:${px(t.word.x)};top:${px(t.word.y)};--tc:${TEAM_COLORS[t.team]}`;
        return [zone, word];
      }),
    );
  }

  private writeFree(layout: StageLayout): void {
    const key = JSON.stringify(layout.free);
    if (key === this.freeKey) return;
    this.freeKey = key;
    this.free.replaceChildren(
      ...layout.free.map((f) => {
        const b = h('button', { class: 'lob-place', attrs: { type: 'button', 'aria-label': 'Free place. Invite a player' } }, h('span', null, icon('plus')));
        b.style.cssText = `left:${px(f.x)};top:${px(f.y)}`;
        b.addEventListener('click', () => this.on.free());
        return b;
      }),
    );
  }
}
