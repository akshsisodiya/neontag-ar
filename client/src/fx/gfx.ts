// Pre-rendered game sprites (#66): the typed manifests written by assets/blender/render.py, loading / decoding, and the
// small helpers the renderers share.
//
// One asset = one manifest (client/src/assets/gfx/<id>.json) + one WebP per layer (<id>.<layer>.webp). Both are
// collected here by glob, so adding an asset never touches this file. Coordinates are "ref units": fractions of the
// reference size the asset is drawn at (gunReferenceSize() for guns, the drawn width for props), y down, relative to
// the projection centre (guns: the screen centre) or to the model origin (props).
//
// Images load once, in the background. Until they are decoded, and when one fails, `image()` returns null and callers
// keep their fallback: nothing here throws.

import { clamp01, easeInCubic, easeInOutCubic, easeOutCubic } from './easing';

/** `hold` jumps to the key when it is reached; the others are how to arrive at the key. */
export type GfxEase = 'linear' | 'in' | 'out' | 'inout' | 'hold';

/** One animation key: [at, dx, dy, rot, scale, alpha, ease]; `at` is ms (fire, idle) or progress 0..1 (reload). */
export type GfxKey = readonly [number, number, number, number, number, number, GfxEase];

export interface GfxLayer {
  name: string;
  file: string;
  /** Rectangle in ref units. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Pixel size of the image (of one frame when `frames` is set). */
  px: readonly [number, number];
  frames?: { count: number; cols: number };
  /** Rotation / scale centre of the animation (ref units). */
  pivot: readonly [number, number];
  /** Opacity while no track is active: 0 for parts that only appear during an animation. */
  rest: number;
  /** Not drawn in the mirrored (left-handed) layout: readable text. */
  hideMirrored?: boolean;
  /**
   * A disc that turns about its own axis: matrix [a, b, c, d] (area 1) from the disc's plane to the screen; `rot` is
   * applied inside it, so the foreshortened circle keeps its shape.
   */
  plane?: readonly [number, number, number, number];
  fire?: readonly GfxKey[];
  reload?: readonly GfxKey[];
  idle?: readonly GfxKey[];
}

export interface GfxManifest {
  id: string;
  kind: 'gun' | 'prop';
  /** Reference size the images were rendered at (px); drawing at a larger device size upscales. */
  refPx: number;
  /** Download size of all layers. */
  bytes: number;
  points: Readonly<Record<string, readonly [number, number]>>;
  /** Guns: pose of the whole weapon at the bottom of the reload. */
  pose?: { dipX: number; dipY: number; rot: number };
  /**
   * Guns with a loose energy cell: where it sits, and the reload progress at which it leaves (null: that moment has its
   * own picture, so no smoke is wanted) and at which the new one locks in.
   */
  cell?: { at: readonly [number, number]; out: number | null; in: number };
  /** Draw order, bottom first. */
  layers: readonly GfxLayer[];
}

/** A decoded image (ImageBitmap where available). */
export type GfxImage = CanvasImageSource & { readonly width: number; readonly height: number };
export type GfxLoader = (url: string) => Promise<GfxImage>;

function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

const manifests = new Map<string, GfxManifest>();
for (const m of Object.values(import.meta.glob<GfxManifest>('../assets/gfx/*.json', { eager: true, import: 'default' }))) manifests.set(m.id, m);

const urls = new Map<string, string>();
for (const [path, url] of Object.entries(import.meta.glob<string>('../assets/gfx/*.webp', { eager: true, query: '?url', import: 'default' }))) urls.set(fileName(path), url);

/** Every rendered asset by id. */
export const GFX_MANIFESTS: ReadonlyMap<string, GfxManifest> = manifests;
/** Hashed URL per image file name. */
export const GFX_URLS: ReadonlyMap<string, string> = urls;

const FETCH_TIMEOUT_MS = 30_000;

/** Fetches and decodes off the main thread; falls back to an <img> where createImageBitmap is missing. */
export const loadGfxImage: GfxLoader = async (url) => {
  if (typeof createImageBitmap === 'function') {
    // A request that never ends would count as loading for ever; as a failure it is tried again.
    const res = await fetch(url, { signal: AbortSignal.timeout?.(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return createImageBitmap(await res.blob());
  }
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
};

/** Waits before the retries of a failed image (a flaky connection right at start). */
const RETRY_MS: readonly number[] = [2000, 8000];

/** Frees an ImageBitmap now (an <img> goes with the garbage collector). */
function closeImage(img: GfxImage | undefined): void {
  (img as { close?: () => void } | undefined)?.close?.();
}

export class GfxStore {
  private readonly images = new Map<string, GfxImage>();
  private readonly loading = new Map<string, Promise<void>>();
  /** Assets whose images were given back: load() leaves them alone until request(). */
  private readonly released = new Set<string>();
  /** Assets counted in `loads`. */
  private readonly complete = new Set<string>();
  /** Assets that still miss an image after all attempts. */
  private readonly broken = new Set<string>();
  private pending: Promise<void> | null = null;
  private loads = 0;

  constructor(
    readonly manifests: ReadonlyMap<string, GfxManifest> = GFX_MANIFESTS,
    private readonly fileUrls: ReadonlyMap<string, string> = GFX_URLS,
    private readonly loader: GfxLoader = loadGfxImage,
    private readonly wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  /** Grows whenever another asset became complete: renderers compare it to know that they may (re)build sprites. */
  get version(): number {
    return this.loads;
  }

  manifest(id: string): GfxManifest | null {
    return this.manifests.get(id) ?? null;
  }

  /** The decoded image of a layer, or null while it is missing. */
  image(layer: GfxLayer): GfxImage | null {
    return this.images.get(layer.file) ?? null;
  }

  /** All layers of an asset are decoded. */
  ready(id: string): boolean {
    const m = this.manifests.get(id);
    return !!m && m.layers.every((l) => this.images.has(l.file));
  }

  /** The last run gave up on an image of this asset: only load() or request() try again. */
  failed(id: string): boolean {
    return this.broken.has(id);
  }

  /**
   * Loads every image that is still missing. Idempotent: callers share one run, and a call after a failed run tries the
   * missing files again. Never rejects.
   */
  load(): Promise<void> {
    if (!this.pending) {
      this.pending = Promise.all([...this.manifests.values()].filter((m) => !this.released.has(m.id)).map((m) => this.loadAsset(m))).then(() => {
        this.pending = null;
      });
    }
    return this.pending;
  }

  /**
   * Frees the decoded images of an asset that is not needed: a gun once it is copied into its own canvases, the
   * drones in a match without them. Whoever drew from the images must have dropped them. ready() is false from
   * now on; request() decodes them again.
   */
  release(id: string): void {
    const m = this.manifests.get(id);
    if (!m) return;
    this.released.add(id);
    this.complete.delete(id);
    this.broken.delete(id);
    for (const l of m.layers) {
      closeImage(this.images.get(l.file));
      this.images.delete(l.file);
    }
  }

  /** Loads a released or failed asset again (from the HTTP or service worker cache); anything else is left to load(). */
  request(id: string): void {
    const m = this.manifests.get(id);
    if (m && (this.released.delete(id) || this.broken.has(id))) void this.loadAsset(m);
  }

  private async loadAsset(m: GfxManifest): Promise<void> {
    if (this.complete.has(m.id)) return;
    this.broken.delete(m.id);
    await Promise.all(m.layers.map((l) => this.loadFile(m.id, l.file)));
    if (!this.ready(m.id)) {
      if (!this.released.has(m.id)) this.broken.add(m.id);
      return;
    }
    if (this.complete.has(m.id)) return;
    this.complete.add(m.id);
    this.loads++;
  }

  private loadFile(id: string, file: string): Promise<void> {
    if (this.images.has(file)) return Promise.resolve();
    let run = this.loading.get(file);
    if (!run) {
      run = this.fetchFile(id, file).finally(() => this.loading.delete(file));
      this.loading.set(file, run);
    }
    return run;
  }

  private async fetchFile(id: string, file: string): Promise<void> {
    const url = this.fileUrls.get(file);
    if (!url) return;
    for (let attempt = 0; ; attempt++) {
      try {
        const img = await this.loader(url);
        if (this.released.has(id)) closeImage(img); // given back while it was on its way
        else if (img.width > 0 && img.height > 0) this.images.set(file, img);
        return;
      } catch {
        if (attempt >= RETRY_MS.length) return;
        await this.wait(RETRY_MS[attempt]);
      }
    }
  }
}

/** The app's sprites. main.ts starts loading them once the first screen is up. */
export const gfx = new GfxStore();

/** Result of sampleTrack (caller-owned, no allocation per frame). */
export interface GfxPose {
  dx: number;
  dy: number;
  rot: number;
  scale: number;
  alpha: number;
}

export function createGfxPose(): GfxPose {
  return { dx: 0, dy: 0, rot: 0, scale: 1, alpha: 1 };
}

/** Evaluates a track at `t` (clamped to its first / last key). */
export function sampleTrack(keys: readonly GfxKey[], t: number, out: GfxPose): GfxPose {
  let i = 0;
  while (i < keys.length - 1 && t >= keys[i + 1][0]) i++;
  const a = keys[i];
  const b = keys[Math.min(i + 1, keys.length - 1)];
  let k = b[0] > a[0] ? clamp01((t - a[0]) / (b[0] - a[0])) : 0;
  switch (b[6]) {
    case 'hold':
      k = 0;
      break;
    case 'in':
      k = easeInCubic(k);
      break;
    case 'out':
      k = easeOutCubic(k);
      break;
    case 'inout':
      k = easeInOutCubic(k);
      break;
  }
  out.dx = a[1] + (b[1] - a[1]) * k;
  out.dy = a[2] + (b[2] - a[2]) * k;
  out.rot = a[3] + (b[3] - a[3]) * k;
  out.scale = a[4] + (b[4] - a[4]) * k;
  out.alpha = a[5] + (b[5] - a[5]) * k;
  return out;
}

/** Length of a track (`at` of its last key). */
export function trackEnd(keys: readonly GfxKey[]): number {
  return keys[keys.length - 1][0];
}

/**
 * Scales one image (or one frame of a sheet) into a canvas at its exact device size, once, with good filtering, so
 * the per-frame drawImage is close to 1:1. `w` / `h` in device px.
 */
export function bakeGfx(create: (w: number, h: number) => HTMLCanvasElement, img: GfxImage, layer: GfxLayer, w: number, h: number, frame = 0): HTMLCanvasElement {
  const c = create(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  const g = c.getContext('2d');
  if (!g) return c;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  const cols = layer.frames?.cols ?? 1;
  g.drawImage(img, (frame % cols) * layer.px[0], Math.floor(frame / cols) * layer.px[1], layer.px[0], layer.px[1], 0, 0, c.width, c.height);
  return c;
}

/** A layer ready to draw: its image (or a scaled copy), the frame grid in px and the rectangle in ref units. */
export interface GfxSheet {
  img: CanvasImageSource;
  cw: number;
  ch: number;
  cols: number;
  count: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The layer as rendered (scale 1: no copy) or every frame scaled down once into one canvas. */
export function gfxSheet(create: (w: number, h: number) => HTMLCanvasElement, img: GfxImage, layer: GfxLayer, scale = 1): GfxSheet {
  const count = layer.frames?.count ?? 1;
  const cols = layer.frames?.cols ?? 1;
  const [pw, ph] = layer.px;
  const sheet: GfxSheet = { img, cw: pw, ch: ph, cols, count, x: layer.x, y: layer.y, w: layer.w, h: layer.h };
  if (scale >= 1) return sheet;
  const cw = Math.max(1, Math.round(pw * scale));
  const ch = Math.max(1, Math.round(ph * scale));
  const c = create(cw * cols, ch * Math.ceil(count / cols));
  const g = c.getContext('2d');
  if (!g) return sheet;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    g.drawImage(img, col * pw, row * ph, pw, ph, col * cw, row * ch, cw, ch);
  }
  sheet.img = c;
  sheet.cw = cw;
  sheet.ch = ch;
  return sheet;
}

/** Draws one frame at its place; the context's unit must be the reference size, its origin the model origin. */
export function drawGfxSheet(ctx: CanvasRenderingContext2D, s: GfxSheet, frame = 0): void {
  const col = frame % s.cols;
  ctx.drawImage(s.img, col * s.cw, ((frame - col) / s.cols) * s.ch, s.cw, s.ch, s.x, s.y, s.w, s.h);
}
