import type { SlotLock } from '../logic';

/**
 * The app has exactly one window, so nobody else can hold its room slot (ADR-0039 needs Web Locks for browser tabs).
 * With this lock RoomStore takes the slot back after the app was closed or killed.
 */
export const singleWindowSlotLock: SlotLock = {
  claim: () => Promise.resolve('held'),
  release: () => undefined,
};
