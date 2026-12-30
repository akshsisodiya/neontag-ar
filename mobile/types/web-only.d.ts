// The reused web modules mention a few browser types in signatures and in default arguments that the native app always
// overrides. They are declared here, as small as possible, instead of adding the "DOM" library: with it, code that uses
// `window` or `document` by mistake would compile and then crash on the phone.

/** Never exists here. NativeVisionPipeline.start() and the native camera take no element. */
interface HTMLElement {
  readonly __webOnly: never;
}
interface HTMLVideoElement extends HTMLElement {
  readonly __video: never;
}

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface Lock {
  readonly name: string;
}
interface LockOptions {
  signal?: AbortSignal;
  ifAvailable?: boolean;
}
interface LockManager {
  request(name: string, options: LockOptions, callback: (lock: Lock | null) => Promise<void> | undefined): Promise<void>;
}

interface Navigator {
  /** Not on phones: the app passes its own SlotLock. */
  readonly locks?: LockManager;
}

// Both exist in React Native, but its types do not declare them.
declare const navigator: Navigator;
declare const performance: { now(): number };

// Undefined at run time: the modules check with `typeof` before using them.
declare const sessionStorage: Storage | undefined;
declare const localStorage: Storage | undefined;
declare const location: { protocol: string; host: string };

// What the match graphics (client/src/fx) use of a canvas. src/draw/skiaCanvas.ts implements exactly this on Skia (ADR-0055): when the web code
// needs more, the type check fails here before a phone does.

interface HTMLCanvasElement {
  width: number;
  height: number;
  /** Only the canvas of a page has these. */
  readonly style?: { width: string; height: string };
  readonly clientWidth?: number;
  readonly clientHeight?: number;
  getContext(kind: '2d'): CanvasRenderingContext2D | null;
}
/** A decoded picture. */
interface ImageBitmap {
  readonly width: number;
  readonly height: number;
  close(): void;
}
type CanvasImageSource = HTMLCanvasElement | ImageBitmap;

interface CanvasGradient {
  addColorStop(offset: number, color: string): void;
}

type GlobalCompositeOperation = 'source-over' | 'source-in' | 'destination-in' | 'destination-out' | 'destination-over' | 'copy' | 'multiply' | 'color' | 'color-dodge' | 'hard-light';

interface CanvasRenderingContext2D {
  readonly canvas: HTMLCanvasElement;
  globalAlpha: number;
  globalCompositeOperation: GlobalCompositeOperation;
  fillStyle: string | CanvasGradient;
  strokeStyle: string | CanvasGradient;
  lineWidth: number;
  lineCap: 'butt' | 'round' | 'square';
  lineJoin: 'miter' | 'round' | 'bevel';
  miterLimit: number;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: 'low' | 'medium' | 'high';
  font: string;
  letterSpacing: string;
  textAlign: 'left' | 'center' | 'right';
  textBaseline: 'alphabetic' | 'middle';
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  rotate(angle: number): void;
  setLineDash(dash: number[]): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(x1: number, y1: number, x: number, y: number): void;
  rect(x: number, y: number, w: number, h: number): void;
  arc(x: number, y: number, r: number, from: number, to: number, counterclockwise?: boolean): void;
  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void;
  ellipse(x: number, y: number, rx: number, ry: number, turn: number, from: number, to: number, counterclockwise?: boolean): void;
  fill(rule?: 'nonzero' | 'evenodd'): void;
  stroke(): void;
  clip(rule?: 'nonzero' | 'evenodd'): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  drawImage(image: CanvasImageSource, x: number, y: number): void;
  drawImage(image: CanvasImageSource, x: number, y: number, w: number, h: number): void;
  drawImage(image: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, x: number, y: number, w: number, h: number): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): CanvasGradient;
  measureText(text: string): { readonly width: number };
  fillText(text: string, x: number, y: number): void;
  strokeText(text: string, x: number, y: number): void;
}

// Undefined at run time, like the ones above.
declare const document: { readonly fonts?: { addEventListener(event: 'loadingdone', cb: () => void): void } } | undefined;
declare const window: { readonly devicePixelRatio?: number } | undefined;
