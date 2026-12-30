// The match graphics that live as long as the app: the web app's FxEngine on Skia, its pictures, and what went wrong with them (ADR-0055).
//
// They are kept between matches, as on the web: guns are copied once for the size of the screen, and only what belongs to a match is freed
// after it (FxEngine.releaseSprites). resetMatchGraphics() frees everything.

import { FxEngine, GfxStore, type AnyWeaponId } from '../logic';
import { HUD_PICTURES, MANIFESTS, PICTURES, pictureUri } from './pictures';
import { loadSkia, type SkiaModule } from './skia';
import { ScreenCanvas, SkiaGraphics, type SkiaPicture } from './skiaCanvas';

/** The library reports only some failures on Android: a picture that is not in the app would be waited for without end. */
const READ_TIMEOUT_MS = 15_000;
/** The library starts a thread for each file. */
const AT_ONCE = 4;
const TOTAL = PICTURES.size + HUD_PICTURES.size;

export class MatchGraphics {
  readonly skia: SkiaModule;
  readonly native: SkiaGraphics;
  readonly screen: ScreenCanvas;
  readonly store: GfxStore;
  readonly engine: FxEngine;
  /** The weapons from the side for the HUD, as PNG: React Native's <Image> on iPhones is not made for WebP. */
  readonly weapons = new Map<AnyWeaponId, string>();
  /** Why a picture is missing, by file name. An entry goes away once the picture is there. */
  readonly missing = new Map<string, string>();
  /** One load() went through: what is not in `missing` is there. */
  tried = false;
  private readonly waiting: Array<() => void> = [];
  private running = 0;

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
    for (const [weapon, asset] of HUD_PICTURES) if (!this.weapons.has(weapon)) await this.readWeapon(weapon, asset);
    this.tried = true;
    changed();
  }

  dispose(): void {
    this.native.dispose();
  }

  private async readWeapon(weapon: AnyWeaponId, asset: number): Promise<void> {
    const file = `${weapon}.webp`;
    try {
      const picture = await this.decode(asset);
      const png = picture.sk?.encodeToBase64(this.skia.ImageFormat.PNG, 100);
      picture.close();
      if (!png) throw new Error('cannot be converted');
      this.weapons.set(weapon, `data:image/png;base64,${png}`);
      this.missing.delete(file);
    } catch (e) {
      this.miss(file, e);
    }
  }

  private miss(file: string, e: unknown): void {
    // Freed in the meantime: nobody waits for it.
    if (this.native.disposed) return;
    if (this.missing.size === 0) console.warn(`Match picture ${file} cannot be loaded`, e);
    this.missing.set(file, reason(e));
    changed();
  }

  private async read(file: string): Promise<SkiaPicture> {
    if (this.running >= AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
    this.running++;
    try {
      const picture = await this.decode(PICTURES.get(file) ?? 0);
      if (this.missing.delete(file)) changed();
      return picture;
    } catch (e) {
      this.miss(file, e);
      throw e;
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }

  private async decode(asset: number): Promise<SkiaPicture> {
    const data = await readData(this.skia, asset);
    try {
      if (this.native.disposed) throw new Error('not needed any more');
      return this.native.decode(data);
    } finally {
      data.dispose();
    }
  }
}

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type Data = Awaited<ReturnType<SkiaModule['Skia']['Data']['fromURI']>>;

function readData(skia: SkiaModule, asset: number): Promise<Data> {
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new Error('the file cannot be read'));
    }, READ_TIMEOUT_MS);
    const done = (): void => clearTimeout(timer);
    skia.Skia.Data.fromURI(pictureUri(asset)).then(
      (data) => {
        done();
        if (late) data.dispose();
        else resolve(data);
      },
      (e: unknown) => {
        done();
        reject(e);
      },
    );
  });
}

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

/** Address of the weapon's side view, once it is there. */
export const weaponPicture = (weapon: AnyWeaponId): string | undefined => shared?.weapons.get(weapon);

/** The same object until something changes (useSyncExternalStore). */
export const graphicsStatus = (): GraphicsStatus => status;
export function onGraphicsStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
