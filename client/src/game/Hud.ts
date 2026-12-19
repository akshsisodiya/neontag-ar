// DOM HUD of the game screen (SPEC §1.4, §7.3): own health, weapon + ammo + reload progress, FIRE / RELOAD /
// SWITCH / SCOPE controls, K/D, match timer, team scores, kill feed, "Hit by X −N" notices, ping, connection
// banner, countdown, death overlay, spawn-protection tag and the practice header.
//
// The controller pushes a HudView at ≤ 10 Hz (and right after important events); every field is diffed so
// the DOM is only touched when something changed. Transient rows (kill feed, notices) expire in tick().

import { TEAM_COLORS, TEAM_NAMES, WEAPONS } from '../../../shared/constants';
import type { TeamId, WeaponId } from '../../../shared/constants';
import { Disposer, h, setHidden, setText, toggleClass } from './dom';
import { formatAccuracy, formatClock, formatPing, healthLevel, pingLevel, weaponName, weaponShortName } from './hudFormat';

export type FireState = 'ready' | 'reloading' | 'switching' | 'locked' | 'dead';

export interface HudView {
  health: number;
  maxHealth: number;
  alive: boolean;
  /** Remaining spawn protection (ms), 0 = none. */
  protectedMs: number;
  weapon: WeaponId;
  ammo: number;
  magazine: number;
  /** Reload in progress (`id` changes for every new reload so the progress animation restarts). */
  reload: { id: number; durationMs: number; elapsedMs: number } | null;
  nextWeapon: WeaponId;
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
  weapon: WeaponId;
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
  createdAt: number;
  updatedAt: number;
}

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

export const ICONS = {
  reload: ['M20 11a8 8 0 1 0-2.3 5.7', 'M20 4v7h-7'],
  swap: ['M4 8h13', 'M13 4l4 4-4 4', 'M20 16H7', 'M11 12l-4 4 4 4'],
  scope: ['M12 3v5', 'M12 16v5', 'M3 12h5', 'M16 12h5', 'M12 5.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13'],
  menu: ['M4 7h16', 'M4 12h16', 'M4 17h16'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  fire: ['M12 2v5', 'M12 17v5', 'M2 12h5', 'M17 12h5', 'M12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5'],
};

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
  private readonly ammoCount: HTMLElement;
  private readonly ammoMag: HTMLElement;
  private readonly ammoFill: HTMLElement;
  private readonly reloadBar: HTMLElement;
  private readonly reloadBtn: HTMLButtonElement;
  private readonly switchBtn: HTMLButtonElement;
  private readonly switchLabel: HTMLElement;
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
    this.hpBar = h('div', { class: 'nt-hpbar', attrs: { role: 'meter', 'aria-label': 'Health', 'aria-valuemin': '0' } }, this.hpFill);
    this.shieldTag = h('span', { class: 'nt-shield-tag', text: 'SHIELD', hidden: true });
    this.kills = h('b', { text: '0' });
    this.deaths = h('b', { text: '0' });
    this.kd = h('div', { class: 'nt-kd' }, 'K ', this.kills, '  D ', this.deaths);
    const vitals = h(
      'div',
      { class: 'nt-vitals nt-panel', attrs: { 'data-testid': 'hud-vitals' } },
      h('div', { class: 'nt-vitals__row' }, h('span', { class: 'nt-vitals__label', text: 'HP' }), this.hpValue, this.shieldTag),
      this.hpBar,
      this.kd,
    );

    this.pracHits = h('b', { text: '0' });
    this.pracKills = h('b', { text: '0' });
    this.pracAcc = h('b', { text: '0%' });
    const practice = h(
      'div',
      { class: 'nt-practice nt-panel', attrs: { 'data-testid': 'hud-practice' } },
      h('div', { class: 'nt-practice__title', text: 'PRACTICE' }),
      h('div', { class: 'nt-practice__stats' }, 'HITS ', this.pracHits, '  KILLS ', this.pracKills, '  ACC ', this.pracAcc),
    );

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
    this.weaponNameEl = h('div', { class: 'nt-weapon__name', text: weaponName('blaster') });
    this.ammoCount = h('span', { class: 'nt-weapon__count', text: '0' });
    this.ammoMag = h('span', { class: 'nt-weapon__mag', text: '/0' });
    this.ammoFill = h('div', { class: 'nt-weapon__fill' });
    this.reloadBar = h('div', { class: 'nt-weapon__reload' });
    this.weaponBox = h(
      'div',
      { class: 'nt-weapon nt-panel', attrs: { 'data-testid': 'hud-weapon' } },
      this.weaponNameEl,
      h('div', { class: 'nt-weapon__ammo' }, this.ammoCount, this.ammoMag),
      h('div', { class: 'nt-weapon__bar' }, this.ammoFill, this.reloadBar),
    );

    this.reloadBtn = this.actionButton('nt-act nt-act--reload', ICONS.reload, 'RELOAD', 'hud-reload', () => cb.reload());
    this.switchLabel = h('span', { class: 'nt-act__label', text: 'RIFLE' });
    this.switchBtn = this.actionButton('nt-act nt-act--switch', ICONS.swap, null, 'hud-switch', () => cb.switchWeapon());
    this.switchBtn.append(this.switchLabel);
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

    const left = h('div', { class: 'nt-bottom__left' }, this.weaponBox, h('div', { class: 'nt-actions' }, this.reloadBtn, this.switchBtn));
    const rightCluster = h('div', { class: 'nt-bottom__right' }, this.scopeBtn, this.fireBtn);
    const bottom = h('div', { class: 'nt-bottom' }, left, rightCluster);

    // --- Centre overlays ---------------------------------------------------------------------------------
    this.countdownNum = h('div', { class: 'nt-countdown__num', text: '3' });
    this.countdownSub = h('div', { class: 'nt-countdown__sub', text: 'GET READY' });
    this.countdown = h('div', { class: 'nt-countdown', hidden: true, attrs: { 'data-testid': 'hud-countdown' } }, this.countdownNum, this.countdownSub);
    this.centerMsg = h('div', { class: 'nt-center-msg', hidden: true, attrs: { 'data-testid': 'hud-center-msg' } });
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
      this.notices,
      this.countdown,
      this.centerMsg,
      this.death,
      bottom,
    );
  }

  // ---------------------------------------------------------------------------------------------------------
  // Updates
  // ---------------------------------------------------------------------------------------------------------

  update(v: HudView): void {
    const accent = WEAPONS[v.weapon]?.accent ?? '#00E5FF';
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

    // Practice header.
    if (v.practice && this.changed('prac', `${v.practice.shots}/${v.practice.hits}/${v.practice.kills}`)) {
      setText(this.pracHits, String(v.practice.hits));
      setText(this.pracKills, String(v.practice.kills));
      setText(this.pracAcc, formatAccuracy(v.practice.shots, v.practice.hits));
    }

    // Timer + team scores.
    const timerText = v.timerMs === null ? '' : formatClock(v.timerMs);
    if (this.changed('timer', timerText)) {
      setHidden(this.timer, v.timerMs === null);
      setText(this.timer, timerText);
    }
    toggleClass(this.timer, 'is-urgent', v.timerMs !== null && v.timerMs <= 30_000);
    const teamsKey = v.teamScores ? `${v.teamScores[0]}:${v.teamScores[1]}:${v.myTeam}` : '';
    if (this.changed('teams', teamsKey)) {
      setHidden(this.teams, !v.teamScores);
      if (v.teamScores) {
        setText(this.teamScoreEls[0], String(v.teamScores[0]));
        setText(this.teamScoreEls[1], String(v.teamScores[1]));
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

    // Weapon panel.
    if (this.changed('weapon', v.weapon)) setText(this.weaponNameEl, weaponName(v.weapon));
    if (this.changed('ammo', `${v.ammo}/${v.magazine}`)) {
      setText(this.ammoCount, String(v.ammo));
      setText(this.ammoMag, `/${v.magazine}`);
      const f = v.magazine > 0 ? v.ammo / v.magazine : 0;
      this.ammoFill.style.transform = `scaleX(${f.toFixed(3)})`;
      toggleClass(this.weaponBox, 'is-low', v.ammo <= Math.max(1, Math.floor(v.magazine * 0.25)));
      toggleClass(this.weaponBox, 'is-empty', v.ammo === 0);
    }
    this.updateReload(v.reload);
    if (this.changed('next', v.nextWeapon)) setText(this.switchLabel, weaponShortName(v.nextWeapon));
    const scoped = v.zoom > 1.001;
    if (this.changed('scope', `${scoped}/${v.scopeZoom}`)) {
      toggleClass(this.scopeBtn, 'is-active', scoped);
      setText(this.scopeLabel, scoped ? '×1' : `×${v.scopeZoom}`);
      this.scopeBtn.setAttribute('aria-pressed', String(scoped));
    }

    // FIRE button.
    if (this.changed('fire', v.fireState)) {
      this.fireBtn.dataset.state = v.fireState;
      const label =
        v.fireState === 'reloading' ? 'RELOAD' : v.fireState === 'switching' ? 'SWITCH' : v.fireState === 'dead' ? '—' : 'FIRE';
      setText(this.fireLabel, label);
      toggleClass(this.reloadBtn, 'is-disabled', v.fireState === 'dead');
      toggleClass(this.switchBtn, 'is-disabled', v.fireState === 'dead');
      toggleClass(this.scopeBtn, 'is-disabled', v.fireState === 'dead');
    }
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
        if (now - n.updatedAt < NOTICE_MS) return true;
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
      h('span', { class: 'nt-feed__weapon', text: entry.headshot ? `${weaponShortName(entry.weapon)} ◎` : weaponShortName(entry.weapon) }),
      this.coloredName(entry.victim.name, entry.victim.color),
    );
    // Newest row on top; feedRows stays oldest-first so expiry / trimming look at index 0.
    this.feed.prepend(row);
    this.feedRows.push({ el: row, expiresAt: now + KILL_FEED_MS });
    while (this.feedRows.length > KILL_FEED_MAX) this.feedRows.shift()?.el.remove();
  }

  /** "HIT BY BOB −20" (merged with the previous notice of the same shooter if recent). */
  addHitNotice(shooter: string, color: string, amount: number, now: number): void {
    const lastNotice = this.noticeRows[this.noticeRows.length - 1];
    if (lastNotice && lastNotice.shooter === shooter && now - lastNotice.updatedAt < NOTICE_MERGE_MS) {
      lastNotice.amount += amount;
      lastNotice.updatedAt = now;
      setText(lastNotice.amountEl, `−${Math.round(lastNotice.amount)}`);
      lastNotice.el.classList.remove('is-bump');
      void lastNotice.el.offsetWidth;
      lastNotice.el.classList.add('is-bump');
      return;
    }
    const amountEl = h('span', { class: 'nt-notice__amount', text: `−${Math.round(amount)}` });
    const el = h('div', { class: 'nt-notice' }, 'HIT BY ', this.coloredName(shooter, color), ' ', amountEl);
    this.notices.append(el);
    this.noticeRows.push({ el, amountEl, shooter, amount, createdAt: now, updatedAt: now });
    while (this.noticeRows.length > NOTICE_MAX) this.noticeRows.shift()?.el.remove();
  }

  /** Removes every kill-feed row and hit notice (a new match starts). */
  clearTransient(): void {
    for (const r of this.feedRows) r.el.remove();
    for (const n of this.noticeRows) n.el.remove();
    this.feedRows = [];
    this.noticeRows = [];
  }

  /** Countdown text ('3', '2', '1', 'GO') or null to hide. */
  setCountdown(text: string | null): void {
    if (text === this.countdownText) return;
    this.countdownText = text;
    setHidden(this.countdown, text === null);
    if (text === null) return;
    setText(this.countdownNum, text === 'GO' ? 'GO!' : text);
    setText(this.countdownSub, text === 'GO' ? 'FIGHT' : 'GET READY');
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
