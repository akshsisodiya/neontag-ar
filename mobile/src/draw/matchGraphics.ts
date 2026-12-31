// The match graphics that live as long as the app: the web app's FxEngine on Skia, its pictures, and what went wrong with them (ADR-0055).
//
// They are kept between matches, as on the web: guns are copied once for the size of the screen, and only what belongs to a match is freed
// after it (FxEngine.releaseSprites). resetMatchGraphics() frees everything.

import { FxEngine, GfxStore } from '../logic';
import { MANIFESTS, PICTURES } from './pictures';
import { readPicture } from './readPicture';
import { loadSkia, type SkiaModule } from './skia';
import { ScreenCanvas, SkiaGraphics, type SkiaPicture } from './skiaCanvas';

/** Between two pictures. */
const BREATH_MS = 8;
/** The library starts a thread for each file. */
const AT_ONCE = 4;
const TOTAL = PICTURES.size;
/** Without these a match or a practice does not look like one: the first weapon, the shots and the drones. They are loaded first. */
const FIRST = [...PICTURES.keys()].filter((file) => /^(blaster|fx|drone)\./.test(file));

export class MatchGraphics {
  readonly skia: SkiaModule;
  readonly native: SkiaGraphics;
  readonly screen: ScreenCanvas;
  readonly store: GfxStore;
  readonly engine: FxEngine;
  /** Read once, or given up. */
  private readonly settled = new Set<string>();
  /** Why a picture is missing, by file name. An entry goes away once the picture is there. */
  readonly missing = new Map<string, string>();
  /** One load() went through: what is not in `missing` is there. */
  tried = false;
  private readonly waiting: Array<() => void> = [];
  private running = 0;
  private decoding: Promise<void> = Promise.resolve();
  /** Files that wait to be decoded. */
  private readonly undecoded = new Set<{ dispose(): void }>();

  constructor(skia: SkiaModule) {
    this.skia = skia;
    this.native = new SkiaGraphics(skia);
    this.screen = new ScreenCanvas(this.native);
    // The file names are the addresses: read() finds the files.
    this.store = new GfxStore(MANIFESTS, new Map([...PICTURES.keys()].map((file) => [file, file])), (file) => this.read(file));
    try {
      this.engine = new FxEngine(this.screen.web, { createCanvas: this.native.createCanvas, gfx: this.store });
    } catch (e) {
      this.native.dispose();
      throw e;
    }
  }

  /** Loads what is missing; also tries again what failed before. Never rejects. */
  async load(): Promise<void> {
    // The gun view gives back guns that failed: load() alone would leave them out.
    for (const id of new Set([...this.missing.keys()].filter((file) => PICTURES.has(file)).map((file) => file.split('.')[0]))) this.store.request(id);
    await this.store.load();
    this.tried = true;
    changed();
  }

  dispose(): void {
    for (const data of this.undecoded) data.dispose();
    this.undecoded.clear();
    this.native.dispose();
  }

  /** The pictures that a match needs from its first second are there, or will not come. */
  get firstReady(): boolean {
    return FIRST.every((file) => this.settled.has(file));
  }

  private miss(file: string, e: unknown): void {
    // Freed in the meantime: nobody waits for it.
    if (this.native.disposed) return;
    if (this.missing.size === 0) console.warn(`Match picture ${file} cannot be loaded`, e);
    this.missing.set(file, reason(e));
    this.settled.add(file);
    changed();
  }

  private async read(file: string): Promise<SkiaPicture> {
    if (this.running >= AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
    this.running++;
    try {
      const picture = await this.decode(PICTURES.get(file) ?? 0);
      const news = this.missing.delete(file) || (!this.settled.has(file) && FIRST.includes(file));
      this.settled.add(file);
      if (news) changed();
      return picture;
    } catch (e) {
      this.miss(file, e);
      throw e;
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }

  private needed(): void {
    if (this.native.disposed) throw new Error('not needed any more');
  }

  private async decode(asset: number): Promise<SkiaPicture> {
    this.needed();
    const data = await readPicture(this.skia, asset);
    this.undecoded.add(data);
    try {
      // Decoding stops this thread: one at a time, with room for a touch and a frame in between.
      const turn = this.decoding.then(breathe);
      this.decoding = turn;
      if (!this.native.disposed) await turn;
      this.needed();
      return this.native.decode(data);
    } finally {
      if (this.undecoded.delete(data)) data.dispose();
    }
  }
}

const breathe = (): Promise<void> => new Promise((go) => setTimeout(go, BREATH_MS));

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// --- the one of the app ------------------------------------------------------------------------------------------------------------------

let shared: MatchGraphics | null = null;
/** The library itself did not start. */
let broken: string | null = null;
const listeners = new Set<() => void>();
let status: GraphicsStatus = { state: 'loading', text: 'Loading the match graphics…' };

export interface GraphicsStatus {
  state: 'loading' | 'ready' | 'incomplete' | 'broken';
  /** For the player. */
  text: string;
}

function changed(): void {
  status = readStatus();
  for (const l of listeners) l();
}

function readStatus(): GraphicsStatus {
  if (broken !== null) return { state: 'broken', text: `Match graphics do not start on this phone: ${broken}` };
  const missing = shared?.missing;
  if (missing && missing.size > 0) {
    const [[file, why]] = missing;
    return { state: 'incomplete', text: `${missing.size} of ${TOTAL} match pictures are missing (${file}: ${why}). Simple marks are drawn instead.` };
  }
  if (!shared || !shared.tried) return { state: 'loading', text: 'Loading the match graphics…' };
  return { state: 'ready', text: `Match graphics are ready: ${TOTAL} pictures.` };
}

/** Throws when the library does not start. */
export function matchGraphics(skia: SkiaModule): MatchGraphics {
  if (shared) return shared;
  try {
    shared = new MatchGraphics(skia);
    broken = null;
  } catch (e) {
    broken = reason(e);
    changed();
    throw e;
  }
  changed();
  void shared.load();
  return shared;
}

/** Starts the library and loads the pictures before the first match. What fails is told by graphicsStatus(), and the next match tries again. */
export function preloadMatchGraphics(): void {
  if (shared) return void shared.load();
  try {
    matchGraphics(loadSkia());
  } catch (e) {
    console.warn('The match graphics do not start', e);
    broken = reason(e);
    changed();
  }
}

/** Frees everything; the next match starts anew. */
export function resetMatchGraphics(): void {
  shared?.dispose();
  shared = null;
  changed();
}

/** A match can be shown: its first pictures are there, or it is clear that they will not come. */
export const firstPicturesReady = (): boolean => broken !== null || shared?.firstReady === true;

/** The same object until something changes (useSyncExternalStore). */
export const graphicsStatus = (): GraphicsStatus => status;
export function onGraphicsStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
