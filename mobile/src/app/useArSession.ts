// Camera + pose detection while a screen is shown: starts both, reports their state, stops both when it goes away.

import { useCallback, useEffect, useState } from 'react';
import { FULL_FRAME, type FacingMode } from '../logic';
import type { CameraState, NativeCameraError } from '../vision';
import type { Services } from './services';
import { useCamera } from './useCamera';

export type DetectorState = 'loading' | 'ready' | 'failed';

export interface ArSession {
  facing: FacingMode;
  flip(): void;
  camera: CameraState;
  cameraError: NativeCameraError | null;
  detector: DetectorState;
  /** Frames are arriving and being analysed. */
  running: boolean;
  /** Tries again whatever failed. */
  retry(): void;
}

export function useArSession({ camera, vision }: Services, initial: FacingMode): ArSession {
  const [facing, setFacing] = useState<FacingMode>(initial);
  const [detector, setDetector] = useState<DetectorState>('loading');

  const loadDetector = useCallback(() => {
    setDetector('loading');
    vision.init().then(
      () => setDetector('ready'),
      () => setDetector('failed'),
    );
  }, [vision]);

  // Before useCamera(), so the detection stops before the camera does.
  useEffect(() => {
    const off = vision.onError(() => setDetector('failed'));
    return () => {
      off();
      vision.stop();
    };
  }, [vision]);

  useEffect(() => {
    vision.setCrop(FULL_FRAME);
    vision.start();
    loadDetector();
  }, [vision, loadDetector]);

  const { state, error, retry } = useCamera(camera, facing);

  return {
    facing,
    flip: useCallback(() => setFacing((f) => (f === 'user' ? 'environment' : 'user')), []),
    camera: state,
    cameraError: error,
    detector,
    running: state === 'running' && detector === 'ready',
    retry: () => {
      retry();
      if (detector === 'failed') loadDetector();
    },
  };
}
