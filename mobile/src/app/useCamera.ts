// The camera while a screen is shown: starts it, reports its state, stops it when the screen goes away.

import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import type { FacingMode } from '../logic';
import type { CameraState, NativeCamera, NativeCameraError } from '../vision';

export interface CameraSession {
  state: CameraState;
  error: NativeCameraError | null;
  /** Tries again after a failure. */
  retry(): void;
}

export function useCamera(camera: NativeCamera, facing: FacingMode): CameraSession {
  const [now, setNow] = useState<{ state: CameraState; error: NativeCameraError | null }>({ state: 'starting', error: null });

  const start = useCallback(() => {
    // Failures arrive through onState; a start that was replaced by a newer one is not a failure.
    camera.start(facing).catch(() => undefined);
  }, [camera, facing]);

  // Before the effect that starts the camera, so no state is missed.
  useEffect(() => {
    const off = camera.onState((state, error) => setNow({ state, error }));
    return () => {
      off();
      camera.stop();
    };
  }, [camera]);

  useEffect(() => {
    start();
    const sub = AppState.addEventListener('change', (s) => {
      // Back from the phone's settings, or from the app that was using the camera.
      if (s === 'active' && camera.state === 'failed' && camera.permission === 'granted') start();
    });
    return () => sub.remove();
  }, [camera, start]);

  return {
    ...now,
    retry: () => {
      if (camera.state === 'failed') start();
    },
  };
}
