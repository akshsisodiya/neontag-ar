// Friendly texts for server error codes and `left` reasons.

import { MAX_PLAYERS } from '../../../shared/constants';
import type { ErrorCode } from '../../../shared/protocol';
import type { RoomEndReason } from '../types';

export function friendlyError(code: ErrorCode): string {
  switch (code) {
    case 'ROOM_NOT_FOUND':
      return 'No room with that code';
    case 'ROOM_FULL':
      return `That room is full (${MAX_PLAYERS} players max)`;
    case 'BAD_REQUEST':
      return 'The server did not understand that request';
    case 'NOT_HOST':
      return 'Only the host can do that';
    case 'INVALID_STATE':
      return 'Not possible right now';
    case 'NOT_IN_ROOM':
      return 'You are not in a room any more';
    case 'RATE_LIMITED':
      return 'Too many attempts — wait a moment and try again';
    case 'SESSION_EXPIRED':
      return 'Your previous game session has expired';
    case 'VERSION_MISMATCH':
      return 'A new version of Light Ops is available — reload the page';
    case 'SERVER_FULL':
      return 'The server is full — try again in a minute';
  }
}

/** Shown at once when the server closes the connection to restart. */
export const SERVER_RESTART_TEXT = 'The server is updating, so this room has ended. Reconnecting…';

export function leftMessage(reason: RoomEndReason, code: string | null): { text: string; kind: 'info' | 'error' } {
  const room = code ? `room ${code}` : 'the room';
  switch (reason) {
    case 'left':
      return { text: `You left ${room}`, kind: 'info' };
    case 'kicked':
      return { text: `The host removed you from ${room}`, kind: 'error' };
    case 'replaced':
      return { text: 'You opened this game on another tab or device', kind: 'info' };
    case 'expired':
      return { text: `You were away too long — your place in ${room} is gone`, kind: 'error' };
    case 'restarted':
      return { text: `The server was updated and ${room} has ended. Please create a new room`, kind: 'info' };
  }
}
