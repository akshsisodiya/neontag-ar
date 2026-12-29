import { motionRefused } from '../logic';
import type { Services } from '../app/services';

/** After a report the room gets this long to show it. */
const REPORT_MS = 2500;

/**
 * Tells the room in the lobby whether this phone will share its movement (`ready` with `motion`), so that the others know whom they have to
 * confirm by tap. No movement is sent here. The sensors run only in a public place and only after a yes. Counterpart of probeMotion() and
 * reportMotion() in the web page's LobbyScreen.
 */
export class LobbyMovement {
  /** Allowed and the sensors deliver; null = not known yet. Once seen, they count as working. */
  works: boolean | null = null;
  private answer: string | null = null;
  private reportedAt = -Infinity;
  /** A Ready tap whose snapshot may still be on the way: a report must not undo it. */
  private readyTap: { ready: boolean; until: number } | null = null;

  constructor(private readonly services: Pick<Services, 'motion' | 'settings' | 'store' | 'conn'>) {}

  /** Call it a few times per second. True: `works` has changed. */
  tick(): boolean {
    const before = this.works;
    this.look();
    this.report();
    return this.works !== before;
  }

  /** The Ready button. False: not connected. */
  sendReady(ready: boolean): boolean {
    this.look();
    const sent = this.send(ready);
    if (sent) this.readyTap = { ready, until: Date.now() + REPORT_MS };
    return sent;
  }

  /** The lobby is left. A match starts the sensors again. */
  release(): void {
    this.services.motion.stop();
  }

  private look(): void {
    const { motion, store } = this.services;
    const answer = store.room?.settings.place === 'public' ? motion.permission : null;
    if (answer !== this.answer) this.works = null;
    this.answer = answer;
    if (answer === null || motionRefused(this.services)) {
      motion.stop();
      if (answer === 'denied') this.works = false;
      return;
    }
    motion.start();
    const { state } = motion;
    if (state === 'active') this.works = true;
    else if (state === 'unavailable' && this.works === null) this.works = false;
  }

  private report(): void {
    const { store } = this.services;
    const me = store.me();
    if (!me || store.room?.phase !== 'lobby' || this.works === null) return;
    if ((me.motion === 'ok') === this.works || Date.now() - this.reportedAt < REPORT_MS) return;
    this.send(this.readyTap && Date.now() < this.readyTap.until ? this.readyTap.ready : me.ready);
  }

  private send(ready: boolean): boolean {
    const { conn, store } = this.services;
    const told = this.works !== null && store.room?.phase === 'lobby';
    if (!conn.send(told ? { t: 'ready', ready, motion: this.works === true } : { t: 'ready', ready })) return false;
    if (told) this.reportedAt = Date.now();
    return true;
  }
}
