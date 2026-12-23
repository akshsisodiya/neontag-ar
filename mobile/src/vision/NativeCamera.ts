// The camera for the app's screens: CameraController of client/src/types.ts without the <video> element.

import type { CameraStateEvent, NeonTagVisionSpec } from '../../modules/neontag-native/src';
import type { CameraController, CameraErrorCode, FacingMode } from '../logic';

export type CameraPort = Pick<
  NeonTagVisionSpec,
  'getCameraPermission' | 'requestCameraPermission' | 'startCamera' | 'stopCamera' | 'onCameraState'
>;

/** 'blocked': the system no longer shows its dialog, only the phone's settings can change it. */
export type CameraPermission = 'granted' | 'denied' | 'blocked';

/** 'interrupted': the system took the camera away (call, app in the background); it comes back by itself. */
export type CameraState = 'off' | 'starting' | 'running' | 'interrupted' | 'failed';

const CODES: readonly CameraErrorCode[] = ['denied', 'not_found', 'in_use', 'unsupported'];

export class NativeCameraError extends Error {
  constructor(
    readonly code: CameraErrorCode,
    message: string,
    /** With code 'denied': offer the phone's settings instead of asking again. */
    readonly blocked = false,
  ) {
    super(message);
    this.name = 'NativeCameraError';
  }
}

export function toCameraCode(code: unknown): CameraErrorCode {
  return CODES.find((c) => c === code) ?? 'unknown';
}

/** A newer start() or a stop() replaced this start(): not a failure to show. */
export class CameraCancelled extends Error {
  constructor() {
    super('camera start was replaced');
    this.name = 'CameraCancelled';
  }
}

function toPermission(raw: string): CameraPermission {
  return raw === 'granted' || raw === 'blocked' ? raw : 'denied';
}

function errorCode(err: unknown): unknown {
  return typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
}

export class NativeCamera implements Omit<CameraController, 'video'> {
  private _facing: FacingMode = 'environment';
  private _state: CameraState = 'off';
  private width = 0;
  private height = 0;
  private request = 0;
  private readonly listeners = new Set<(state: CameraState, error: NativeCameraError | null) => void>();

  constructor(private readonly native: CameraPort) {
    native.onCameraState((ev) => this.onNativeState(ev));
  }

  get facing(): FacingMode {
    return this._facing;
  }
  get state(): CameraState {
    return this._state;
  }
  /** Frames are arriving. */
  get active(): boolean {
    return this._state === 'running';
  }
  get videoWidth(): number {
    return this.width;
  }
  get videoHeight(): number {
    return this.height;
  }
  get permission(): CameraPermission {
    return toPermission(this.native.getCameraPermission());
  }

  /** Asks for permission when needed. Throws NativeCameraError, or CameraCancelled after a newer start() / stop(). */
  async start(facing: FacingMode): Promise<void> {
    if (this._state === 'running' && this._facing === facing) return;
    const request = ++this.request;
    this.setState('starting');
    try {
      let permission = this.permission;
      if (permission !== 'granted') permission = toPermission(await this.native.requestCameraPermission());
      if (request !== this.request) throw new CameraCancelled();
      if (permission !== 'granted') throw new NativeCameraError('denied', 'camera permission denied', permission === 'blocked');
      const info = await this.native.startCamera(facing);
      if (request !== this.request) throw new CameraCancelled();
      this._facing = info.facing === 'user' ? 'user' : 'environment';
      this.width = info.width;
      this.height = info.height;
      this.setState('running');
    } catch (err) {
      if (request !== this.request || errorCode(err) === 'cancelled') throw new CameraCancelled();
      const failure =
        err instanceof NativeCameraError
          ? err
          : new NativeCameraError(toCameraCode(errorCode(err)), err instanceof Error ? err.message : String(err));
      this.setState('failed', failure);
      throw failure;
    }
  }

  stop(): void {
    this.request++;
    if (this._state === 'off') return;
    this.native.stopCamera();
    this.setState('off');
  }

  /** `error` is set with 'failed'. */
  onState(cb: (state: CameraState, error: NativeCameraError | null) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private onNativeState(ev: CameraStateEvent): void {
    // start() reports its own result; events after stop() are late.
    if (this._state === 'off' || this._state === 'starting') return;
    if (ev.state === 'failed') this.setState('failed', new NativeCameraError(toCameraCode(ev.code), ev.message));
    else if (ev.state === 'running' || ev.state === 'interrupted') this.setState(ev.state);
  }

  private setState(state: CameraState, error: NativeCameraError | null = null): void {
    if (this._state === state) return;
    this._state = state;
    for (const cb of [...this.listeners]) cb(state, error);
  }
}
