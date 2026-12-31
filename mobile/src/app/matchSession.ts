// Practice or an online match on the phone: the shared MatchEngine with native ports. The drawing's frame loop drives it (GameCanvas).

import { PixelRatio, Platform } from 'react-native';
import type { Painter } from '../draw/GameCanvas';
import { NativeMatchFx } from '../draw/NativeMatchFx';
import type { SkiaModule } from '../draw/skia';
import { FOV_DEFAULT_DEG, FOV_IPHONE_DEG, MatchEngine, motionRefused, type MatchOptions, type PanelRect } from '../logic';
import type { HudStore } from './hudStore';
import type { Services } from './services';

/** What has to be true for playing. */
export interface RunConditions {
  /** The camera delivers, and online the detector too. */
  picture: boolean;
  /** The app is in front. */
  front: boolean;
  /** No menu and no question over the game. */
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
  private readonly online: boolean;
  private readonly cleanup: Array<() => void> = [];

  constructor(services: Services, readonly hud: HudStore, options: Pick<MatchOptions, 'mode' | 'reducedMotion'>) {
    const { store, conn, clock, camera, vision, motion, sfx, haptics, settings } = services;
    this.online = options.mode === 'online';
    this.fx.weapon = false;
    this.engine = new MatchEngine(
      {
        store,
        conn,
        clock,
        motion,
        compass: motion,
        camera,
        detector: { running: () => this.online && vision.running, setCrop: (crop) => vision.setCrop(crop) },
        fx: this.fx,
        hud: this.hud,
        sfx,
        haptics,
        settings,
        now: () => performance.now(),
        inputBlocked: () => this.blocked,
        movementRefused: () => motionRefused(services),
        releaseControls: () => this.releaseTouches(),
        showCamera: (zoom) => this.hud.set('zoom', zoom),
      },
      {
        ...options,
        // Practice in the app never marks people, so nobody needs to be found.
        practicePeople: false,
        touchDevice: true,
        fovDeg: Platform.OS === 'ios' ? FOV_IPHONE_DEG : FOV_DEFAULT_DEG,
      },
    );
    if (!this.online) return;
    this.cleanup.push(
      vision.onFrame((frame) => this.engine.onDetection(frame)),
      camera.onState((state) => {
        // A new camera stream: the people in it have to be recognised again.
        if (state === 'running') this.engine.forgetPeople();
      }),
    );
  }

  /** Practice stands still as soon as one condition is missing, and goes on by itself. A match goes on, only this player cannot act. */
  setRun(change: Partial<RunConditions>): void {
    const { picture, front, open } = Object.assign(this.run, change);
    this.blocked = !(picture && front && open);
    if (this.online ? !front : this.blocked) this.engine.pause();
    else this.engine.resume();
    if (this.blocked) this.engine.releaseTriggers();
    this.hud.flush();
  }

  /** What the HUD covers at the top of the screen. */
  setPanels(panels: readonly PanelRect[]): void {
    this.fx.setPanels(panels);
  }

  /** The HUD is there: until then no gun is drawn beside the message. */
  showWeapon(): void {
    this.fx.weapon = true;
  }

  fire(down: boolean): void {
    if (down) this.engine.fireDown();
    else this.engine.fireUp();
    // An engine that refuses the press (menu) must not leave the button lit.
    this.hud.set('fireHeld', down && !this.blocked);
    this.hud.flush();
  }

  press(button: 'reload' | 'switch' | 'scope' | 'motion' | 'recenter' | 'dismiss'): void {
    if (this.blocked) return;
    const { engine } = this;
    if (button === 'reload') engine.reload();
    else if (button === 'switch') engine.switchWeapon();
    else if (button === 'scope') engine.scope();
    else if (button === 'motion') engine.motionTapped();
    else if (button === 'dismiss') engine.dismiss();
    else engine.recenter();
  }

  stop(): void {
    for (const off of this.cleanup.splice(0)) off();
    this.engine.stop();
    this.fx.release();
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
      this.fx.discard();
      throw e;
    }
  }
}
