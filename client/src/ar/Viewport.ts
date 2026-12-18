// Maps normalized camera-frame coordinates <-> screen CSS pixels for a full-screen <video> displayed with
// `object-fit: cover`, optionally mirrored (selfie camera) and digitally zoomed around the screen centre
// (SPEC §5.6). The game must apply the same zoom to the <video> element (CSS `transform: scale(zoom)`,
// transform-origin centre) and the same mirroring (CSS `scaleX(-1)`).

import type { CropRect, Vec2, ViewportApi, ViewportConfig } from '../types';

const DEFAULT_CONFIG: ViewportConfig = { screenW: 1, screenH: 1, videoW: 1, videoH: 1, zoom: 1, mirror: false };

export class Viewport implements ViewportApi {
  private cfg: ViewportConfig = { ...DEFAULT_CONFIG };
  // Derived values (recomputed in configure()).
  private s0 = 1; // CSS px per video px before zoom
  private ox = 0; // offset of the (unzoomed) video image on screen
  private oy = 0;
  private dispW = 1; // displayed (unzoomed) video size in CSS px
  private dispH = 1;
  private cx = 0.5; // screen centre
  private cy = 0.5;
  private zoom = 1;

  constructor(cfg?: Partial<ViewportConfig>) {
    this.configure({ ...DEFAULT_CONFIG, ...cfg });
  }

  /**
   * Sets the mapping. Degenerate sizes are tolerated: before the video has loaded (videoW/H = 0) the
   * video is assumed to have the screen's size; zoom ≤ 0 or non-finite means 1.
   */
  configure(cfg: ViewportConfig): void {
    const screenW = positive(cfg.screenW, 1);
    const screenH = positive(cfg.screenH, 1);
    const haveVideo = cfg.videoW > 0 && cfg.videoH > 0 && Number.isFinite(cfg.videoW) && Number.isFinite(cfg.videoH);
    const videoW = haveVideo ? cfg.videoW : screenW;
    const videoH = haveVideo ? cfg.videoH : screenH;
    const zoom = positive(cfg.zoom, 1);
    this.cfg = { screenW, screenH, videoW, videoH, zoom, mirror: !!cfg.mirror };
    this.s0 = Math.max(screenW / videoW, screenH / videoH);
    this.dispW = videoW * this.s0;
    this.dispH = videoH * this.s0;
    this.ox = (screenW - this.dispW) / 2;
    this.oy = (screenH - this.dispH) / 2;
    this.cx = screenW / 2;
    this.cy = screenH / 2;
    this.zoom = zoom;
  }

  get config(): Readonly<ViewportConfig> {
    return this.cfg;
  }

  /** CSS px per camera-frame pixel (includes zoom). */
  get pxPerVideoPx(): number {
    return this.s0 * this.zoom;
  }

  toScreen(p: { x: number; y: number }): Vec2 {
    return this.toScreenXY(p.x, p.y, { x: 0, y: 0 });
  }

  /** Allocation-free variant of toScreen: writes into `out` and returns it. */
  toScreenXY(x: number, y: number, out: Vec2): Vec2 {
    const nx = this.cfg.mirror ? 1 - x : x;
    const bx = this.ox + nx * this.dispW;
    const by = this.oy + y * this.dispH;
    out.x = this.cx + this.zoom * (bx - this.cx);
    out.y = this.cy + this.zoom * (by - this.cy);
    return out;
  }

  toVideo(p: Vec2): Vec2 {
    const bx = this.cx + (p.x - this.cx) / this.zoom;
    const by = this.cy + (p.y - this.cy) / this.zoom;
    const nx = (bx - this.ox) / this.dispW;
    return { x: this.cfg.mirror ? 1 - nx : nx, y: (by - this.oy) / this.dispH };
  }

  /** Normalized camera-frame region visible on screen, clamped to [0,1]. */
  visibleCrop(): CropRect {
    const a = this.toVideo({ x: 0, y: 0 });
    const b = this.toVideo({ x: this.cfg.screenW, y: this.cfg.screenH });
    const x0 = clamp01(Math.min(a.x, b.x));
    const x1 = clamp01(Math.max(a.x, b.x));
    const y0 = clamp01(Math.min(a.y, b.y));
    const y1 = clamp01(Math.max(a.y, b.y));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
}

function positive(v: number, fallback: number): number {
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
