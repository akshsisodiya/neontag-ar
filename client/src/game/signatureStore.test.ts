import { describe, expect, it } from 'vitest';
import { DESCRIPTOR_LENGTH } from '../../../shared/constants';
import {
  clearSavedSignature,
  isOldScan,
  isValidSignature,
  loadSavedSignature,
  saveSignature,
  scanToSend,
  SCAN_MAX_AGE_MS,
  signatureMessage,
  wantsBetterScan,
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

const OUTFIT = `1:${'Ab+/'.repeat(24)}`;
const OTHER = `1:${'A'.repeat(96)}`;

describe('signatureStore', () => {
  it('round-trips a signature through storage', () => {
    const st = memoryStorage();
    expect(saveSignature({ signature: SIG, swatch: '#141414' }, st)).toBe(true);
    expect(st.data.has(SIGNATURE_STORAGE_KEY)).toBe(true);
    expect(loadSavedSignature(st)).toEqual({ signature: SIG, outfit: null, swatch: '#141414', savedAt: expect.any(Number) as number });
    clearSavedSignature(st);
    expect(loadSavedSignature(st)).toBeNull();
  });

  it('knows the age of a scan; one without an age, or from the future, counts as old', () => {
    const st = memoryStorage();
    saveSignature({ signature: SIG, swatch: '#141414' }, st);
    const saved = loadSavedSignature(st)!;
    const { savedAt } = saved;
    expect([0, SCAN_MAX_AGE_MS - 1, SCAN_MAX_AGE_MS, -1].map((age) => isOldScan(saved, savedAt + age))).toEqual([false, false, true, true]);
    for (const age of [undefined, null, 'x']) {
      st.data.set(SIGNATURE_STORAGE_KEY, JSON.stringify({ signature: SIG, swatch: '#141414', savedAt: age }));
      expect(isOldScan(loadSavedSignature(st)!)).toBe(true);
    }
  });

  it('keeps the newer description, and the rest of the scan when that one is not valid', () => {
    const st = memoryStorage();
    saveSignature({ signature: SIG, outfit: OUTFIT, swatch: '#141414' }, st);
    expect(loadSavedSignature(st)?.outfit).toBe(OUTFIT);
    for (const outfit of ['2:abc', 5, {}, OUTFIT.slice(1)]) {
      st.data.set(SIGNATURE_STORAGE_KEY, JSON.stringify({ signature: SIG, outfit, swatch: '#141414', savedAt: 5 }));
      expect(loadSavedSignature(st)).toEqual({ signature: SIG, outfit: null, swatch: '#141414', savedAt: 5 });
    }
  });

  it('is sent again for the newer description, but not to a server that does not know it', () => {
    const saved = { signature: SIG, outfit: OUTFIT, swatch: '#141414', savedAt: 1000 };
    const send = (outfit: string | null | undefined, scan = saved): boolean => scanToSend(scan, { signature: SIG, outfit }, 2000) !== null;
    expect([send(null), send(OTHER), send(OUTFIT), send(undefined)]).toEqual([true, true, false, false]);
    const old = { ...saved, outfit: null } as unknown as typeof saved;
    expect([send(null, old), send(OTHER, old), send(undefined, old)]).toEqual([false, false, false]);
    expect(signatureMessage(saved)).toEqual({ t: 'signature', signature: SIG, swatch: '#141414', outfit: OUTFIT });
  });

  it('suggests a new scan for one without the newer description, where the server knows it', () => {
    const wants = (signature: number[] | null, outfit?: string | null): boolean => wantsBetterScan({ signature, outfit });
    expect([wants(SIG, null), wants(SIG, OUTFIT), wants(SIG, undefined), wants(null, null), wantsBetterScan(null)]).toEqual([true, false, false, false, false]);
  });

  it('is sent when the server has no scan or another one, not when it is the same or too old', () => {
    const saved = { signature: SIG, outfit: null, swatch: '#141414', savedAt: 1000 };
    const rounded = SIG.map((v) => Math.round(v * 1e4) / 1e4);
    expect(scanToSend(saved, { signature: null }, 2000)).toBe(saved);
    expect(scanToSend(saved, { signature: [...SIG].reverse() }, 2000)).toBe(saved);
    expect(scanToSend(saved, { signature: rounded }, 2000)).toBeNull();
    expect(scanToSend(saved, null, 1000 + SCAN_MAX_AGE_MS)).toBeNull();
    expect(scanToSend(null, null, 2000)).toBeNull();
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
