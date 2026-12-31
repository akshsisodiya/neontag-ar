// server/addressLimits.ts hashes client addresses; in the preview nobody has one.
const none = (): never => {
  throw new Error('not in the preview');
};
export const createHmac = none;
export const randomBytes = (n: number): Uint8Array => new Uint8Array(n);
