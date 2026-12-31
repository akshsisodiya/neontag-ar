// All sounds of the game. The web page makes them while playing (Sfx.ts); the native app plays files made from the same recipes
// (scripts/render-sounds.mjs).

import type { SfxName } from '../types';

export const SFX_NAMES: readonly SfxName[] = [
  'shot_blaster',
  'shot_rifle',
  'shot_rail',
  'remote_shot',
  'hit',
  'headshot',
  'kill',
  'blocked',
  'hurt',
  'death',
  'respawn',
  'reload',
  'empty',
  'switch',
  'countdown',
  'go',
  'victory',
  'defeat',
  'ui_tap',
  'ui_join',
  'scan_done',
  'shot_nova',
  'bonus_spawn',
  'bonus_claim',
  'bonus_fizzle',
  'shield_up',
  'shield_hit',
  'shield_break',
  'heal',
  'reward_end',
];
