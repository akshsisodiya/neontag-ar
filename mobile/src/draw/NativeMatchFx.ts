// The match graphics of the native app: the web app's FxEngine, drawing with Skia (ADR-0055).
//
// MatchEngine calls render() inside the frame of a GameCanvas: attach() connects the canvas, and a frame lies between beginFrame() and
// endFrame(). What happens while no canvas is there (camera away) is told to FxEngine all the same.

import type { FxEngine, MatchPorts, PanelRect } from '../logic';
import { FrameStats } from './frameStats';
import { matchGraphics, resetMatchGraphics, type MatchGraphics } from './matchGraphics';
import type { SkCanvas, SkiaModule } from './skia';

type PortFx = MatchPorts['fx'];
type Args<K extends keyof PortFx> = Parameters<PortFx[K]>;

/** FxEngine paints its pictures for at most this density (its own limit); sharper ones cost four times the memory for nothing visible. */
const MAX_DENSITY = 2;
/** Every so many ms the speed is looked at. */
const WATCH_MS = 2000;
/** The first frames of a match prepare pictures. */
const WARM_UP_MS = 4000;
/** Slower than this for SLOW_WINDOWS windows in a row: the plain level, for as long as the app runs. */
const SLOW_FPS = 42;
const SLOW_WINDOWS = 2;

let plainForGood = false;
/** Tests. */
export const forgetSlowPhone = (): void => void (plainForGood = false);

export class NativeMatchFx implements PortFx {
  private graphics: MatchGraphics | null = null;
  private readonly speed = new FrameStats();
  private began = 0;
  private nextLook = NaN;
  private warm = false;
  private slow = 0;
  private size: Args<'resize'> | null = null;
  private colors: Args<'prepare'> | null = null;
  private panels: readonly PanelRect[] = [];
  /** False: the gun is not drawn. */
  weapon = true;

  constructor(private readonly now: () => number = () => performance.now()) {}

  private get engine(): FxEngine | undefined {
    return this.graphics?.engine;
  }

  // --- canvas ----------------------------------------------------------------------------------------------

  /** Draws with this library until the returned function is called. Until then, and after it, render() does nothing. */
  attach(skia: SkiaModule): () => void {
    const g = matchGraphics(skia);
    if (this.graphics !== g) {
      this.graphics = g;
      // Also after an error, when everything was made anew: MatchEngine says these only once.
      if (this.size) this.resize(...this.size);
      if (this.colors) this.prepare(...this.colors);
    }
    g.engine.setPanels(this.panels);
    // Tries again what failed before.
    void g.load();
    g.engine.plain = plainForGood;
    this.speed.reset();
    this.nextLook = NaN;
    this.warm = false;
    this.slow = 0;
    return () => g.screen.free();
  }

  /** Drawing failed again and again: the next attach() starts with new objects. */
  discard(): void {
    this.graphics = null;
    resetMatchGraphics();
  }

  /** The match is over: frees what was made for its players. Guns stay for the next one, as on the web. */
  release(): void {
    this.engine?.releaseSprites();
    this.graphics = null;
  }

  beginFrame(canvas: SkCanvas): void {
    this.began = this.now();
    this.graphics?.screen.begin(canvas);
  }

  endFrame(): void {
    this.graphics?.screen.end();
    this.watch();
  }

  /** Draws less when the phone cannot keep up. */
  private watch(): void {
    const { began } = this;
    this.speed.add(began, this.now() - began);
    if (plainForGood) return;
    if (Number.isNaN(this.nextLook)) this.nextLook = began + WARM_UP_MS;
    if (began < this.nextLook) return;
    this.nextLook = began + WATCH_MS;
    const s = this.speed.take();
    if (!this.warm) {
      this.warm = true;
      return;
    }
    this.slow = s && s.fps < SLOW_FPS ? this.slow + 1 : 0;
    if (this.slow < SLOW_WINDOWS || !this.engine) return;
    plainForGood = true;
    this.engine.plain = true;
    console.warn(`Simpler match graphics: ${s?.fps.toFixed(0)} frames per second`);
  }

  render(now: Args<'render'>[0], targets: Args<'render'>[1], hud: Args<'render'>[2]): void {
    if (this.graphics?.screen.target) this.engine?.render(now, targets, this.weapon ? hud : { ...hud, showWeapon: false, crosshair: 'idle' });
  }

  resize(...args: Args<'resize'>): void {
    this.size = args;
    if (!this.graphics) return;
    const [w, h, dpr] = args;
    const density = Math.min(MAX_DENSITY, Math.max(1, dpr));
    this.graphics.screen.unit = 1 / density;
    this.graphics.engine.resize(w, h, density);
  }

  /** What the HUD covers at the top: names stay clear of it. */
  setPanels(panels: readonly PanelRect[]): void {
    this.panels = panels;
    this.engine?.setPanels(panels);
  }

  prepare(...args: Args<'prepare'>): void {
    this.colors = args;
    this.engine?.prepare(...args);
  }

  // --- what happened ---------------------------------------------------------------------------------------

  fire(...args: Args<'fire'>): void {
    this.engine?.fire(...args);
  }
  confirmHit(...args: Args<'confirmHit'>): void {
    this.engine?.confirmHit(...args);
  }
  blocked(...args: Args<'blocked'>): void {
    this.engine?.blocked(...args);
  }
  remoteFire(...args: Args<'remoteFire'>): void {
    this.engine?.remoteFire(...args);
  }
  remoteImpact(...args: Args<'remoteImpact'>): void {
    this.engine?.remoteImpact(...args);
  }
  shieldHit(...args: Args<'shieldHit'>): void {
    this.engine?.shieldHit(...args);
  }
  damageTaken(...args: Args<'damageTaken'>): void {
    this.engine?.damageTaken(...args);
  }
  shieldTaken(...args: Args<'shieldTaken'>): void {
    this.engine?.shieldTaken(...args);
  }
  bonusClaimed(...args: Args<'bonusClaimed'>): void {
    this.engine?.bonusClaimed(...args);
  }
  death(): void {
    this.engine?.death();
  }
  respawn(): void {
    this.engine?.respawn();
  }
  reload(...args: Args<'reload'>): void {
    this.engine?.reload(...args);
  }
  switchWeapon(...args: Args<'switchWeapon'>): void {
    this.engine?.switchWeapon(...args);
  }
  clear(): void {
    this.engine?.clear();
  }
}
