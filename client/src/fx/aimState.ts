// What the crosshair says: colour and caption per state, and how far a shot opens it. Shared by the canvas renderer (crosshair.ts) and
// the native app.

import type { AnyWeaponId } from '../../../shared/constants';
import type { CrosshairState, TargetLabel } from '../types';
import { ACCENT, OK, TEXT, TEXT_2, TEXT_3, WARN } from './palette';

/** State colours (Graphite): the lock ring is the one accent; allies OK green; the bonus target sand. */
export const CROSSHAIR_COLORS: Record<CrosshairState, string> = {
  idle: TEXT,
  enemy: ACCENT,
  ally: OK,
  unknown: TEXT_3,
  /** Public place, a person without a name: a hollow ring instead of the cross. */
  unnamed: TEXT_2,
  /** Shields have one colour (ShieldShell); blue would read as team colour B. The arms turn teal too, unlike the lock. */
  blocked: ACCENT,
  /** The local player's bonus target (ADR-0034): sand. */
  bonus: WARN,
};

/** Kick of the crosshair per shot. */
export const SPREAD_KICK: Record<AnyWeaponId, number> = { blaster: 9, rifle: 5.5, rail: 16, nova: 14 };

/** Label text under the crosshair for a state (and the aimed target's label). */
export function crosshairCaption(state: CrosshairState, label: TargetLabel | null): string {
  switch (state) {
    case 'enemy':
      if (!label) return 'LOCKED';
      return label.sure === false ? `${label.name.toUpperCase()}?` : `LOCKED · ${label.name.toUpperCase()}`;
    case 'ally':
      return label ? `ALLY · ${label.name.toUpperCase()}` : 'ALLY';
    case 'unknown':
      return 'UNIDENTIFIED';
    case 'unnamed':
      // Nothing is said about strangers; WHO? is a button of the HUD.
      return '';
    case 'bonus':
      // BonusRenderer draws the tag beside its ring, clear of the crystal.
      return '';
    case 'blocked':
      if (label && !label.alive) return 'DOWN';
      return label && label.protected ? 'SHIELDED' : 'BLOCKED';
    default:
      return '';
  }
}
