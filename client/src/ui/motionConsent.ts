// Asking for the motion sensors (SPEC §7.2, ADR-0044). iPhones ask only inside a tap, so every caller calls askMotion() as the first
// statement of a click handler. A refusal is remembered on this phone: afterwards only a tap that is about motion asks again.

import type { AppContext } from '../types';

/** Why we ask and where the data goes. Shown before the phone's own question appears. */
export const MOTION_WHY = 'Others recognise you by how your phone moves. This goes only to the players in this room, only during a match, and is never stored.';

type Ctx = Pick<AppContext, 'motion' | 'settings' | 'saveSettings'>;

/**
 * The player said no. Some browsers deliver the sensors all the same (MotionSensor), so whoever shares movement has to ask here and
 * not only look whether data flows.
 */
export function motionRefused(ctx: Pick<AppContext, 'motion' | 'settings'>): boolean {
  const { permission, askedByGame } = ctx.motion;
  // Not asked yet is a no as well: these sensors deliver before anybody has said yes.
  if (askedByGame) return permission !== 'granted' || ctx.settings.motionRefused;
  if (permission === 'denied') return true;
  return ctx.settings.motionRefused && permission !== 'granted' && permission !== 'not_needed';
}

/** The phone would show its question at the next tap, unless the player has refused before. */
export function willAskMotion(ctx: Ctx): boolean {
  return ctx.motion.needsGesture && !ctx.settings.motionRefused;
}

/** `explicit`: the tap is about motion itself ("Allow", Practice), so ask although the player refused before. */
export function askMotion(ctx: Ctx, explicit = false): Promise<void> {
  if (!explicit && !willAskMotion(ctx)) return Promise.resolve();
  // Nothing may come before this call (transient activation).
  return ctx.motion.request().then(
    () => {
      const answer = ctx.motion.permission;
      if (answer !== 'granted' && answer !== 'denied') return;
      const refused = answer === 'denied';
      if (ctx.settings.motionRefused !== refused) ctx.saveSettings({ motionRefused: refused });
    },
    () => undefined,
  );
}
