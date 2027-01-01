// DOM HUD of the game screen (SPEC §1.4, §7.3): own health, weapon + ammo + reload progress, FIRE / RELOAD /
// SWITCH / SCOPE controls, K/D, match timer, team scores, kill feed, "Hit by X −N" notices, ping, connection
// banner, countdown, death overlay, spawn-protection tag and the practice header.
//
// Bonus targets (ADR-0034) live inside the existing panels, never in new floating rows (the 568×320 budget): the
// bonus shield is a teal line under the HP bar plus "◇ 7s", the bonus weapon fills the weapon panel (warm edge,
// diamond pips, a time bar) or badges SWITCH while not selected, bonus points follow K/D ("◆ 75"), the bonus
// countdown is a suffix of the timer pill, and reward confirmations use the notices slot (aria-live).
//
// Graphite look (#57, game.css): translucent dark panels with hairline borders, a white HP bar, a celled magazine
// meter, square SCOPE / RELOAD buttons beside a round outlined FIRE button, kill feed pills "A → B".
//
// The controller pushes a HudView at ≤ 10 Hz (and right after important events); every field is diffed so
// the DOM is only touched when something changed. Transient rows (kill feed, notices) expire in tick().

import { TEAM_COLORS, TEAM_NAMES } from '../../../shared/constants';
import type { AnyWeaponId } from '../../../shared/constants';
import { isAnyWeaponId, weaponDef } from '../../../shared/rules';
import { Disposer, h, setHidden, setText, toggleClass } from './dom';
import {
  ammoCells,
  chargePips,
  fireLabel,
  formatAccuracy,
  formatBonusPoints,
  formatPing,
  healthLevel,
  hintText,
  isLowAmmo,
  pingLevel,
  scopeLabel,
  shieldText,
  specialBadge,
  timerText,
  weaponCaption,
  weaponShortName,
  weaponTitle,
  whoLabel,
} from './hudFormat';
import { HudRows, type NoticeRow } from './hudRows';
import type { PanelRect } from '../types';
import type { HudView, KillFeedEntry, MotionHudView, WhoChoice, WhoView } from './hudView';
import { HUD_ICONS as ICONS } from '../ui/icons';
import { WEAPON_PICTURES, weaponPictureUrl } from './weaponPictures';

export interface HudCallbacks {
  fireDown(): void;
  fireUp(): void;
  reload(): void;
  switchWeapon(): void;
  scope(): void;
  menu(): void;
  exit(): void;
  /** Practice: the motion chip was tapped (ask for motion sensor permission / recenter hint). */
  motion?(): void;
  /** Practice: the recenter button was tapped (bring the drones back in front of the camera). */
  recenter?(): void;
  /** The button WHO? / NOT ANNA was pressed (also closes an open list). */
  who?(): void;
  /** A player was picked from the list behind it. */
  pickWho?(playerId: string): void;
  /** MISSED in the tester report: a player is in front of me and has no name. */
  missed?(): void;
  /** The panels at the top have another size, in px of the page: the names over people's heads stay clear of them. */
  panels?(rects: PanelRect[]): void;
}

/** A notice on the page and the row it shows. */
interface NoticeEl {
  el: HTMLElement;
  amountEl: HTMLElement;
  row: NoticeRow;
}

/** A list of players takes no tap this soon after it opened. */
const DOUBLE_TAP_MS = 350;

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Small stroke icon (24×24 viewBox) built with DOM APIs. */
export function icon(paths: string[], cls = 'nt-icon'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', cls);
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

export { ICONS };

/** The kill-feed arrow between killer and victim (announced as "tagged"). */
function feedArrow(): SVGSVGElement {
  const svg = icon(ICONS.arrow, 'nt-feed__arrow');
  svg.setAttribute('viewBox', '0 0 16 8');
  svg.removeAttribute('aria-hidden');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'tagged');
  return svg;
}

/** Takes the elements of rows that no longer exist off the page. */
function removeGone<T>(shown: Map<number, T>, rows: readonly { readonly id: number }[], el: (v: T) => HTMLElement): void {
  for (const [id, v] of shown) {
    if (rows.some((r) => r.id === id)) continue;
    el(v).remove();
    shown.delete(id);
  }
}

export class Hud {
  readonly el: HTMLElement;
  private readonly d = new Disposer();
  private readonly mode: 'online' | 'practice';
  private last: Partial<Record<string, string | number | boolean>> = {};

  // Top bar.
  private readonly hpValue: HTMLElement;
  private readonly hpFill: HTMLElement;
  private readonly hpBar: HTMLElement;
  private readonly shieldTag: HTMLElement;
  private readonly bonusShieldTag: HTMLElement;
  private readonly hpShield: HTMLElement;
  private readonly bonusPts: HTMLElement;
  private readonly pracBonus: HTMLElement;
  private readonly kd: HTMLElement;
  private readonly kills: HTMLElement;
  private readonly deaths: HTMLElement;
  private readonly timer: HTMLElement;
  private readonly teams: HTMLElement;
  /** Left and right group of the top row. */
  private readonly sidePanels: readonly HTMLElement[];
  private readonly teamScoreEls: [HTMLElement, HTMLElement];
  private readonly ping: HTMLElement;
  private readonly pracHits: HTMLElement;
  private readonly pracKills: HTMLElement;
  private readonly pracAcc: HTMLElement;
  private readonly motionChip: HTMLButtonElement;
  private readonly recenterBtn: HTMLButtonElement;
  private readonly banner: HTMLElement;
  private readonly feed: HTMLElement;
  private readonly notices: HTMLElement;

  // Weapon + controls.
  private readonly weaponBox: HTMLElement;
  private readonly weaponNameEl: HTMLElement;
  private readonly weaponCapEl: HTMLElement;
  private readonly weaponPic: HTMLImageElement;
  private readonly ammoBar: HTMLElement;
  private readonly ammoCount: HTMLElement;
  private readonly ammoMag: HTMLElement;
  private readonly ammoFill: HTMLElement;
  private readonly reloadBar: HTMLElement;
  private readonly pips: HTMLElement;
  private readonly reloadBtn: HTMLButtonElement;
  private readonly switchBtn: HTMLButtonElement;
  private readonly switchLabel: HTMLElement;
  private readonly switchBadge: HTMLElement;
  private readonly scopeBtn: HTMLButtonElement;
  private readonly scopeLabel: HTMLElement;
  readonly fireBtn: HTMLButtonElement;
  private readonly fireLabel: HTMLElement;
  private firePointer: number | null = null;

  // Centre overlays.
  private readonly countdown: HTMLElement;
  private readonly countdownNum: HTMLElement;
  private readonly countdownSub: HTMLElement;
  private readonly centerMsg: HTMLElement;
  private readonly who: HTMLElement;
  private readonly whoBtn: HTMLButtonElement;
  private readonly whoList: HTMLElement;
  private shownChoices: readonly WhoChoice[] | null = null;
  private listShownAt = 0;
  private readonly hint: HTMLElement;
  private readonly report: HTMLElement;
  private readonly reportLines: HTMLElement;
  private readonly death: HTMLElement;
  private readonly deathKiller: HTMLElement;
  private readonly deathBy: HTMLElement;
  private readonly deathTimer: HTMLElement;
  private readonly deathFill: HTMLElement;

  private readonly rows = new HudRows();
  private shownFeed: HudRows['feed'] = this.rows.feed;
  private shownNotices: HudRows['notices'] = this.rows.notices;
  private readonly feedEls = new Map<number, HTMLElement>();
  private readonly noticeEls = new Map<number, NoticeEl>();
  private lastReloadId = -1;
  private countdownText: string | null = null;

  constructor(mode: 'online' | 'practice', private readonly cb: HudCallbacks) {
    this.mode = mode;
    const d = this.d;

    // --- Top bar ------------------------------------------------------------------------------------------
    this.hpValue = h('span', { class: 'nt-vitals__value', text: '100' });
    this.hpFill = h('div', { class: 'nt-hpbar__fill' });
    this.hpShield = h('div', { class: 'nt-hpbar__shield', hidden: true, attrs: { 'data-testid': 'hud-shield-bar' } });
    this.hpBar = h('div', { class: 'nt-hpbar', attrs: { role: 'meter', 'aria-label': 'Health', 'aria-valuemin': '0' } }, this.hpFill, this.hpShield);
    this.shieldTag = h('span', { class: 'nt-shield-tag', text: 'SHIELD', hidden: true });
    this.bonusShieldTag = h('span', { class: 'nt-bshield-tag', text: '', hidden: true, attrs: { 'data-testid': 'hud-shield', 'aria-label': 'Bonus shield' } });
    this.kills = h('b', { text: '0' });
    this.deaths = h('b', { text: '0' });
    this.bonusPts = h('span', { class: 'nt-kd__bonus', text: '', hidden: true, attrs: { 'data-testid': 'hud-bonus-points' } });
    this.kd = h('div', { class: 'nt-kd' }, 'K ', this.kills, '  D ', this.deaths, this.bonusPts);
    const vitals = h(
      'div',
      { class: 'nt-vitals nt-panel', attrs: { 'data-testid': 'hud-vitals' } },
      h('div', { class: 'nt-vitals__row' }, this.hpValue, h('span', { class: 'nt-vitals__label', text: 'HP' }), this.shieldTag, this.bonusShieldTag),
      this.hpBar,
      this.kd,
    );

    this.pracHits = h('b', { text: '0' });
    this.pracKills = h('b', { text: '0' });
    this.pracAcc = h('b', { text: '0%' });
    this.pracBonus = h('span', { class: 'nt-kd__bonus', text: '', hidden: true, attrs: { 'data-testid': 'hud-practice-bonus' } });
    const practice = h(
      'div',
      { class: 'nt-practice nt-panel', attrs: { 'data-testid': 'hud-practice' } },
      h('div', { class: 'nt-practice__title', text: 'PRACTICE' }),
      h('div', { class: 'nt-practice__stats' }, 'HITS ', this.pracHits, '  KILLS ', this.pracKills, '  ACC ', this.pracAcc, this.pracBonus),
    );
    // Practice has no HP panel: the bonus shield's "◇ 7s" joins the practice stats.
    if (mode === 'practice') practice.querySelector('.nt-practice__stats')?.append(this.bonusShieldTag);

    this.motionChip = h('button', {
      class: 'nt-motion-chip',
      text: '',
      hidden: true,
      attrs: { type: 'button', 'data-testid': 'hud-motion' },
    });
    d.on(this.motionChip, 'click', () => cb.motion?.());
    this.recenterBtn = h('button', {
      class: 'nt-recenter',
      text: '⟳ RECENTER',
      hidden: true,
      attrs: { type: 'button', 'aria-label': 'Bring the targets back in front of you', 'data-testid': 'hud-recenter' },
    });
    d.on(this.recenterBtn, 'click', () => cb.recenter?.());
    const practiceCol = h('div', { class: 'nt-top__left' }, practice, h('div', { class: 'nt-motion' }, this.motionChip, this.recenterBtn));

    this.timer = h('div', { class: 'nt-timer nt-panel', text: '0:00', hidden: true, attrs: { 'data-testid': 'hud-timer' } });
    this.teamScoreEls = [h('b', { text: '0' }), h('b', { text: '0' })];
    this.teams = h(
      'div',
      { class: 'nt-teams nt-panel', hidden: true },
      h('span', { class: 'nt-teams__team', attrs: { style: `--team:${TEAM_COLORS[0]}` } }, `${TEAM_NAMES[0].toUpperCase()} `, this.teamScoreEls[0]),
      h('span', { class: 'nt-teams__sep', text: ':' }),
      h('span', { class: 'nt-teams__team', attrs: { style: `--team:${TEAM_COLORS[1]}` } }, this.teamScoreEls[1], ` ${TEAM_NAMES[1].toUpperCase()}`),
    );
    const centre = h('div', { class: 'nt-top__center' }, this.timer, this.teams);

    this.ping = h('div', { class: 'nt-ping', text: '-- ms', hidden: mode === 'practice', attrs: { 'data-testid': 'hud-ping' } });
    const menuBtn = this.iconButton('nt-iconbtn', ICONS.menu, 'Menu', 'hud-menu');
    d.on(menuBtn, 'click', () => cb.menu());
    const right = h('div', { class: 'nt-top__right' }, this.ping);
    if (mode === 'practice') {
      const exitBtn = h('button', { class: 'nt-btn nt-btn--small nt-exit', text: 'EXIT', attrs: { type: 'button', 'data-testid': 'hud-exit' } });
      d.on(exitBtn, 'click', () => cb.exit());
      right.append(exitBtn);
    }
    right.append(menuBtn);

    const top = h('div', { class: 'nt-top' }, mode === 'practice' ? practiceCol : vitals, centre, right);

    this.sidePanels = [mode === 'practice' ? practice : vitals, right];

    this.banner = h('div', { class: 'nt-banner', text: 'CONNECTION LOST · RECONNECTING…', hidden: true, attrs: { role: 'status', 'data-testid': 'hud-connection' } });
    this.feed = h('div', { class: 'nt-feed', attrs: { 'aria-live': 'polite', 'data-testid': 'hud-killfeed' } });
    this.notices = h('div', { class: 'nt-notices', attrs: { 'aria-live': 'assertive', 'data-testid': 'hud-notices' } });

    // --- Weapon panel + controls -------------------------------------------------------------------------
    this.weaponNameEl = h('div', { class: 'nt-weapon__name', text: weaponTitle('blaster') });
    this.weaponCapEl = h('div', { class: 'nt-weapon__cap', text: weaponCaption('blaster') });
    this.ammoCount = h('span', { class: 'nt-weapon__count', text: '0' });
    this.ammoMag = h('span', { class: 'nt-weapon__mag', text: ' / 0' });
    this.ammoFill = h('div', { class: 'nt-weapon__fill' });
    this.reloadBar = h('div', { class: 'nt-weapon__reload' });
    this.ammoBar = h('div', { class: 'nt-weapon__bar', attrs: { 'aria-hidden': 'true' } }, this.ammoFill, this.reloadBar);
    this.pips = h('span', { class: 'nt-weapon__pips', text: '', hidden: true, attrs: { 'data-testid': 'hud-pips', 'aria-hidden': 'true' } });
    this.weaponPic = h('img', { class: 'nt-weapon__pic', attrs: { alt: '', 'aria-hidden': 'true', draggable: 'false', 'data-testid': 'hud-weapon-picture' } });
    d.on(this.weaponPic, 'error', () => setHidden(this.weaponPic, true));
    this.showWeaponPicture('blaster');
    // Fetch the small pictures now, so a weapon switch never shows an empty spot.
    for (const url of WEAPON_PICTURES.values()) new Image().src = url;
    this.weaponBox = h(
      'div',
      { class: 'nt-weapon nt-panel', attrs: { 'data-testid': 'hud-weapon' } },
      this.weaponPic,
      h('div', { class: 'nt-weapon__head' }, this.weaponNameEl),
      this.weaponCapEl,
      h('div', { class: 'nt-weapon__row' }, h('div', { class: 'nt-weapon__ammo' }, this.ammoCount, this.ammoMag), h('div', { class: 'nt-weapon__meter' }, this.pips, this.ammoBar)),
    );

    this.reloadBtn = this.actionButton('nt-act nt-act--reload', ICONS.reload, 'RELOAD', 'hud-reload', () => cb.reload());
    this.switchLabel = h('span', { class: 'nt-act__label', text: 'RIFLE' });
    this.switchBtn = this.actionButton('nt-act nt-act--switch', ICONS.swap, null, 'hud-switch', () => cb.switchWeapon());
    this.switchBadge = h('span', { class: 'nt-act__badge', text: '', hidden: true, attrs: { 'data-testid': 'hud-switch-badge' } });
    this.switchBtn.append(this.switchLabel, this.switchBadge);
    this.switchBtn.setAttribute('aria-label', 'Switch weapon');
    this.scopeLabel = h('span', { class: 'nt-act__label', text: '×1.5' });
    this.scopeBtn = this.actionButton('nt-act nt-act--scope', ICONS.scope, null, 'hud-scope', () => cb.scope());
    this.scopeBtn.append(this.scopeLabel);
    this.scopeBtn.setAttribute('aria-label', 'Scope');

    this.fireLabel = h('span', { class: 'nt-fire__label', text: 'FIRE' });
    this.fireBtn = h(
      'button',
      { class: 'nt-fire', attrs: { type: 'button', 'aria-label': 'Fire', 'data-testid': 'hud-fire' } },
      icon(ICONS.fire, 'nt-icon nt-fire__icon'),
      this.fireLabel,
    );
    this.bindFire();

    // Graphite layout: the weapon panel + SWITCH on the left; SCOPE over RELOAD in a column beside FIRE on the right.
    // The notices stand on the weapon panel: clear of the gun, the crosshair and its caption, and the thumbs.
    const left = h('div', { class: 'nt-bottom__left' }, this.notices, this.weaponBox, h('div', { class: 'nt-actions' }, this.switchBtn));
    const rightCluster = h('div', { class: 'nt-bottom__right' }, h('div', { class: 'nt-actions nt-actions--stack' }, this.scopeBtn, this.reloadBtn), this.fireBtn);
    const bottom = h('div', { class: 'nt-bottom' }, left, rightCluster);

    // --- Centre overlays ---------------------------------------------------------------------------------
    this.countdownNum = h('div', { class: 'nt-countdown__num', text: '3' });
    this.countdownSub = h('div', { class: 'nt-countdown__sub', text: 'GET READY' });
    this.countdown = h('div', { class: 'nt-countdown', hidden: true, attrs: { 'data-testid': 'hud-countdown' } }, this.countdownNum, this.countdownSub);
    this.centerMsg = h('div', { class: 'nt-center-msg', hidden: true, attrs: { 'data-testid': 'hud-center-msg' } });
    // Beside the crosshair, above the thumb on FIRE. Not read out: it comes and goes with the aim.
    this.whoBtn = this.tapButton({ class: 'nt-who__btn', attrs: { 'data-testid': 'hud-who' } }, () => cb.who?.());
    this.whoList = h('div', { class: 'nt-who__list', hidden: true, attrs: { role: 'group', 'aria-label': 'Who is this?', 'data-testid': 'hud-who-list' } });
    // One listener for the buttons of every list. The second tap of a double tap on WHO? must name nobody.
    d.on(this.whoList, 'pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const b = e.target instanceof Element ? e.target.closest('button') : null;
      if (!b) return;
      e.preventDefault();
      if (performance.now() - this.listShownAt < DOUBLE_TAP_MS) return;
      if (b.dataset.player) cb.pickWho?.(b.dataset.player);
      else cb.who?.();
    });
    this.who = h('div', { class: 'nt-who', hidden: true }, this.whoBtn, this.whoList);
    this.hint = h('div', { class: 'nt-hint', hidden: true, attrs: { role: 'status', 'data-testid': 'hud-hint' } });
    this.reportLines = h('div', { class: 'nt-report__lines', attrs: { 'data-testid': 'hud-report-lines' } });
    const missed = this.tapButton({ class: 'nt-report__missed', text: 'MISSED', attrs: { 'aria-label': 'Missed: a player is in front of me and has no name', 'data-testid': 'hud-missed' } }, () => {
      cb.missed?.();
      missed.classList.remove('is-marked');
      void missed.offsetWidth;
      missed.classList.add('is-marked');
    });
    this.report = h('div', { class: 'nt-report', hidden: true, attrs: { 'data-testid': 'hud-report' } }, missed, this.reportLines);
    this.deathKiller = h('span', { class: 'nt-death__killer' });
    this.deathBy = h('div', { class: 'nt-death__by' }, 'BY ', this.deathKiller);
    this.deathTimer = h('div', { class: 'nt-death__timer', text: '' });
    this.deathFill = h('div', { class: 'nt-death__fill' });
    this.death = h(
      'div',
      { class: 'nt-death', hidden: true, attrs: { role: 'status', 'data-testid': 'hud-death' } },
      this.deathBy,
      this.deathTimer,
      h('div', { class: 'nt-death__bar' }, this.deathFill),
    );

    this.el = h(
      'div',
      { class: `nt-hud nt-hud--${mode}` },
      top,
      this.banner,
      this.feed,
      this.countdown,
      this.centerMsg,
      this.report,
      this.hint,
      this.death,
      bottom,
      this.who,
    );
  }

  // ---------------------------------------------------------------------------------------------------------
  // Updates
  // ---------------------------------------------------------------------------------------------------------

  update(v: HudView): void {
    const accent = isAnyWeaponId(v.weapon) ? weaponDef(v.weapon).accent : '#8FD3CA';
    if (this.changed('accent', accent)) this.el.style.setProperty('--weapon', accent);

    // Health.
    const hp = Math.max(0, Math.round(v.health));
    if (this.changed('hp', `${hp}/${v.maxHealth}`)) {
      setText(this.hpValue, String(hp));
      const f = v.maxHealth > 0 ? Math.max(0, Math.min(1, v.health / v.maxHealth)) : 0;
      this.hpFill.style.transform = `scaleX(${f.toFixed(3)})`;
      this.hpBar.dataset.level = healthLevel(v.health, v.maxHealth);
      this.hpBar.setAttribute('aria-valuenow', String(hp));
      this.hpBar.setAttribute('aria-valuemax', String(v.maxHealth));
    }
    const shield = v.protectedMs > 0 && v.alive;
    if (this.changed('shield', shield ? Math.ceil(v.protectedMs / 100) : -1)) {
      setHidden(this.shieldTag, !shield);
      if (shield) setText(this.shieldTag, `SHIELD ${(v.protectedMs / 1000).toFixed(1)}s`);
    }
    if (this.changed('kd', `${v.kills}/${v.deaths}`)) {
      setText(this.kills, String(v.kills));
      setText(this.deaths, String(v.deaths));
    }

    // Bonus shield, points (ADR-0034).
    const bs = v.alive ? (v.shield ?? null) : null;
    const bsKey = bs ? `${Math.round(bs.hp)}/${bs.max}/${Math.ceil(bs.msLeft / 1000)}/${v.maxHealth}` : '';
    if (this.changed('bshield', bsKey)) {
      setHidden(this.bonusShieldTag, !bs);
      setHidden(this.hpShield, !bs);
      toggleClass(this.el, 'has-bonus-shield', !!bs);
      if (bs) {
        setText(this.bonusShieldTag, shieldText(bs.msLeft));
        // The pearl overlay covers the share of the bar the shield's HP is worth (capped at the bar).
        const f = v.maxHealth > 0 ? Math.max(0, Math.min(1, bs.hp / v.maxHealth)) : 0;
        this.hpShield.style.transform = `scaleX(${f.toFixed(3)})`;
      }
    }
    const pts = v.bonusPoints ?? null;
    if (this.changed('bpts', pts === null ? '' : pts)) {
      const el = this.mode === 'practice' ? this.pracBonus : this.bonusPts;
      setHidden(el, pts === null);
      if (pts !== null) setText(el, formatBonusPoints(pts));
    }

    // Practice header.
    if (v.practice && this.changed('prac', `${v.practice.shots}/${v.practice.hits}/${v.practice.kills}`)) {
      setText(this.pracHits, String(v.practice.hits));
      setText(this.pracKills, String(v.practice.kills));
      setText(this.pracAcc, formatAccuracy(v.practice.shots, v.practice.hits));
    }

    // Timer (+ the off-screen bonus countdown) + team scores (team points with bonuses on).
    const bonusSec = v.bonusTimer ?? null;
    const tText = timerText(v.timerMs, bonusSec);
    if (this.changed('timer', tText)) {
      setHidden(this.timer, tText === '');
      setText(this.timer, tText);
      toggleClass(this.timer, 'has-bonus', bonusSec !== null);
    }
    toggleClass(this.timer, 'is-urgent', v.timerMs !== null && v.timerMs <= 30_000);
    const scores = v.teamPoints ?? v.teamScores;
    const teamsKey = scores ? `${scores[0]}:${scores[1]}:${v.myTeam}` : '';
    if (this.changed('teams', teamsKey)) {
      setHidden(this.teams, !scores);
      if (scores) {
        setText(this.teamScoreEls[0], String(scores[0]));
        setText(this.teamScoreEls[1], String(scores[1]));
        const spans = this.teams.querySelectorAll('.nt-teams__team');
        spans.forEach((s, i) => toggleClass(s, 'is-mine', v.myTeam === i));
      }
    }

    // The rest of the top row keeps its size.
    if (this.changed('panels', `${tText.length} ${teamsKey.length}`)) this.measurePanels();

    // Ping + connection.
    if (this.mode === 'online') {
      const pingText = v.pingMs === null ? '' : formatPing(v.pingMs);
      if (this.changed('ping', pingText)) {
        setHidden(this.ping, v.pingMs === null);
        setText(this.ping, pingText);
        this.ping.dataset.level = v.pingMs === null ? 'none' : pingLevel(v.pingMs);
      }
      setHidden(this.banner, !v.connectionLost);
      toggleClass(this.el, 'has-banner', v.connectionLost); // pushes the kill feed below the banner
    }

    // Weapon panel. A selected bonus weapon: gold name, charge pips, and the bar shows the time left.
    const sp = v.special ?? null;
    const special = !!sp && sp.selected;
    if (this.changed('weapon', v.weapon)) {
      setText(this.weaponNameEl, weaponTitle(v.weapon));
      setText(this.weaponCapEl, weaponCaption(v.weapon));
      this.showWeaponPicture(v.weapon);
    }
    if (this.changed('special', special)) {
      toggleClass(this.weaponBox, 'is-special', special);
      setHidden(this.pips, !special);
    }
    if (special && sp) {
      if (this.changed('pips', `${sp.charges}/${sp.maxCharges}`)) setText(this.pips, chargePips(sp.charges, sp.maxCharges));
      const f = sp.totalMs > 0 ? Math.max(0, Math.min(1, sp.msLeft / sp.totalMs)) : 0;
      if (this.changed('specialTime', Math.round(f * 100))) this.ammoFill.style.transform = `scaleX(${f.toFixed(2)})`;
      if (this.changed('ammo', `s${v.ammo}/${v.magazine}`)) {
        setText(this.ammoCount, String(v.ammo));
        setText(this.ammoMag, ` / ${v.magazine}`);
        toggleClass(this.weaponBox, 'is-low', false);
        toggleClass(this.weaponBox, 'is-empty', false);
      }
    } else if (this.changed('ammo', `${v.ammo}/${v.magazine}`)) {
      this.last.specialTime = undefined;
      setText(this.ammoCount, String(v.ammo));
      setText(this.ammoMag, ` / ${v.magazine}`);
      // Magazine meter: whole cells (the bar is masked into --cells segments by CSS).
      const m = ammoCells(v.ammo, v.magazine);
      if (this.changed('cells', m.cells)) this.ammoBar.style.setProperty('--cells', String(m.cells));
      this.ammoFill.style.transform = `scaleX(${(m.filled / m.cells).toFixed(3)})`;
      toggleClass(this.weaponBox, 'is-low', isLowAmmo(v.ammo, v.magazine));
      toggleClass(this.weaponBox, 'is-empty', v.ammo === 0);
    }
    this.updateReload(v.reload);
    if (this.changed('next', v.nextWeapon)) setText(this.switchLabel, weaponShortName(v.nextWeapon));
    const badge = sp && !sp.selected ? specialBadge(sp.weapon, sp.msLeft) : '';
    if (this.changed('badge', badge)) {
      setHidden(this.switchBadge, badge === '');
      setText(this.switchBadge, badge);
      toggleClass(this.switchBtn, 'has-badge', badge !== '');
    }
    const scoped = v.zoom > 1.001;
    if (this.changed('scope', `${scoped}/${v.scopeZoom}`)) {
      toggleClass(this.scopeBtn, 'is-active', scoped);
      setText(this.scopeLabel, scopeLabel(v.zoom, v.scopeZoom));
      this.scopeBtn.setAttribute('aria-pressed', String(scoped));
    }

    this.updateWho(v.who ?? null);
    const hint = v.hint ?? null;
    if (this.changed('hint', hint ?? '')) {
      setHidden(this.hint, hint === null);
      if (hint) setText(this.hint, hintText(hint));
      toggleClass(this.el, 'has-hint', hint !== null); // shares its place with the connection banner
    }

    // FIRE button.
    if (this.changed('fire', v.fireState)) {
      this.fireBtn.dataset.state = v.fireState;
      setText(this.fireLabel, fireLabel(v.fireState));
      toggleClass(this.reloadBtn, 'is-disabled', v.fireState === 'dead');
      toggleClass(this.switchBtn, 'is-disabled', v.fireState === 'dead');
      toggleClass(this.scopeBtn, 'is-disabled', v.fireState === 'dead');
    }
  }

  private updateWho(who: WhoView | null): void {
    const choices = who?.choices ?? null;
    if (this.changed('who', who ? `${who.kind}/${who.name ?? ''}` : '')) {
      setHidden(this.who, who === null);
      if (who) {
        setText(this.whoBtn, whoLabel(who));
        toggleClass(this.whoBtn, 'is-not', who.kind === 'not');
        this.whoBtn.setAttribute('aria-label', who.kind === 'not' ? `This is not ${who.name ?? 'this player'}` : 'Who is this?');
      }
    }
    if (choices === this.shownChoices) return;
    this.shownChoices = choices;
    setHidden(this.whoBtn, choices !== null);
    setHidden(this.whoList, choices === null);
    if (!choices) return;
    this.listShownAt = performance.now();
    toggleClass(this.whoList, 'is-wide', choices.length > 2);
    this.whoList.replaceChildren(
      ...choices.map((c) => {
        const chip = h('i', { class: 'nt-who__chip', attrs: { 'aria-hidden': 'true' } });
        chip.style.background = c.color;
        return h('button', { class: 'nt-who__name', attrs: { type: 'button', 'data-testid': 'hud-who-choice', 'data-player': c.playerId } }, chip, h('span', { text: c.name }));
      }),
      h('button', { class: 'nt-who__close', text: 'Close', attrs: { type: 'button', 'data-testid': 'hud-who-close' } }),
    );
  }

  /** The tester report: one line per person in view, or null = switched off. */
  setReport(lines: readonly string[] | null): void {
    if (!this.changed('report', lines === null ? '' : `on\n${lines.join('\n')}`)) return;
    setHidden(this.report, lines === null);
    if (lines) this.reportLines.replaceChildren(...(lines.length > 0 ? lines : ['nobody found']).map((l) => h('p', { text: l })));
  }

  /** Side view of the held weapon; hidden while a weapon has none or the file fails to load. */
  private showWeaponPicture(id: AnyWeaponId): void {
    const url = weaponPictureUrl(id);
    setHidden(this.weaponPic, !url);
    if (url) this.weaponPic.src = url;
  }

  private updateReload(r: HudView['reload']): void {
    const id = r ? r.id : -1;
    if (id === this.lastReloadId) return;
    this.lastReloadId = id;
    toggleClass(this.weaponBox, 'is-reloading', !!r);
    toggleClass(this.reloadBtn, 'is-active', !!r);
    const bar = this.reloadBar;
    if (!r) {
      bar.style.animation = 'none';
      return;
    }
    // Restart the CSS fill animation from the current progress (it runs without JS per frame).
    const remaining = Math.max(0, r.durationMs - r.elapsedMs);
    bar.style.animation = 'none';
    void bar.offsetWidth; // reflow so the new animation starts from the beginning
    bar.style.animation = `nt-reload-fill ${r.durationMs}ms linear ${-Math.min(r.elapsedMs, r.durationMs)}ms forwards`;
    bar.dataset.remaining = String(Math.round(remaining));
  }

  /** Removes expired kill-feed rows and notices. `now` = performance.now(). */
  tick(now: number): void {
    this.rows.tick(now);
    this.showRows();
  }

  addKill(entry: KillFeedEntry, now: number): void {
    this.rows.addKill(entry, now);
    this.showRows();
  }

  /**
   * "HIT BY BOB −20" (merged with the previous notice of the same shooter if recent). `shielded` = what a bonus
   * shield absorbed: "HIT BY BOB ◇20" (pearl) or "−12 ◇20".
   */
  addHitNotice(shooter: string, color: string, amount: number, now: number, shielded = 0): void {
    this.rows.addHit(shooter, color, amount, now, shielded);
    this.showRows();
  }

  /**
   * A short confirmation in the notices slot (bonus reward, "◆ NOVA CANNON · 15 s · +25"; reward ended). Read out
   * by screen readers (the slot is aria-live). `kind` styles it (gold reward / pearl shield / muted end).
   */
  addRewardNotice(text: string, kind: 'reward' | 'shield' | 'end', now: number): void {
    this.rows.addReward(text, kind, now);
    this.showRows();
  }

  /** Removes every kill-feed row and hit notice (a new match starts). */
  clearTransient(): void {
    this.rows.clear();
    this.showRows();
  }

  /** Brings the page in line with `rows`. */
  private showRows(): void {
    const { feed, notices } = this.rows;
    if (feed !== this.shownFeed) {
      this.shownFeed = feed;
      removeGone(this.feedEls, feed, (el) => el);
      for (const r of feed) {
        if (this.feedEls.has(r.id)) continue;
        const el = this.feedRow(r.entry);
        this.feedEls.set(r.id, el);
        // Newest row on top.
        this.feed.prepend(el);
      }
    }
    if (notices === this.shownNotices) return;
    this.shownNotices = notices;
    removeGone(this.noticeEls, notices, (n) => n.el);
    for (const row of notices) {
      const shown = this.noticeEls.get(row.id);
      if (!shown) {
        const n = this.noticeRow(row);
        this.noticeEls.set(row.id, n);
        this.notices.append(n.el);
      } else if (shown.row !== row) {
        shown.row = row;
        setText(shown.amountEl, row.text);
        toggleClass(shown.el, 'is-shielded', row.shielded > 0);
        shown.el.classList.remove('is-bump');
        void shown.el.offsetWidth;
        shown.el.classList.add('is-bump');
      }
    }
  }

  private feedRow(entry: KillFeedEntry): HTMLElement {
    return h(
      'div',
      { class: `nt-feed__row${entry.involvesMe ? ' is-mine' : ''}` },
      this.coloredName(entry.killer.name, entry.killer.color),
      feedArrow(),
      this.coloredName(entry.victim.name, entry.victim.color),
      h('span', { class: 'nt-feed__weapon', text: entry.headshot ? `${weaponShortName(entry.weapon)} ◎` : weaponShortName(entry.weapon) }),
    );
  }

  private noticeRow(row: NoticeRow): NoticeEl {
    if (row.kind !== 'hit') {
      const el = h('div', { class: `nt-notice nt-notice--${row.kind}`, text: row.text, attrs: { 'data-testid': 'hud-reward' } });
      return { el, amountEl: el, row };
    }
    const amountEl = h('span', { class: 'nt-notice__amount', text: row.text });
    const el = h('div', { class: `nt-notice${row.shielded > 0 ? ' is-shielded' : ''}` }, 'HIT BY ', this.coloredName(row.shooter, row.color), ' ', amountEl);
    return { el, amountEl, row };
  }

  /** Countdown text ('3', '2', '1', 'GO') or null to hide. `tilt`: ask for the movement by which the others recognise this phone. */
  setCountdown(text: string | null, tilt = false): void {
    const hint = tilt && text !== 'GO';
    if (this.changed('tilt', hint)) toggleClass(this.countdown, 'has-hint', hint);
    setText(this.countdownSub, text === 'GO' ? 'FIGHT' : hint ? 'Hold your phone up and tilt it for 2 seconds' : 'GET READY');
    if (text === this.countdownText) return;
    this.countdownText = text;
    setHidden(this.countdown, text === null);
    if (text === null) return;
    setText(this.countdownNum, text === 'GO' ? 'GO!' : text);
    toggleClass(this.countdown, 'is-go', text === 'GO');
    // Restart the pop animation for every new number.
    this.countdownNum.classList.remove('is-pop');
    void this.countdownNum.offsetWidth;
    this.countdownNum.classList.add('is-pop');
  }

  /** Big centred message (e.g. "MATCH OVER"), or null to hide. */
  setCenterMessage(text: string | null): void {
    setHidden(this.centerMsg, text === null);
    if (text !== null) setText(this.centerMsg, text);
  }

  /** Death overlay under the canvas "ELIMINATED" title. */
  setDeath(info: { killerName: string | null; killerColor: string | null; respawnInMs: number | null; respawnTotalMs: number } | null): void {
    setHidden(this.death, info === null);
    if (!info) return;
    setHidden(this.deathBy, !info.killerName);
    if (info.killerName) {
      setText(this.deathKiller, info.killerName.toUpperCase());
      this.deathKiller.style.color = info.killerColor ?? '';
    }
    if (info.respawnInMs === null) {
      setText(this.deathTimer, 'WAITING TO RESPAWN');
      this.deathFill.style.transform = 'scaleX(0)';
    } else {
      setText(this.deathTimer, `RESPAWN IN ${Math.max(0, Math.ceil(info.respawnInMs / 1000))}`);
      const total = Math.max(1, info.respawnTotalMs);
      const f = 1 - Math.max(0, Math.min(1, info.respawnInMs / total));
      this.deathFill.style.transform = `scaleX(${f.toFixed(3)})`;
    }
  }

  /** Releases a held FIRE button (e.g. when the game pauses or the player dies). */
  releaseFire(): void {
    if (this.firePointer === null) return;
    const id = this.firePointer;
    this.firePointer = null;
    this.fireBtn.classList.remove('is-pressed');
    try {
      if (this.fireBtn.hasPointerCapture(id)) this.fireBtn.releasePointerCapture(id);
    } catch {
      // Pointer already gone.
    }
  }

  /** Pressed look for keyboard firing. */
  setFirePressed(on: boolean): void {
    toggleClass(this.fireBtn, 'is-pressed', on);
  }

  /** Tells where the panels at the top are. Asks the page for its layout: only when they changed, or the screen did. */
  measurePanels(): void {
    const { left, top } = this.el.getBoundingClientRect();
    const rects: PanelRect[] = [];
    for (const el of [this.timer, this.teams, ...this.sidePanels]) {
      const r = el.getBoundingClientRect();
      if (r.width > 0) rects.push({ x: r.left - left, y: r.top - top, w: r.width, h: r.height });
    }
    this.cb.panels?.(rects);
  }

  dispose(): void {
    this.d.dispose();
    this.el.remove();
  }

  // ---------------------------------------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------------------------------------

  private changed(key: string, value: string | number | boolean): boolean {
    if (this.last[key] === value) return false;
    this.last[key] = value;
    return true;
  }

  /** Practice: motion chip text and recenter button (changes only touch the DOM when something differs). */
  setMotion(v: MotionHudView): void {
    if (this.mode !== 'practice') return;
    if (this.changed('motionChip', v.chip ?? '')) {
      setHidden(this.motionChip, v.chip === null);
      setText(this.motionChip, v.chip ?? '');
    }
    if (this.changed('motionMuted', v.chipMuted)) toggleClass(this.motionChip, 'is-muted', v.chipMuted);
    if (this.changed('recenter', v.recenter)) setHidden(this.recenterBtn, !v.recenter);
  }

  private coloredName(name: string, color: string): HTMLElement {
    const el = h('span', { class: 'nt-name', text: name.toUpperCase() });
    el.style.color = color;
    return el;
  }

  private iconButton(cls: string, paths: string[], label: string, testId: string): HTMLButtonElement {
    return h('button', { class: cls, attrs: { type: 'button', 'aria-label': label, 'data-testid': testId } }, icon(paths));
  }

  /** In-game action buttons react on pointerdown (no click delay); keyboard users have shortcuts. */
  private actionButton(cls: string, paths: string[], label: string | null, testId: string, fn: () => void): HTMLButtonElement {
    const b = this.tapButton({ class: cls, attrs: { 'data-testid': testId } }, fn);
    b.append(icon(paths));
    if (label) b.append(h('span', { class: 'nt-act__label', text: label }));
    return b;
  }

  /** Works while another finger is on the screen. */
  private tapButton(props: { class: string; text?: string; attrs: Record<string, string> }, fn: () => void): HTMLButtonElement {
    const b = h('button', { ...props, attrs: { type: 'button', ...props.attrs } });
    this.d.on(b, 'pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      fn();
    });
    return b;
  }

  private bindFire(): void {
    const fire = this.fireBtn;
    this.d.on(fire, 'pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      if (this.firePointer !== null) return; // another finger already holds the trigger
      this.firePointer = e.pointerId;
      try {
        fire.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointers (tests) may not support capture.
      }
      fire.classList.add('is-pressed');
      this.cb.fireDown();
    });
    const up = (e: PointerEvent): void => {
      if (e.pointerId !== this.firePointer) return;
      this.firePointer = null;
      fire.classList.remove('is-pressed');
      this.cb.fireUp();
    };
    this.d.on(fire, 'pointerup', up);
    this.d.on(fire, 'pointercancel', up);
    this.d.on(fire, 'lostpointercapture', up);
  }
}
