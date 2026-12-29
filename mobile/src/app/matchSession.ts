// One practice session on the phone: the shared MatchEngine with native ports. The drawing's frame loop drives it (GameCanvas); without a
// picture nothing runs.

import { PixelRatio, Platform } from 'react-native';
import type { Painter } from '../draw/GameCanvas';
import { NativeMatchFx } from '../draw/NativeMatchFx';
import type { SkiaModule } from '../draw/skia';
import { ClockSync, FOV_DEFAULT_DEG, FOV_IPHONE_DEG, MatchEngine, type MatchOptions } from '../logic';
import type { HudStore } from './hudStore';
import type { Services } from './services';

/** What has to be true for the game to run. */
export interface RunConditions {
  /** The camera delivers. */
  picture: boolean;
  /** The app is in front. */
  front: boolean;
  /** No menu over the game. */
  open: boolean;
}

/** So many broken frames in a row: this will not get better, the player gets a message instead of a frozen picture. */
const MAX_BROKEN_FRAMES = 60;

export class MatchSession {
  readonly engine: MatchEngine;
  /** Lets go of the fingers on the screen. Set by the HUD. */
  releaseTouches: () => void = () => undefined;
  private readonly fx = new NativeMatchFx();
  private started = false;
  private blocked = true;
  private readonly run: RunConditions = { picture: false, front: true, open: true };
  private broken = 0;

  constructor(services: Services, readonly hud: HudStore, options: Pick<MatchOptions, 'reducedMotion'>) {
    const { store, conn, camera, motion, haptics, settings } = services;
    this.engine = new MatchEngine(
      {
        store,
        conn,
        clock: new ClockSync(),
        motion,
        camera,
        // Practice in the app never marks people, so nobody needs to be found.
        detector: { running: () => false, setCrop: () => undefined },
        fx: this.fx,
        hud: this.hud,
        // The app has no sounds yet (#79, step 9).
        sfx: { play: () => undefined, setHeartbeat: () => undefined },
        haptics,
        settings,
        now: () => performance.now(),
        inputBlocked: () => this.blocked,
        movementRefused: () => true,
        releaseControls: () => this.releaseTouches(),
        showCamera: (zoom) => this.hud.set('zoom', zoom),
      },
      {
        ...options,
        mode: 'practice',
        practicePeople: false,
        touchDevice: true,
        fovDeg: Platform.OS === 'ios' ? FOV_IPHONE_DEG : FOV_DEFAULT_DEG,
      },
    );
  }

  /** Practice stands still as soon as one condition is missing, and goes on by itself. */
  setRun(change: Partial<RunConditions>): void {
    const { picture, front, open } = Object.assign(this.run, change);
    this.blocked = !(picture && front && open);
    if (this.blocked) this.engine.pause();
    else this.engine.resume();
    this.hud.flush();
  }

  fire(down: boolean): void {
    if (down) this.engine.fireDown();
    else this.engine.fireUp();
    // An engine that refuses the press (menu) must not leave the button lit.
    this.hud.set('fireHeld', down && !this.blocked);
    this.hud.flush();
  }

  press(button: 'reload' | 'switch' | 'scope' | 'motion' | 'recenter'): void {
    if (this.blocked) return;
    const { engine } = this;
    if (button === 'reload') engine.reload();
    else if (button === 'switch') engine.switchWeapon();
    else if (button === 'scope') engine.scope();
    else if (button === 'motion') engine.motionTapped();
    else engine.recenter();
  }

  stop(): void {
    this.engine.stop();
    this.releaseTouches();
  }

  /** For GameCanvas. */
  readonly createPainter = (skia: SkiaModule): Painter => {
    const detach = this.fx.attach(skia);
    return {
      paint: (canvas, w, h, now) => {
        this.fx.beginFrame(canvas);
        try {
          this.frame(w, h, now);
        } finally {
          this.fx.endFrame();
          this.hud.flush();
        }
      },
      dispose: detach,
    };
  };

  private frame(w: number, h: number, now: number): void {
    this.engine.setScreen(w, h, PixelRatio.get());
    try {
      if (!this.started) {
        this.started = true;
        this.engine.start();
      }
      this.engine.frame(now);
      this.broken = 0;
    } catch (e) {
      // The next frame starts afresh; one bad frame is not worth ending the session.
      if (this.broken++ === 0) console.warn('Match frame failed', e);
      if (this.broken < MAX_BROKEN_FRAMES) return;
      this.broken = 0;
      throw e;
    }
  }
}
