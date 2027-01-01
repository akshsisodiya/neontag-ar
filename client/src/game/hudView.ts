// What the HUD shows, as plain data (SPEC §7.3): the game fills it in, the web page (Hud.ts) and the native app draw it.

import type { AnyWeaponId, BonusWeaponId, TeamId } from '../../../shared/constants';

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
  /** The button beside the crosshair that corrects a name, and its list. Null / absent = not shown. */
  who?: WhoView | null;
  /** A short hint for the player, else null. */
  hint?: MatchHint | null;
  /** @deprecated FIRE answers no question any more: these three are never set. They go with the boxes that show them. */
  confirmName?: string | null;
  /** @deprecated */
  confirmReady?: boolean;
  /** @deprecated */
  undoName?: string | null;
}

/** Which button the person under the crosshair gets (MatchEngine.pressWho, pickWho, closeWho). */
export interface WhoView {
  /** 'who' = WHO?, 'not' = NOT <name>. */
  kind: 'who' | 'not';
  /** 'not': the name to take away. 'who': the guess ("Anna?"), or null when nobody comes into question. */
  name: string | null;
  /** The list is open: every player to choose from, the likeliest first. Null = closed. */
  choices: WhoChoice[] | null;
}

export interface WhoChoice {
  playerId: string;
  name: string;
  color: string;
}

/**
 * 'looks_different': the person under the crosshair looks different from every scan, WHO? names them (once per match).
 * 'nobody_found': several shots in a row at nobody: step closer, or find more light.
 */
export type MatchHint = 'looks_different' | 'nobody_found';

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

/** "−20", "◇20" (all absorbed by a bonus shield) or "−12 ◇20". */
export function hitAmountText(amount: number, shielded: number): string {
  const a = Math.round(amount);
  const s = Math.round(shielded);
  if (s > 0 && a <= 0) return `◇${s}`;
  if (s > 0) return `−${a} ◇${s}`;
  return `−${a}`;
}
