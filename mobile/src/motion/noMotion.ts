import type { MotionSensorApi } from '../logic';

/** No motion sensor: targets move on the screen instead of standing in the room (ADR-0031), and nothing about movement is ever sent. */
export const noMotion: MotionSensorApi = {
  state: 'unavailable',
  permission: 'unknown',
  needsGesture: false,
  request: () => Promise.resolve('unavailable'),
  start: () => undefined,
  stop: () => undefined,
  clearSamples: () => undefined,
  readPose: () => false,
  screenAngle: () => 90,
};
