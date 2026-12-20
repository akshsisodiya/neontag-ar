// Local weapon state machine (SPEC §7.3), pure and clock-injected (every method takes `now`, ms).
//
// - Ammo is kept per weapon (switching keeps each magazine's count).
// - Fire interval: like the server's rate check, the interval of the weapon being fired is measured from the
//   previous shot of ANY weapon (the server would silently drop an earlier shot).
// - Automatic weapons fire while the trigger is held; semi-automatic ones fire once per press. A press that
//   arrives shortly before the weapon is ready is buffered and fires as soon as it is.
// - Reload: manual, or automatic when trying to fire an empty magazine. Switching cancels a reload.
// - No firing while dead, reloading, switching or while the trigger is disabled (countdown, connection lost).
// - Bonus weapon (ADR-0034, grantSpecial): joins the cycle in front of the regular weapons for a limited time /
//   number of charges, no reload. It is selected at once when the trigger is up, else on the next release (a held
//   trigger is never interrupted); a reload in progress is cancelled. When it expires, runs out of charges or is
//   taken away (endSpecial, death, a new match) the remembered regular weapon comes back.
//
// Methods return the events that happened so the caller can drive effects / sounds / network.

import { BONUS_WEAPONS, WEAPON_IDS, WEAPON_SWITCH_MS, WEAPONS } from '../../../shared/constants';
import type { AnyWeaponDef, AnyWeaponId, BonusWeaponId, WeaponDef, WeaponId } from '../../../shared/constants';
import { isBonusWeaponId } from '../../../shared/rules';

export type WeaponEvent =
  /** A shot was fired (`ammo` = rounds left in the magazine afterwards). */
  | { type: 'shot'; weapon: AnyWeaponId; ammo: number }
  /** Tried to fire an empty magazine (dry click; an automatic reload starts right after). */
  | { type: 'empty'; weapon: AnyWeaponId }
  | { type: 'reload_start'; weapon: AnyWeaponId; durationMs: number }
  | { type: 'reload_done'; weapon: AnyWeaponId }
  | { type: 'reload_cancel'; weapon: AnyWeaponId }
  | { type: 'switch_start'; from: AnyWeaponId; to: AnyWeaponId; durationMs: number }
  | { type: 'switch_done'; weapon: AnyWeaponId }
  /** The bonus weapon is gone (expired, last charge used, or taken away). */
  | { type: 'special_end'; weapon: BonusWeaponId };

/** The bonus weapon currently held (times in the WeaponState clock). */
export interface SpecialInfo {
  weapon: BonusWeaponId;
  /** Expiry (WeaponState clock, ms). */
  until: number;
  /** When it was granted (for the time bar). */
  since: number;
  /** Regular weapon to return to. */
  prev: WeaponId;
  /** Waiting for the trigger to be released before switching to it. */
  deferred: boolean;
}

export interface WeaponStateOptions {
  weapon?: WeaponId;
  defs?: Readonly<Record<WeaponId, WeaponDef>>;
  /** Cycle order used by switchTo() without an explicit weapon. */
  order?: readonly WeaponId[];
  switchMs?: number;
}

/** A semi-automatic press this close (ms) to the weapon being ready is kept and fired when it is. */
export const PRESS_BUFFER_MS = 120;
/**
 * Continuous automatic fire may run this much (ms) behind its ideal schedule and catch up, so frame
 * quantisation does not lower the fire rate (capped at 30 % of the interval). The schedule never runs ahead of
 * one shot per fireIntervalMs, so the server's shot token bucket (ADR-0019) accepts every shot.
 */
const MAX_CATCHUP_MS = 30;

interface Timed<T> {
  start: number;
  end: number;
  data: T;
}

export class WeaponState {
  private readonly defs: Readonly<Record<WeaponId, WeaponDef>>;
  private readonly order: readonly WeaponId[];
  private readonly switchMs: number;
  private readonly mags = new Map<AnyWeaponId, number>();
  private current: AnyWeaponId;
  private special: SpecialInfo | null = null;
  /** Weapon order while a bonus weapon is held ([bonus, ...order]); rebuilt only on grant. */
  private specialOrder: AnyWeaponId[] = [];
  private isAlive = true;
  private triggerEnabled = true;
  private held = false;
  /** The current press may still fire (semi-automatic: cleared once it fired or was dropped). */
  private pressLive = false;
  /** Effective time of the last shot (any weapon). */
  private lastShotAt = Number.NEGATIVE_INFINITY;
  /** The last shot belonged to the current uninterrupted automatic burst. */
  private bursting = false;
  private reloading: Timed<AnyWeaponId> | null = null;
  private switching: Timed<{ from: AnyWeaponId; to: AnyWeaponId }> | null = null;

  constructor(opts: WeaponStateOptions = {}) {
    this.defs = opts.defs ?? WEAPONS;
    this.order = opts.order && opts.order.length > 0 ? opts.order : WEAPON_IDS;
    this.switchMs = opts.switchMs ?? WEAPON_SWITCH_MS;
    this.current = opts.weapon && this.order.includes(opts.weapon) ? opts.weapon : this.order[0];
    this.refill();
  }

  // ---------------------------------------------------------------------------------------------------------
  // Queries
  // ---------------------------------------------------------------------------------------------------------

  /** The selected weapon (during a switch: the weapon being switched to). */
  get weapon(): AnyWeaponId {
    return this.current;
  }

  get def(): AnyWeaponDef {
    return this.defOf(this.current);
  }

  /** The bonus weapon held, or null. */
  get specialWeapon(): Readonly<SpecialInfo> | null {
    return this.special;
  }

  /** Cycle order right now (the bonus weapon first while held). */
  get cycle(): readonly AnyWeaponId[] {
    return this.special ? this.specialOrder : this.order;
  }

  get alive(): boolean {
    return this.isAlive;
  }

  get enabled(): boolean {
    return this.triggerEnabled;
  }

  get triggerHeld(): boolean {
    return this.held;
  }

  /** Rounds left in a weapon's magazine (default: the selected weapon). Bonus weapon: charges left. */
  ammo(weapon: AnyWeaponId = this.current): number {
    return this.mags.get(weapon) ?? 0;
  }

  magazine(weapon: AnyWeaponId = this.current): number {
    return this.defOf(weapon).magazine;
  }

  /** The weapon the next switch selects. */
  nextWeapon(): AnyWeaponId {
    const order = this.cycle;
    const i = order.indexOf(this.current);
    return order[(i + 1) % order.length];
  }

  isReloading(now: number): boolean {
    return this.reloading !== null && now < this.reloading.end;
  }

  isSwitching(now: number): boolean {
    return this.switching !== null && now < this.switching.end;
  }

  /** Reload progress 0..1, or null when not reloading. */
  reloadProgress(now: number): number | null {
    const r = this.reloading;
    if (!r || now >= r.end) return null;
    return clamp01((now - r.start) / (r.end - r.start));
  }

  /** Remaining reload time in ms (0 when not reloading). */
  reloadRemaining(now: number): number {
    const r = this.reloading;
    return r && now < r.end ? r.end - now : 0;
  }

  /** Switch progress 0..1, or null when not switching. */
  switchProgress(now: number): number | null {
    const s = this.switching;
    if (!s || now >= s.end) return null;
    return clamp01((now - s.start) / (s.end - s.start));
  }

  /** True if a shot could be fired right now (ignoring the trigger). */
  canFire(now: number): boolean {
    return (
      this.isAlive &&
      this.triggerEnabled &&
      !this.isReloading(now) &&
      !this.isSwitching(now) &&
      this.ammo() > 0 &&
      now >= this.readyAt()
    );
  }

  /** Time at which the selected weapon may fire again (rate limit only). */
  readyAt(): number {
    return this.lastShotAt + this.def.fireIntervalMs;
  }

  // ---------------------------------------------------------------------------------------------------------
  // Commands
  // ---------------------------------------------------------------------------------------------------------

  /** Trigger pressed: fires immediately when possible (or buffers / dry-clicks / auto-reloads). */
  pressTrigger(now: number): WeaponEvent[] {
    const events = this.advance(now);
    this.held = true;
    this.pressLive = true;
    this.bursting = false;
    this.tryFire(now, true, events);
    return events;
  }

  releaseTrigger(): void {
    this.held = false;
    // A buffered semi-automatic press still fires after release (a quick tap must not be lost).
    if (this.def.automatic) this.pressLive = false;
    this.bursting = false;
  }

  /**
   * Grants a bonus weapon with `charges` shots until `until` (this clock). Selected at once when the trigger is up,
   * else on the next release; a second grant of the same weapon refreshes charges and time.
   */
  grantSpecial(weapon: BonusWeaponId, charges: number, until: number, now: number): WeaponEvent[] {
    const events = this.advance(now);
    if (!this.isAlive || !isBonusWeaponId(weapon) || !(charges > 0) || !(until > now)) return events;
    const sp = this.special;
    if (sp && sp.weapon === weapon) {
      sp.until = until;
      sp.since = now;
      this.mags.set(weapon, Math.round(charges));
      return events;
    }
    if (sp) this.dropSpecial(now, events, false);
    const prev = isBonusWeaponId(this.current) ? this.order[0] : (this.current as WeaponId);
    this.special = { weapon, until, since: now, prev, deferred: false };
    this.specialOrder = [weapon, ...this.order];
    this.mags.set(weapon, Math.round(charges));
    if (this.held) this.special.deferred = true;
    else this.selectSpecial(now, events);
    return events;
  }

  /** Takes the bonus weapon away (expired, server said so); switches back to the remembered weapon. */
  endSpecial(now: number): WeaponEvent[] {
    const events = this.advance(now);
    if (this.special) this.dropSpecial(now, events, true);
    return events;
  }

  /** Advances timers and continues automatic fire / buffered presses. Call every frame. */
  update(now: number): WeaponEvent[] {
    const events = this.advance(now);
    const sp = this.special;
    if (sp) {
      if (now >= sp.until) this.dropSpecial(now, events, true);
      else if (sp.deferred && !this.held && this.isAlive) this.selectSpecial(now, events);
    }
    if (this.def.automatic) {
      if (this.held) this.tryFire(now, false, events);
    } else if (this.pressLive) {
      this.tryFire(now, false, events);
    }
    return events;
  }

  /** Manual reload. No-op when the magazine is full, already reloading, switching or dead. */
  reload(now: number): WeaponEvent[] {
    const events = this.advance(now);
    this.startReload(now, events);
    return events;
  }

  /** Switches to `weapon` (default: the next one in the cycle). Cancels a reload in progress. */
  switchTo(weapon: AnyWeaponId | undefined, now: number): WeaponEvent[] {
    const events = this.advance(now);
    if (!this.isAlive) return events;
    const to = weapon ?? this.nextWeapon();
    if (!this.cycle.includes(to) || to === this.current) return events;
    if (this.special && to === this.special.weapon) this.special.deferred = false;
    this.beginSwitch(to, now, events);
    return events;
  }

  private beginSwitch(to: AnyWeaponId, now: number, events: WeaponEvent[]): void {
    if (this.reloading) {
      events.push({ type: 'reload_cancel', weapon: this.reloading.data });
      this.reloading = null;
    }
    const from = this.current;
    this.current = to;
    this.switching = { start: now, end: now + this.switchMs, data: { from, to } };
    this.pressLive = false;
    this.bursting = false;
    events.push({ type: 'switch_start', from, to, durationMs: this.switchMs });
  }

  private selectSpecial(now: number, events: WeaponEvent[]): void {
    const sp = this.special;
    if (!sp) return;
    sp.deferred = false;
    if (this.current !== sp.weapon) this.beginSwitch(sp.weapon, now, events);
  }

  /** Forgets the bonus weapon; `animate` = switch back with the usual animation (else instantly, e.g. on death). */
  private dropSpecial(now: number, events: WeaponEvent[], animate: boolean): void {
    const sp = this.special;
    if (!sp) return;
    this.special = null;
    this.mags.delete(sp.weapon);
    events.push({ type: 'special_end', weapon: sp.weapon });
    if (this.current !== sp.weapon) return;
    if (animate && this.isAlive) {
      this.beginSwitch(sp.prev, now, events);
    } else {
      this.current = sp.prev;
      this.switching = null;
      this.pressLive = false;
      this.bursting = false;
    }
  }

  /** Death cancels everything and releases the trigger; respawn refills every magazine. */
  setAlive(alive: boolean, now: number): WeaponEvent[] {
    const events = this.advance(now);
    if (alive === this.isAlive) return events;
    if (!alive && this.special) this.dropSpecial(now, events, false);
    this.isAlive = alive;
    this.held = false;
    this.pressLive = false;
    this.bursting = false;
    if (!alive) {
      if (this.reloading) events.push({ type: 'reload_cancel', weapon: this.reloading.data });
      this.reloading = null;
      this.switching = null;
    } else {
      this.refill();
    }
    return events;
  }

  /** Enables / disables shooting (countdown, match over, connection lost). Held state is kept. */
  setEnabled(enabled: boolean): void {
    this.triggerEnabled = enabled;
    if (!enabled) this.bursting = false;
  }

  /** Fills every magazine and clears reload / switch timers (respawn, new match). A bonus weapon is dropped. */
  refill(): void {
    const sp = this.special;
    if (sp) {
      this.special = null;
      this.mags.delete(sp.weapon);
      if (this.current === sp.weapon) this.current = sp.prev;
    }
    for (const id of this.order) this.mags.set(id, this.defs[id].magazine);
    this.reloading = null;
    this.switching = null;
  }

  // ---------------------------------------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------------------------------------

  /** Completes timers that ended by `now`. */
  private advance(now: number): WeaponEvent[] {
    const events: WeaponEvent[] = [];
    if (this.switching && now >= this.switching.end) {
      events.push({ type: 'switch_done', weapon: this.switching.data.to });
      this.switching = null;
    }
    if (this.reloading && now >= this.reloading.end) {
      const w = this.reloading.data;
      this.mags.set(w, this.defOf(w).magazine);
      this.reloading = null;
      events.push({ type: 'reload_done', weapon: w });
    }
    return events;
  }

  private defOf(id: AnyWeaponId): AnyWeaponDef {
    return isBonusWeaponId(id) ? BONUS_WEAPONS[id] : this.defs[id];
  }

  private startReload(now: number, events: WeaponEvent[]): boolean {
    // Bonus weapons never reload (their charges are all there is).
    if (!this.isAlive || this.reloading || this.isSwitching(now) || isBonusWeaponId(this.current)) return false;
    const def = this.def;
    if (this.ammo() >= def.magazine) return false;
    this.reloading = { start: now, end: now + def.reloadMs, data: this.current };
    this.pressLive = false;
    this.bursting = false;
    events.push({ type: 'reload_start', weapon: this.current, durationMs: def.reloadMs });
    return true;
  }

  /** One firing attempt for the current press / hold. `fresh` = called from pressTrigger(). */
  private tryFire(now: number, fresh: boolean, events: WeaponEvent[]): void {
    const def = this.def;
    if (!this.isAlive || !this.triggerEnabled) {
      // Presses while shooting is not allowed are dropped (automatics resume if still held when re-enabled).
      if (!def.automatic) this.pressLive = false;
      return;
    }
    if (this.isSwitching(now) || this.isReloading(now)) {
      // A press during a switch / reload does nothing (automatic weapons resume once ready while held).
      if (!def.automatic) this.pressLive = false;
      return;
    }
    if (this.ammo() <= 0) {
      // Dry fire: click once per press (or once per hold for automatics), then reload automatically.
      if (fresh || def.automatic) {
        events.push({ type: 'empty', weapon: this.current });
        this.startReload(now, events);
      }
      this.pressLive = false;
      return;
    }
    const due = this.readyAt();
    if (now < due) {
      // Semi-automatic: keep a press that arrives just before the weapon is ready; drop earlier ones.
      if (!def.automatic && fresh && due - now > PRESS_BUFFER_MS) this.pressLive = false;
      return;
    }
    const continuing = def.automatic && !fresh && this.bursting;
    const catchup = Math.min(MAX_CATCHUP_MS, def.fireIntervalMs * 0.3);
    this.lastShotAt = continuing ? Math.max(due, now - catchup) : now;
    this.bursting = def.automatic;
    const left = this.ammo() - 1;
    this.mags.set(this.current, left);
    if (!def.automatic) this.pressLive = false;
    events.push({ type: 'shot', weapon: this.current, ammo: left });
    // The last charge of a bonus weapon: it is gone, back to the regular weapon.
    if (left <= 0 && this.special && this.current === this.special.weapon) this.dropSpecial(now, events, true);
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
