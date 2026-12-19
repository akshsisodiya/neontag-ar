// Local weapon state machine (SPEC §7.3), pure and clock-injected (every method takes `now`, ms).
//
// - Ammo is kept per weapon (switching keeps each magazine's count).
// - Fire interval: like the server's rate check, the interval of the weapon being fired is measured from the
//   previous shot of ANY weapon (the server would silently drop an earlier shot).
// - Automatic weapons fire while the trigger is held; semi-automatic ones fire once per press. A press that
//   arrives shortly before the weapon is ready is buffered and fires as soon as it is.
// - Reload: manual, or automatic when trying to fire an empty magazine. Switching cancels a reload.
// - No firing while dead, reloading, switching or while the trigger is disabled (countdown, connection lost).
//
// Methods return the events that happened so the caller can drive effects / sounds / network.

import { WEAPON_IDS, WEAPON_SWITCH_MS, WEAPONS } from '../../../shared/constants';
import type { WeaponDef, WeaponId } from '../../../shared/constants';

export type WeaponEvent =
  /** A shot was fired (`ammo` = rounds left in the magazine afterwards). */
  | { type: 'shot'; weapon: WeaponId; ammo: number }
  /** Tried to fire an empty magazine (dry click; an automatic reload starts right after). */
  | { type: 'empty'; weapon: WeaponId }
  | { type: 'reload_start'; weapon: WeaponId; durationMs: number }
  | { type: 'reload_done'; weapon: WeaponId }
  | { type: 'reload_cancel'; weapon: WeaponId }
  | { type: 'switch_start'; from: WeaponId; to: WeaponId; durationMs: number }
  | { type: 'switch_done'; weapon: WeaponId };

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
  private readonly mags = new Map<WeaponId, number>();
  private current: WeaponId;
  private isAlive = true;
  private triggerEnabled = true;
  private held = false;
  /** The current press may still fire (semi-automatic: cleared once it fired or was dropped). */
  private pressLive = false;
  /** Effective time of the last shot (any weapon). */
  private lastShotAt = Number.NEGATIVE_INFINITY;
  /** The last shot belonged to the current uninterrupted automatic burst. */
  private bursting = false;
  private reloading: Timed<WeaponId> | null = null;
  private switching: Timed<{ from: WeaponId; to: WeaponId }> | null = null;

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
  get weapon(): WeaponId {
    return this.current;
  }

  get def(): WeaponDef {
    return this.defs[this.current];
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

  /** Rounds left in a weapon's magazine (default: the selected weapon). */
  ammo(weapon: WeaponId = this.current): number {
    return this.mags.get(weapon) ?? 0;
  }

  magazine(weapon: WeaponId = this.current): number {
    return this.defs[weapon].magazine;
  }

  /** The weapon the next switch selects. */
  nextWeapon(): WeaponId {
    const i = this.order.indexOf(this.current);
    return this.order[(i + 1) % this.order.length];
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

  /** Advances timers and continues automatic fire / buffered presses. Call every frame. */
  update(now: number): WeaponEvent[] {
    const events = this.advance(now);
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
  switchTo(weapon: WeaponId | undefined, now: number): WeaponEvent[] {
    const events = this.advance(now);
    if (!this.isAlive) return events;
    const to = weapon ?? this.nextWeapon();
    if (!this.order.includes(to) || to === this.current) return events;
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
    return events;
  }

  /** Death cancels everything and releases the trigger; respawn refills every magazine. */
  setAlive(alive: boolean, now: number): WeaponEvent[] {
    const events = this.advance(now);
    if (alive === this.isAlive) return events;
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

  /** Fills every magazine and clears reload / switch timers (respawn, new match). */
  refill(): void {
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
      this.mags.set(w, this.defs[w].magazine);
      this.reloading = null;
      events.push({ type: 'reload_done', weapon: w });
    }
    return events;
  }

  private startReload(now: number, events: WeaponEvent[]): boolean {
    if (!this.isAlive || this.reloading || this.isSwitching(now)) return false;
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
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
