import { describe, expect, it } from 'vitest';
import { AssetError, errorMessage } from './visionProtocol';

describe('errorMessage', () => {
  it('uses the message of an Error, or its name when the message is empty', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    const e = new TypeError('');
    expect(errorMessage(e)).toBe('TypeError');
  });

  it('passes strings through', () => {
    expect(errorMessage('plain text')).toBe('plain text');
  });

  it('describes DOM events (failed script loads) instead of printing [object Event]', () => {
    expect(errorMessage(new Event('error'))).toBe('failed to load a resource');
  });

  it('serializes plain values and survives circular objects', () => {
    expect(errorMessage({ code: 3 })).toBe('{"code":3}');
    expect(errorMessage(42)).toBe('42');
    expect(errorMessage(undefined)).toBe('undefined');
    const circular: { self?: unknown } = {};
    circular.self = circular;
    expect(errorMessage(circular)).toBe('[object Object]');
  });
});

describe('AssetError', () => {
  it('is an Error with its own name, so callers can tell asset failures apart', () => {
    const err = new AssetError('could not download the pose model');
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(AssetError);
    expect(err.name).toBe('AssetError');
    expect(errorMessage(err)).toBe('could not download the pose model');
  });
});
