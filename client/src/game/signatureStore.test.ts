import { describe, expect, it } from 'vitest';
import { DESCRIPTOR_LENGTH } from '../../../shared/constants';
import {
  clearSavedSignature,
  isValidSignature,
  loadSavedSignature,
  saveSignature,
  SIGNATURE_STORAGE_KEY,
  type SignatureStorage,
} from './signatureStore';

function memoryStorage(): SignatureStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, String(v));
    },
    removeItem: (k) => {
      data.delete(k);
    },
  };
}

const SIG = Array.from({ length: DESCRIPTOR_LENGTH }, (_, i) => (i === 3 ? 0.6 : i === 30 ? 1 : 0.4 / (DESCRIPTOR_LENGTH - 2)));

describe('signatureStore', () => {
  it('round-trips a signature through storage', () => {
    const st = memoryStorage();
    expect(saveSignature({ signature: SIG, swatch: '#141414' }, st)).toBe(true);
    expect(st.data.has(SIGNATURE_STORAGE_KEY)).toBe(true);
    expect(loadSavedSignature(st)).toEqual({ signature: SIG, swatch: '#141414' });
    clearSavedSignature(st);
    expect(loadSavedSignature(st)).toBeNull();
  });

  it('rejects invalid signatures and swatches', () => {
    const st = memoryStorage();
    expect(saveSignature({ signature: SIG.slice(1), swatch: '#141414' }, st)).toBe(false);
    expect(saveSignature({ signature: SIG.map((v, i) => (i === 0 ? 2 : v)), swatch: '#141414' }, st)).toBe(false);
    expect(saveSignature({ signature: SIG, swatch: 'red' }, st)).toBe(false);
    expect(st.data.size).toBe(0);
    expect(isValidSignature(SIG)).toBe(true);
    expect(isValidSignature([...SIG.slice(1), Number.NaN])).toBe(false);
  });

  it('returns null for missing, corrupt or tampered data and when storage is unavailable', () => {
    const st = memoryStorage();
    expect(loadSavedSignature(st)).toBeNull();
    st.data.set(SIGNATURE_STORAGE_KEY, '{not json');
    expect(loadSavedSignature(st)).toBeNull();
    st.data.set(SIGNATURE_STORAGE_KEY, JSON.stringify({ signature: [1, 2], swatch: '#000000' }));
    expect(loadSavedSignature(st)).toBeNull();
    st.data.set(SIGNATURE_STORAGE_KEY, 'null');
    expect(loadSavedSignature(st)).toBeNull();
    expect(loadSavedSignature(null)).toBeNull();
    expect(saveSignature({ signature: SIG, swatch: '#141414' }, null)).toBe(false);
    const throwing: SignatureStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(loadSavedSignature(throwing)).toBeNull();
    expect(saveSignature({ signature: SIG, swatch: '#141414' }, throwing)).toBe(false);
    expect(() => clearSavedSignature(throwing)).not.toThrow();
  });
});
