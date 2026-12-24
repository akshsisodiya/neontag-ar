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
import type { AnyWeaponId, BonusWeaponId, TeamId, WeaponId } from '../../../shared/constants';
import { isAnyWeaponId, weaponDef } from '../../../shared/rules';
import { Disposer, h, setHidden, setText, toggleClass } from './dom';
import {
  ammoCells,
  chargePips,
  formatAccuracy,
  formatBonusPoints,
  formatPing,
  healthLevel,
  pingLevel,
  shieldText,
  specialBadge,
  timerText,
  weaponCaption,
  weaponShortName,
  weaponTitle,
} from './hudFormat';
import { WEAPON_PICTURES, weaponPictureUrl } from './weaponPictures';

export type FireState = 'ready' | 'reloading' | 'switching' | 'locked' | 'dead';

export interface HudView {
  health: number;
  maxHealth: number;
  alive: boolean;
  /** Remaining spawn protection (ms), 0 = none. */
  protectedMs: number;
  weapon: AnyWeaponId;
  ammo: number;
  magazine: number;
  /** Reload in progress (`id` changes for every new reload so the progress animation restarts). */
  reload: { id: number; durationMs: number; elapsedMs: number } | null;
  nextWeapon: AnyWeaponId;
  /** Current zoom (1 = none) and the weapon's scope zoom. */
  zoom: number;
  scopeZoom: number;
  kills: number;
  deaths: number;
  /** Match time left (ms), or null to hide the clock. */
  timerMs: number | null;
  teamScores: [number, number] | null;
  myTeam: TeamId | null;
  /** Round-trip time (ms) or null to hide the ping indicator. */
  pingMs: number | null;
  connectionLost: boolean;
  /** Practice statistics (practice mode only). */
  practice: { shots: number; hits: number; kills: number } | null;
  fireState: FireState;
  /** Bonus shield (ADR-0034): pearl overlay on the HP bar + "◇ 7s". Absent / null = none. */
  shield?: { hp: number; max: number; msLeft: number } | null;
  /** Bonus weapon held: weapon panel (selected) or a SWITCH badge (not selected). */
  special?: { weapon: BonusWeaponId; msLeft: number; totalMs: number; charges: number; maxCharges: number; selected: boolean } | null;
  /** "◆ 75" after K/D (practice: in the header), only when bonuses are on. */
  bonusPoints?: number | null;
  /** Seconds left of the local bonus target while it is off screen (timer pill suffix), else null. */
  bonusTimer?: number | null;
  /** Team points (score limit with bonuses on) shown instead of team kills. */
  teamPoints?: [number, number] | null;
  /** Public place: the person under the crosshair might be this player ("Anna?"), else null. */
  confirmName?: string | null;
  /** A press would confirm now (not while shooting): FIRE says YES. */
  confirmReady?: boolean;
  /** Public place: the aimed person has this name, and ✕ would take it back. */
  undoName?: string | null;
}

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
  /** "That is not Anna". */
  dismiss?(): void;
}

/** Practice motion-sensor chip and recenter button (ADR-0031). chip = null hides the chip. */
export interface MotionHudView {
  chip: string | null;
  /** The chip shows a problem the player cannot fix by tapping (dimmed). */
  chipMuted: boolean;
  recenter: boolean;
}

export interface KillFeedEntry {
  killer: { name: string; color: string };
  victim: { name: string; color: string };
  weapon: AnyWeaponId;
  headshot: boolean;
  /** The local player is the killer or the victim (highlighted row). */
  involvesMe: boolean;
}

const KILL_FEED_MAX = 4;
const KILL_FEED_MS = 5000;
const NOTICE_MAX = 3;
const NOTICE_MS = 1800;
/** Hits by the same shooter within this window are merged into one notice. */
const NOTICE_MERGE_MS = 900;

interface Notice {
  el: HTMLElement;
  amountEl: HTMLElement;
  shooter: string;
  amount: number;
  /** Damage a bonus shield absorbed (shown as "◇N"). */
  shielded: number;
  createdAt: number;
  updatedAt: number;
  /** Reward confirmations stay REWARD_NOTICE_MS instead of NOTICE_MS. */
  life: number;
}

/** Reward confirmation ("◆ NOVA CANNON · 15 s · +25") in the notices slot. */
const REWARD_NOTICE_MS = 1400;

const SVG_NS = 'http://www.w3.org/2000/svg';

/** "−20", "◇20" (all absorbed by a bonus shield) or "−12 ◇20". */
export function hitAmountText(amount: number, shielded: number): string {
  const a = Math.round(amount);
  const s = Math.round(shielded);
  if (s > 0 && a <= 0) return `◇${s}`;
  if (s > 0) return `−${a} ◇${s}`;
  return `−${a}`;
}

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

export const ICONS = {
  reload: ['M19.5 12a7.5 7.5 0 1 1-2.2-5.3', 'M19.5 4.5v4h-4'],
  swap: ['M4 9h13l-3-3', 'M20 15H7l3 3'],
  scope: ['M12 2.5v4', 'M12 17.5v4', 'M2.5 12h4', 'M17.5 12h4', 'M12 4.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15'],
  menu: ['M5 7h14', 'M5 12h14', 'M5 17h14'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  fire: ['M12 1.5v5', 'M12 17.5v5', 'M1.5 12h5', 'M17.5 12h5', 'M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10'],
  /** Kill feed "A → B" (drawn in a 16×8 box, see feedArrow()). */
  arrow: ['M1 4h12', 'M10 1l3 3-3 3'],
};

/** The kill-feed arrow between killer and victim (announced as "tagged"). */
function feedArrow(): SVGSVGElement {
  const svg = icon(ICONS.arrow, 'nt-feed__arrow');
  svg.setAttribute('viewBox', '0 0 16 8');
  svg.removeAttribute('aria-hidden');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'tagged');
  return svg;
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
  private readonly ask: HTMLElement;
  private readonly askName: HTMLElement;
  private readonly askMark: HTMLElement;
  private readonly askNo: HTMLButtonElement;
  private readonly death: HTMLElement;
  private readonly deathKiller: HTMLElement;
  private readonly deathBy: HTMLElement;
  private readonly deathTimer: HTMLElement;
  private readonly deathFill: HTMLElement;

  private feedRows: Array<{ el: HTMLElement; expiresAt: number }> = [];
  private noticeRows: Notice[] = [];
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
    // "Anna?" under the crosshair, or "Anna" when only ✕ is offered (public place, ADR-0044). Not read out: it comes and goes with the aim.
    this.askName = h('span', { class: 'nt-ask__name', attrs: { 'data-testid': 'hud-ask-name' } });
    this.askMark = h('span', { text: '?' });
    this.askNo = this.iconButton('nt-ask__no', ICONS.close, 'Not this player', 'hud-ask-no');
    // On pointerdown like the other controls; it must work while another finger is on the screen.
    d.on(this.askNo, 'pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      cb.dismiss?.();
    });
    this.ask = h('div', { class: 'nt-ask', hidden: true, attrs: { 'data-testid': 'hud-ask' } }, h('span', { class: 'nt-ask__text' }, this.askName, this.askMark), this.askNo);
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
      this.ask,
      this.death,
      bottom,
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
      toggleClass(this.weaponBox, 'is-low', v.ammo <= Math.max(1, Math.floor(v.magazine * 0.25)));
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
      setText(this.scopeLabel, scoped ? '×1' : `×${v.scopeZoom}`);
      this.scopeBtn.setAttribute('aria-pressed', String(scoped));
    }

    // "Anna?": FIRE says YES once a press confirms instead of shooting.
    const yes = v.confirmReady === true;
    const ask = v.confirmName ?? '';
    const asked = ask || (v.undoName ?? '');
    if (this.changed('ask', `${ask !== ''}/${asked}`)) {
      setHidden(this.ask, asked === '');
      setText(this.askMark, ask === '' ? '' : '?');
      toggleClass(this.ask, 'is-named', ask === '');
      if (asked !== '') {
        setText(this.askName, asked);
        this.askNo.setAttribute('aria-label', `Not ${asked}`);
      }
    }

    // FIRE button.
    if (this.changed('fire', `${v.fireState}/${yes}`)) {
      toggleClass(this.fireBtn, 'is-ask', yes);
      this.fireBtn.dataset.state = v.fireState;
      const label =
        yes ? 'YES' : v.fireState === 'reloading' ? 'RELOAD' : v.fireState === 'switching' ? 'SWITCH' : v.fireState === 'dead' ? '—' : 'FIRE';
      setText(this.fireLabel, label);
      toggleClass(this.reloadBtn, 'is-disabled', v.fireState === 'dead');
      toggleClass(this.switchBtn, 'is-disabled', v.fireState === 'dead');
      toggleClass(this.scopeBtn, 'is-disabled', v.fireState === 'dead');
    }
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
    if (this.feedRows.length && this.feedRows[0].expiresAt <= now) {
      this.feedRows = this.feedRows.filter((r) => {
        if (r.expiresAt > now) return true;
        r.el.remove();
        return false;
      });
    }
    if (this.noticeRows.length) {
      this.noticeRows = this.noticeRows.filter((n) => {
        if (now - n.updatedAt < n.life) return true;
        n.el.remove();
        return false;
      });
    }
  }

  addKill(entry: KillFeedEntry, now: number): void {
    const row = h(
      'div',
      { class: `nt-feed__row${entry.involvesMe ? ' is-mine' : ''}` },
      this.coloredName(entry.killer.name, entry.killer.color),
      feedArrow(),
      this.coloredName(entry.victim.name, entry.victim.color),
      h('span', { class: 'nt-feed__weapon', text: entry.headshot ? `${weaponShortName(entry.weapon)} ◎` : weaponShortName(entry.weapon) }),
    );
    // Newest row on top; feedRows stays oldest-first so expiry / trimming look at index 0.
    this.feed.prepend(row);
    this.feedRows.push({ el: row, expiresAt: now + KILL_FEED_MS });
    while (this.feedRows.length > KILL_FEED_MAX) this.feedRows.shift()?.el.remove();
  }

  /**
   * "HIT BY BOB −20" (merged with the previous notice of the same shooter if recent). `shielded` = what a bonus
   * shield absorbed: "HIT BY BOB ◇20" (pearl) or "−12 ◇20".
   */
  addHitNotice(shooter: string, color: string, amount: number, now: number, shielded = 0): void {
    const lastNotice = this.noticeRows[this.noticeRows.length - 1];
    if (lastNotice && lastNotice.shooter === shooter && now - lastNotice.updatedAt < NOTICE_MERGE_MS) {
      lastNotice.amount += amount;
      lastNotice.shielded += shielded;
      lastNotice.updatedAt = now;
      setText(lastNotice.amountEl, hitAmountText(lastNotice.amount, lastNotice.shielded));
      toggleClass(lastNotice.el, 'is-shielded', lastNotice.shielded > 0);
      lastNotice.el.classList.remove('is-bump');
      void lastNotice.el.offsetWidth;
      lastNotice.el.classList.add('is-bump');
      return;
    }
    const amountEl = h('span', { class: 'nt-notice__amount', text: hitAmountText(amount, shielded) });
    const el = h('div', { class: `nt-notice${shielded > 0 ? ' is-shielded' : ''}` }, 'HIT BY ', this.coloredName(shooter, color), ' ', amountEl);
    this.notices.append(el);
    this.noticeRows.push({ el, amountEl, shooter, amount, shielded, createdAt: now, updatedAt: now, life: NOTICE_MS });
    while (this.noticeRows.length > NOTICE_MAX) this.noticeRows.shift()?.el.remove();
  }

  /**
   * A short confirmation in the notices slot (bonus reward, "◆ NOVA CANNON · 15 s · +25"; reward ended). Read out
   * by screen readers (the slot is aria-live). `kind` styles it (gold reward / pearl shield / muted end).
   */
  addRewardNotice(text: string, kind: 'reward' | 'shield' | 'end', now: number): void {
    const el = h('div', { class: `nt-notice nt-notice--${kind}`, text, attrs: { 'data-testid': 'hud-reward' } });
    this.notices.append(el);
    this.noticeRows.push({ el, amountEl: el, shooter: '', amount: 0, shielded: 0, createdAt: now, updatedAt: now, life: REWARD_NOTICE_MS });
    while (this.noticeRows.length > NOTICE_MAX) this.noticeRows.shift()?.el.remove();
  }

  /** Removes every kill-feed row and hit notice (a new match starts). */
  clearTransient(): void {
    for (const r of this.feedRows) r.el.remove();
    for (const n of this.noticeRows) n.el.remove();
    this.feedRows = [];
    this.noticeRows = [];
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
    const b = h('button', { class: cls, attrs: { type: 'button', 'data-testid': testId } }, icon(paths));
    if (label) b.append(h('span', { class: 'nt-act__label', text: label }));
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
