// server/ids.ts without Node's crypto, and always the same ids and room code.

export interface IdSource { playerId(): string; token(): string; roomCode(): string }
let n = 0;
export const cryptoIds: IdSource = {
  playerId: () => `player-${++n}`,
  token: () => `token-${String(++n).padStart(18, '0')}`,
  roomCode: () => 'Y5WK',
};
export const safeEqual = (a: string, b: string): boolean => a === b;
