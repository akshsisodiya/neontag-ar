// Camera + pose detection while a screen is shown: starts both, reports their state, stops both when it goes away.

import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { FULL_FRAME, type FacingMode } from '../logic';
import type { CameraState, NativeCameraError } from '../vision';
import type { Services } from './services';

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
  const [cameraNow, setCameraNow] = useState<{ state: CameraState; error: NativeCameraError | null }>({ state: 'starting', error: null });
  const [detector, setDetector] = useState<DetectorState>('loading');

  const startCamera = useCallback(() => {
    // Failures arrive through onState; a start that was replaced by a newer one is not a failure.
    camera.start(facing).catch(() => undefined);
  }, [camera, facing]);

  const loadDetector = useCallback(() => {
    setDetector('loading');
    vision.init().then(
      () => setDetector('ready'),
      () => setDetector('failed'),
    );
  }, [vision]);

  // Before the effect that starts the camera, so no state is missed.
  useEffect(() => {
    const offCamera = camera.onState((state, error) => setCameraNow({ state, error }));
    const offVision = vision.onError(() => setDetector('failed'));
    return () => {
      offCamera();
      offVision();
      vision.stop();
      camera.stop();
    };
  }, [camera, vision]);

  useEffect(() => {
    vision.setCrop(FULL_FRAME);
    vision.start();
    loadDetector();
  }, [vision, loadDetector]);

  useEffect(() => {
    startCamera();
    const sub = AppState.addEventListener('change', (s) => {
      // Back from the phone's settings, or from the app that was using the camera.
      if (s === 'active' && camera.state === 'failed' && camera.permission === 'granted') startCamera();
    });
    return () => sub.remove();
  }, [camera, startCamera]);

  return {
    facing,
    flip: useCallback(() => setFacing((f) => (f === 'user' ? 'environment' : 'user')), []),
    camera: cameraNow.state,
    cameraError: cameraNow.error,
    detector,
    running: cameraNow.state === 'running' && detector === 'ready',
    retry: () => {
      if (camera.state === 'failed') startCamera();
      if (detector === 'failed') loadDetector();
    },
  };
}
