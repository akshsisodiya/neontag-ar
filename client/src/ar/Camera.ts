// Camera access (SPEC §5.1): a <video> element fed by getUserMedia, switchable between the back ('environment') and
// selfie ('user') cameras. Errors are mapped to CameraErrorCode for the UI.
//
// Every new stream gets a fresh <video> element (ADR-0030): an element that already had a stream is swapped for a new
// one (same class and inline style, same place in the DOM) before the next stream is attached. WebKit paints a camera
// preview small, centred with black borders, when a second getUserMedia stream is given to the same element (#49).
// So `video` is NOT stable: read it after start() resolves, never keep it across starts.

import type { CameraController, CameraErrorCode, FacingMode } from '../types';

const MESSAGES: Record<CameraErrorCode, string> = {
  denied: 'Camera access was denied. Allow the camera for this site in your browser settings and try again.',
  not_found: 'No suitable camera was found on this device.',
  insecure_context: 'The camera needs a secure connection. Open the game over HTTPS (or localhost).',
  in_use: 'The camera is busy or could not be started. Close other apps using it and try again.',
  unsupported: 'This browser cannot access the camera.',
  unknown: 'The camera could not be started.',
};

/** Error thrown by Camera.start(); `code` tells the UI what to show. */
export class CameraError extends Error {
  readonly code: CameraErrorCode;

  constructor(code: CameraErrorCode, message: string = MESSAGES[code], options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'CameraError';
    this.code = code;
  }
}

/** Maps a getUserMedia / play() failure to a CameraError. */
export function toCameraError(err: unknown): CameraError {
  if (err instanceof CameraError) return err;
  const name = err instanceof Error || (typeof DOMException !== 'undefined' && err instanceof DOMException) ? err.name : '';
  let code: CameraErrorCode;
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      code = 'denied';
      break;
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      code = 'not_found';
      break;
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      code = 'in_use';
      break;
    case 'TypeError':
      code = 'unsupported';
      break;
    default:
      code = 'unknown';
  }
  const detail = err instanceof Error && err.message ? ` (${err.message})` : '';
  return new CameraError(code, MESSAGES[code] + (code === 'unknown' ? detail : ''), { cause: err });
}

/** `resizeMode` (Media Capture Extensions, supported by Chrome) is missing from TypeScript's DOM types. */
interface VideoConstraints extends MediaTrackConstraints {
  resizeMode?: ConstrainDOMString;
}

/** Time allowed for the first frame after the stream was granted. */
const FIRST_FRAME_TIMEOUT_MS = 10_000;
/** Android sometimes needs a moment to release the previous camera when switching. */
const RETRY_DELAY_MS = 350;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** HTMLMediaElement.HAVE_CURRENT_DATA (a literal, so the module also loads in node unit tests). */
const HAVE_CURRENT_DATA = 2;

/** Video element creation, replaceable in unit tests (node has no DOM). */
export type VideoFactory = () => HTMLVideoElement;

export class Camera implements CameraController {
  private el: HTMLVideoElement;
  /** The current element was ever given a stream: the next start() swaps it for a fresh one. */
  private elUsed = false;
  private readonly createVideo: VideoFactory;
  private stream: MediaStream | null = null;
  private currentFacing: FacingMode = 'environment';
  private isActive = false;
  /** Incremented by every start()/stop(): an older start() that finishes late releases its stream. */
  private seq = 0;

  /**
   * @param video optional first element; by default a new one is created (append it to the DOM yourself).
   * @param createVideo creates the fresh elements later streams get (default `document.createElement('video')`).
   */
  constructor(video?: HTMLVideoElement, createVideo: VideoFactory = () => document.createElement('video')) {
    this.createVideo = createVideo;
    this.el = prepareVideo(video ?? createVideo());
  }

  /**
   * The element currently showing (or about to show) the camera. Replaced by start() when the previous element ever
   * had a stream; the fresh one takes the old one's place in the DOM, class and inline style.
   */
  get video(): HTMLVideoElement {
    return this.el;
  }

  get facing(): FacingMode {
    return this.currentFacing;
  }

  get active(): boolean {
    return this.isActive;
  }

  get videoWidth(): number {
    return this.video.videoWidth;
  }

  get videoHeight(): number {
    return this.video.videoHeight;
  }

  /**
   * Starts (or switches to) a camera. Resolves once the video shows frames. Throws CameraError.
   * If a newer start()/stop() call supersedes this one while it is pending, this call resolves without
   * changing anything (the newer call decides the state).
   */
  async start(facing: FacingMode): Promise<void> {
    const seq = ++this.seq;
    if (typeof window !== 'undefined' && window.isSecureContext === false) throw new CameraError('insecure_context');
    const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!media || typeof media.getUserMedia !== 'function') throw new CameraError('unsupported');

    // Phones usually cannot open two cameras at once: release the current one first.
    this.releaseStream();
    // Never give a second stream to an element that had one (WebKit paints it small with black borders, #49).
    if (this.elUsed) this.swapElement();
    const video: VideoConstraints = {
      facingMode: { ideal: facing },
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
      // Prefer a native camera mode: Chrome otherwise crops the picture to the ideal aspect ratio (e.g. a
      // portrait 720×1280 camera becomes a 720×720 centre crop), losing field of view. Ignored elsewhere.
      resizeMode: { ideal: 'none' },
    };
    const constraints: MediaStreamConstraints = { audio: false, video };
    let stream: MediaStream;
    try {
      stream = await media.getUserMedia(constraints);
    } catch (err) {
      const mapped = toCameraError(err);
      if (mapped.code !== 'in_use' || seq !== this.seq) throw mapped;
      // The previous camera may still be closing (Android): retry once.
      await delay(RETRY_DELAY_MS);
      if (seq !== this.seq) return;
      try {
        stream = await media.getUserMedia(constraints);
      } catch (err2) {
        throw toCameraError(err2);
      }
    }
    if (seq !== this.seq) {
      stopTracks(stream);
      return;
    }

    this.stream = stream;
    const track = stream.getVideoTracks()[0];
    const actual = track?.getSettings?.().facingMode;
    this.currentFacing = actual === 'user' || actual === 'environment' ? actual : facing;
    track?.addEventListener('ended', () => {
      // iOS ends camera tracks when the page is backgrounded; the game restarts the camera when visible.
      if (this.stream === stream) this.isActive = false;
    });

    const v = this.el;
    this.elUsed = true;
    v.srcObject = stream;
    try {
      await waitForFrames(v);
      await v.play();
    } catch (err) {
      if (seq !== this.seq) return;
      this.releaseStream();
      throw err instanceof CameraError ? err : toCameraError(err);
    }
    if (seq !== this.seq) return;
    this.isActive = true;
  }

  stop(): void {
    this.seq++;
    this.releaseStream();
  }

  private releaseStream(): void {
    if (this.stream) stopTracks(this.stream);
    this.stream = null;
    this.isActive = false;
    if (this.el.srcObject) {
      this.el.pause();
      this.el.srcObject = null;
    }
  }

  /** Replaces the used element by a fresh one with the same class and inline style, in the same DOM position. */
  private swapElement(): void {
    const old = this.el;
    const fresh = prepareVideo(this.createVideo());
    fresh.className = old.className;
    fresh.style.cssText = old.style.cssText;
    // A pending object-fit nudge on the old element must not be carried over.
    fresh.style.objectFit = '';
    if (old.isConnected) old.replaceWith(fresh);
    this.el = fresh;
    this.elUsed = false;
  }
}

/** Sets the attributes iOS needs for inline, gesture-free playback, and the object-fit nudge (below). */
function prepareVideo(v: HTMLVideoElement): HTMLVideoElement {
  // iOS needs the attributes (not just the properties) for inline, gesture-free playback.
  v.setAttribute('playsinline', '');
  v.setAttribute('webkit-playsinline', '');
  v.setAttribute('muted', '');
  v.setAttribute('autoplay', '');
  v.playsInline = true;
  v.muted = true;
  v.autoplay = true;
  v.disablePictureInPicture = true;
  // Safari may paint a camera stream's first frames, or the frames after its size changed (rotation), as if
  // object-fit were 'contain'. Toggling object-fit makes it re-apply the stylesheet's 'cover' (WebKit 275210). The
  // inline 'fill' lasts one animation frame; the stylesheet's value applies again afterwards.
  const nudge = (): void => {
    if (typeof requestAnimationFrame !== 'function' || v.style.objectFit === 'fill') return;
    v.style.objectFit = 'fill';
    requestAnimationFrame(() => {
      v.style.objectFit = '';
    });
  };
  v.addEventListener('loadeddata', nudge);
  v.addEventListener('resize', nudge);
  return v;
}

function stopTracks(stream: MediaStream): void {
  for (const t of stream.getTracks()) t.stop();
}

/** Resolves once the video has decoded data (loadeddata), rejects after FIRST_FRAME_TIMEOUT_MS. */
function waitForFrames(v: HTMLVideoElement): Promise<void> {
  if (v.readyState >= HAVE_CURRENT_DATA) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      clearTimeout(timer);
      v.removeEventListener('loadeddata', onData);
      v.removeEventListener('error', onError);
    };
    const onData = (): void => {
      cleanup();
      resolve();
    };
    const onError = (): void => {
      cleanup();
      reject(new CameraError('unknown', 'The camera stream could not be played.'));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new CameraError('in_use', 'The camera did not deliver any picture. Try again or restart the browser.'));
    }, FIRST_FRAME_TIMEOUT_MS);
    v.addEventListener('loadeddata', onData);
    v.addEventListener('error', onError);
    // Some browsers only start loading after play() was requested.
    v.play().catch(() => undefined);
  });
}
