// The sounds of the shared engine on the phone: ready-made files (scripts/render-sounds.mjs) played by the native module.

import type { NeonTagSoundSpec } from '../../modules/neontag-native/src';
import { SFX_NAMES, type SfxEngineApi, type SfxName } from '../logic';

export type SoundPort = Pick<NeonTagSoundSpec, 'prepare' | 'play' | 'stopAll'>;

export class NativeSfx implements Pick<SfxEngineApi, 'play' | 'setHeartbeat'> {
  private muted = false;
  private away = false;

  constructor(private readonly native: SoundPort) {
    native.prepare([...SFX_NAMES]);
  }

  play(name: SfxName, opts?: { volume?: number }): void {
    if (this.muted || this.away) return;
    this.native.play(name, opts?.volume ?? 1);
  }

  /** The web page has a heartbeat that never ends while health is low. The app shows low health in the picture only. */
  setHeartbeat(): void {}

  setMuted(muted: boolean): void {
    if (muted && !this.muted) this.native.stopAll();
    this.muted = muted;
  }

  /** In the background nothing sounds over other apps. */
  setAway(away: boolean): void {
    if (away && !this.away) this.native.stopAll();
    this.away = away;
  }
}
