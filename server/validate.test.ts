import { describe, expect, it } from 'vitest';
import { DESCRIPTOR_LENGTH, MIN_PROTOCOL_VERSION, PROTOCOL_VERSION } from '../shared/constants';
import { MAX_RAW_NAME_LENGTH, parseClientMessage, validateClientMessage } from './validate';

const ok = (v: unknown) => {
  const r = validateClientMessage(v);
  if (!r.ok) throw new Error(`expected ok, got ${r.code}: ${r.message}`);
  return r.msg;
};
const fail = (v: unknown) => {
  const r = validateClientMessage(v);
  if (r.ok) throw new Error(`expected failure for ${JSON.stringify(v)}`);
  return r;
};
const sig = () => new Array<number>(DESCRIPTOR_LENGTH).fill(0.5);

describe('parseClientMessage', () => {
  it('rejects malformed JSON and non-objects with BAD_REQUEST', () => {
    for (const text of ['{', 'not json', '', '[]', 'null', '42', '"ping"']) {
      const r = parseClientMessage(text);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('BAD_REQUEST');
    }
  });

  it('parses a valid message', () => {
    expect(parseClientMessage('{"t":"ping","id":1,"clientTime":2}')).toEqual({ ok: true, msg: { t: 'ping', id: 1, clientTime: 2 } });
  });
});

describe('validateClientMessage', () => {
  it('accepts every protocol version in [MIN_PROTOCOL_VERSION, PROTOCOL_VERSION] and returns it (ADR-0034)', () => {
    expect(MIN_PROTOCOL_VERSION).toBe(1);
    expect(PROTOCOL_VERSION).toBe(3);
    for (let v = MIN_PROTOCOL_VERSION; v <= PROTOCOL_VERSION; v++) {
      expect(ok({ t: 'create', v, name: 'A' })).toEqual({ t: 'create', v, name: 'A' });
      expect(ok({ t: 'join', v, code: 'ABCD', name: 'A' })).toMatchObject({ v });
      expect(ok({ t: 'resume', v, code: 'ABCD', playerId: 'p', token: 't' })).toMatchObject({ v });
    }
    for (const v of [0, 4, 1.5, -1, '2', null, Number.NaN, Infinity]) {
      expect(fail({ t: 'join', v, code: 'ABCD', name: 'A' })).toMatchObject({
        code: 'VERSION_MISMATCH',
        message: `Protocol version mismatch (server speaks v${PROTOCOL_VERSION}). Please reload the page.`,
      });
    }
  });

  it('shot: bonus weapons and the optional bonus claim id', () => {
    expect(ok({ t: 'shot', seq: 1, weapon: 'nova', hit: null })).toEqual({ t: 'shot', seq: 1, weapon: 'nova', hit: null });
    expect(ok({ t: 'shot', seq: 1, weapon: 'blaster', hit: null, bonus: 7 })).toEqual({
      t: 'shot',
      seq: 1,
      weapon: 'blaster',
      hit: null,
      bonus: 7,
    });
    // A missing hit counts as null, so a claim without `hit` is fine.
    expect(ok({ t: 'shot', seq: 1, weapon: 'nova', bonus: 1 })).toEqual({ t: 'shot', seq: 1, weapon: 'nova', hit: null, bonus: 1 });
    // No `bonus` key when the client did not send one.
    expect('bonus' in ok({ t: 'shot', seq: 1, weapon: 'rail', hit: null })).toBe(false);
    for (const bonus of [0, -1, 1.5, '3', null, true, Number.MAX_SAFE_INTEGER + 2, {}]) {
      expect(fail({ t: 'shot', seq: 1, weapon: 'blaster', hit: null, bonus }).code).toBe('BAD_REQUEST');
    }
    // A claim cannot ride on a hit claim.
    expect(fail({ t: 'shot', seq: 1, weapon: 'blaster', hit: { targetId: 'p', zone: 'head', anchor: null }, bonus: 1 }).code).toBe(
      'BAD_REQUEST',
    );
    expect(fail({ t: 'shot', seq: 1, weapon: 'supernova', hit: null }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'shot', seq: 1, weapon: 'toString', hit: null }).code).toBe('BAD_REQUEST');
  });

  it('requires a string discriminator and a known type', () => {
    expect(fail({}).code).toBe('BAD_REQUEST');
    expect(fail({ t: 5 }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'explode' }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'toString' }).code).toBe('BAD_REQUEST');
  });

  it('create / join / resume check the protocol version', () => {
    expect(ok({ t: 'create', v: PROTOCOL_VERSION, name: 'A' })).toEqual({ t: 'create', v: PROTOCOL_VERSION, name: 'A' });
    expect(fail({ t: 'create', v: PROTOCOL_VERSION + 1, name: 'A' }).code).toBe('VERSION_MISMATCH');
    expect(fail({ t: 'create', name: 'A' }).code).toBe('VERSION_MISMATCH');
    expect(fail({ t: 'join', v: '1', code: 'ABCD', name: 'A' }).code).toBe('VERSION_MISMATCH');
    expect(fail({ t: 'resume', v: 0, code: 'ABCD', playerId: 'p', token: 't' }).code).toBe('VERSION_MISMATCH');
  });

  it('validates field types and lengths', () => {
    expect(fail({ t: 'create', v: PROTOCOL_VERSION, name: 7 }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'create', v: PROTOCOL_VERSION, name: 'x'.repeat(MAX_RAW_NAME_LENGTH + 1) }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'join', v: PROTOCOL_VERSION, name: 'A' }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'join', v: PROTOCOL_VERSION, code: 'A'.repeat(33), name: 'A' }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'resume', v: PROTOCOL_VERSION, code: 'ABCD', playerId: 'p' }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'resume', v: PROTOCOL_VERSION, code: 'ABCD', playerId: 'p', token: 'x'.repeat(129) }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'ready', ready: 'yes' }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'name' }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'kick', playerId: 3 }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'ping', id: '1', clientTime: 2 }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'ping', id: 1 }).code).toBe('BAD_REQUEST');
  });

  it('accepts the field-less commands and drops unknown extra fields', () => {
    for (const t of ['leave', 'start', 'end', 'lobby']) expect(ok({ t, junk: { deep: 1 } })).toEqual({ t });
    expect(ok({ t: 'join', v: PROTOCOL_VERSION, code: 'abcd', name: 'Bo', admin: true })).toEqual({
      t: 'join',
      v: PROTOCOL_VERSION,
      code: 'abcd',
      name: 'Bo',
    });
    expect(ok({ t: 'ready', ready: false })).toEqual({ t: 'ready', ready: false });
  });

  it('name: the character is optional and one of the known ones', () => {
    expect(ok({ t: 'name', name: 'Bo' })).toEqual({ t: 'name', name: 'Bo' });
    expect(ok({ t: 'name', name: 'Bo', look: 9 })).toEqual({ t: 'name', name: 'Bo', look: 9 });
    for (const look of [-1, 1.5, 10, 1e9, '1', null, [0]]) expect(fail({ t: 'name', name: 'Bo', look }).code).toBe('BAD_REQUEST');
  });

  it('team must be 0 or 1', () => {
    expect(ok({ t: 'team', team: 1 })).toEqual({ t: 'team', team: 1 });
    expect(fail({ t: 'team', team: 2 }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'team', team: '0' }).code).toBe('BAD_REQUEST');
  });

  it('signature: valid descriptor or null, swatch #RRGGBB or null', () => {
    expect(ok({ t: 'signature', signature: sig(), swatch: '#aabbcc' })).toEqual({ t: 'signature', signature: sig(), swatch: '#aabbcc', outfit: null });
    expect(ok({ t: 'signature', signature: null, swatch: null })).toEqual({ t: 'signature', signature: null, swatch: null, outfit: null });
    expect(fail({ t: 'signature', signature: sig().slice(1), swatch: null }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'signature', signature: [...sig().slice(1), 2], swatch: null }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'signature', signature: sig(), swatch: 'red' }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'signature', swatch: null }).code).toBe('BAD_REQUEST');
  });

  it('signature: the newer description is optional, and nothing else than 72 bytes as text', () => {
    const msg = { t: 'signature', signature: sig(), swatch: null };
    const outfit = `1:${'Ab+/'.repeat(24)}`;
    expect(ok({ ...msg, outfit })).toEqual({ ...msg, outfit });
    expect(ok({ ...msg, outfit: null })).toEqual({ ...msg, outfit: null });
    for (const wrong of ['', outfit.slice(0, -1), `${outfit}A`, `${outfit}\n`, outfit.replace('1:', '2:'), outfit.replace('/', '_'), outfit.replace('/', '='), 7, [], {}, true]) {
      expect(fail({ ...msg, outfit: wrong }).code).toBe('BAD_REQUEST');
    }
  });

  it('settings must be a valid patch', () => {
    expect(ok({ t: 'settings', settings: { mode: 'teams', killLimit: 20 } })).toEqual({ t: 'settings', settings: { mode: 'teams', killLimit: 20 } });
    expect(ok({ t: 'settings', settings: {} })).toEqual({ t: 'settings', settings: {} });
    expect(fail({ t: 'settings', settings: { durationSec: 1 } }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'settings', settings: { cheats: true } }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'settings' }).code).toBe('BAD_REQUEST');
  });

  it('shot: seq, weapon and hit claim', () => {
    expect(ok({ t: 'shot', seq: 0, weapon: 'blaster', hit: null })).toEqual({ t: 'shot', seq: 0, weapon: 'blaster', hit: null });
    // A missing hit is a miss.
    expect(ok({ t: 'shot', seq: 1, weapon: 'rifle' })).toEqual({ t: 'shot', seq: 1, weapon: 'rifle', hit: null });
    expect(ok({ t: 'shot', seq: 2, weapon: 'rail', hit: { targetId: 'p2', zone: 'head', anchor: { u: 0.1, v: -0.9 }, x: 1 } })).toEqual({
      t: 'shot',
      seq: 2,
      weapon: 'rail',
      hit: { targetId: 'p2', zone: 'head', anchor: { u: 0.1, v: -0.9 } },
    });
    expect(fail({ t: 'shot', seq: -1, weapon: 'rail', hit: null }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'shot', seq: 1.5, weapon: 'rail', hit: null }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'shot', seq: 1, weapon: 'bazooka', hit: null }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'shot', seq: 1, weapon: 'rail', hit: 'p2' }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'shot', seq: 1, weapon: 'rail', hit: { targetId: 'p2', zone: 'foot', anchor: null } }).code).toBe('BAD_REQUEST');
    expect(fail({ t: 'shot', seq: 1, weapon: 'rail', hit: { zone: 'head', anchor: null } }).code).toBe('BAD_REQUEST');
  });

  it('shot anchors are clamped or nulled instead of failing', () => {
    const anchorOf = (anchor: unknown) => {
      const m = ok({ t: 'shot', seq: 1, weapon: 'blaster', hit: { targetId: 'p', zone: 'torso', anchor } });
      return m.t === 'shot' ? m.hit?.anchor : undefined;
    };
    expect(anchorOf({ u: 12, v: -7 })).toEqual({ u: 4, v: -4 });
    expect(anchorOf({ u: 'a', v: 0 })).toBeNull();
    expect(anchorOf(undefined)).toBeNull();
    expect(anchorOf([1, 2])).toBeNull();
    // 1e999 parses to Infinity -> null
    const r = parseClientMessage('{"t":"shot","seq":1,"weapon":"rail","hit":{"targetId":"p","zone":"head","anchor":{"u":1e999,"v":0}}}');
    expect(r.ok && r.msg.t === 'shot' ? r.msg.hit?.anchor : 'x').toBeNull();
  });
});
