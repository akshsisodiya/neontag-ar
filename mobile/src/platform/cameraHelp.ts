import type { CameraErrorCode } from '../logic';

export interface CameraHelp {
  title: string;
  text: string;
  /** Only the phone's settings can help. */
  settings: boolean;
  retryLabel: string;
}

/** The native counterpart of cameraHelp() in client/src/game/hudFormat.ts, whose texts are about browsers. */
export function nativeCameraHelp(code: CameraErrorCode, blocked: boolean): CameraHelp {
  switch (code) {
    case 'denied':
      return blocked
        ? {
            title: 'Camera access is off',
            text: 'Light Ops finds the other players in the camera picture. Allow the camera in the phone’s settings, then come back.',
            settings: true,
            retryLabel: 'Try again',
          }
        : {
            title: 'Light Ops needs the camera',
            text: 'It finds the other players in the camera picture. The picture never leaves your phone.',
            settings: false,
            retryLabel: 'Allow camera',
          };
    case 'not_found':
      return { title: 'No camera found', text: 'This phone has no camera on that side, or it is switched off in the settings.', settings: false, retryLabel: 'Try again' };
    case 'in_use':
      return { title: 'Camera is busy', text: 'Another app is using the camera. Close it and try again.', settings: false, retryLabel: 'Try again' };
    case 'unsupported':
      return { title: 'Camera not supported', text: 'Light Ops cannot use this phone’s camera.', settings: false, retryLabel: 'Try again' };
    default:
      return { title: 'Camera problem', text: 'The camera could not be started. Try again, or restart the app.', settings: false, retryLabel: 'Try again' };
  }
}
