// CONTRACT FILE: camera + pose detection, implemented in Kotlin (android/) and Swift (ios/). The rules both platforms
// follow are in docs/design/native-app.md, "Vision contract". App code uses mobile/src/vision, not this module.

import type { CodegenTypes, TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export type CameraInfo = {
  /** 'environment' | 'user' */
  facing: string;
  /** Size of the upright (display-oriented) camera frame that landmarks refer to, px. */
  width: CodegenTypes.Int32;
  height: CodegenTypes.Int32;
};

export type DetectorOptions = {
  /** 'lite' | 'full' */
  model: string;
  /** 1..8 */
  maxPoses: CodegenTypes.Int32;
  /** Longest side (px) of the image handed to the detector. */
  detectMaxSize: CodegenTypes.Int32;
  /** 'auto' | 'GPU' | 'CPU' */
  delegate: string;
};

export type DetectorInfo = {
  /** 'GPU' | 'CPU' */
  delegate: string;
  model: string;
};

export type NativeFailure = {
  code: string;
  message: string;
};

export type CameraStateEvent = {
  /** 'running' | 'interrupted' | 'failed' */
  state: string;
  /** Camera error code (see startCamera) for 'failed', else ''. */
  code: string;
  message: string;
};

export interface Spec extends TurboModule {
  /** Milliseconds on the monotonic clock that frame capture times use. */
  nowMs(): number;

  /** 'granted' | 'denied' (may be asked again or was never asked) | 'blocked' (only the system settings can change it). */
  getCameraPermission(): string;
  /** Shows the system dialog when it can be shown; resolves with the same values. */
  requestCameraPermission(): Promise<string>;

  /**
   * Starts or switches the camera; resolves once frames arrive. Rejects with code 'denied' | 'not_found' | 'in_use' |
   * 'unsupported' | 'unknown'. Superseded by a later startCamera / stopCamera: rejects with 'cancelled'.
   */
  startCamera(facing: string): Promise<CameraInfo>;
  stopCamera(): void;

  /**
   * Loads the pose model (bundled with the app), GPU first with CPU fallback. While a detector is loaded, another model
   * replaces it only once it is ready; when that fails the old one stays. Rejects with 'model_missing' | 'detector_failed'.
   */
  loadDetector(options: DetectorOptions): Promise<DetectorInfo>;
  releaseDetector(): void;

  /** Analyse camera frames from now on (new scene: tracking is reset). `generation` comes back in every frame. */
  startDetection(generation: CodegenTypes.Int32): void;
  stopDetection(): void;
  /** Region of the upright camera frame to analyse, normalized and already validated. */
  setCrop(x: number, y: number, w: number, h: number): void;

  /**
   * Copies the newest unread result into `target` (layout: cpp/neontag_frame.h) and returns the number of bytes written;
   * 0 = nothing new. Allows the next onFrameReady.
   */
  readFrame(target: ArrayBuffer): number;

  /** A result is waiting. Sent once, then not again before readFrame: a slow JS thread skips frames, never queues them. */
  readonly onFrameReady: CodegenTypes.EventEmitter<void>;
  /** Detection stopped for good although loadDetector had succeeded. */
  readonly onDetectorError: CodegenTypes.EventEmitter<NativeFailure>;
  readonly onCameraState: CodegenTypes.EventEmitter<CameraStateEvent>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NeonTagVision');
