// Encryption of what leaves the server's memory: the state of a sign-in (cookie) and Apple's refresh token (database). ADR-0059.

import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

const VERSION = 1;
const IV = 12;
const TAG = 16;

export type SealPurpose = 'flow' | 'apple-token';

/** One secret, one key per purpose: a cookie never opens as a token and the other way round. */
export class Sealer {
  private readonly keys = new Map<string, Buffer>();

  constructor(private readonly secret: Buffer) {}

  seal(purpose: SealPurpose, text: string): Buffer {
    const iv = randomBytes(IV);
    const cipher = createCipheriv('aes-256-gcm', this.key(purpose), iv, { authTagLength: TAG });
    cipher.setAAD(Buffer.from(purpose));
    const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]);
  }

  /** null: changed, for another purpose, or sealed with another AUTH_SECRET. */
  open(purpose: SealPurpose, sealed: Buffer): string | null {
    if (sealed.length < 1 + IV + TAG || sealed[0] !== VERSION) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key(purpose), sealed.subarray(1, 1 + IV), { authTagLength: TAG });
      decipher.setAAD(Buffer.from(purpose));
      decipher.setAuthTag(sealed.subarray(1 + IV, 1 + IV + TAG));
      return Buffer.concat([decipher.update(sealed.subarray(1 + IV + TAG)), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }

  /** Recognises an Apple ID again without storing it. */
  subjectHash(subject: string): Buffer {
    return createHmac('sha256', this.key('apple-subject')).update(subject).digest();
  }

  private key(info: string): Buffer {
    let key = this.keys.get(info);
    if (!key) {
      key = Buffer.from(hkdfSync('sha256', this.secret, '', info, 32));
      this.keys.set(info, key);
    }
    return key;
  }
}
