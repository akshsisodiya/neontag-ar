import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SIGN_IN_RESULTS, type AuthOptions } from '../../../shared/account';
import type { AccountState } from '../state/AccountStore';
import { accountView, checkedResult, keepRoomCode, takeRoomCode, takeSignInResult } from './accountView';

const options = (status: AuthOptions['status']): AuthOptions => ({ v: 1, status, providers: status === 'ready' ? ['apple', 'google'] : [] });
const guest = (o: AuthOptions | null): AccountState => ({ options: o, account: null, unsaved: false });
const member = (o: AuthOptions | null, unsaved = false): AccountState => ({ options: o, account: { provider: 'google' }, unsaved });

describe('accountView', () => {
  it('shows a guest nothing unless the server offers sign-in', () => {
    for (const o of [null, options('off'), options('down')]) expect(accountView(guest(o), false)).toEqual({ kind: 'none' });
    expect(accountView(guest(options('ready')), false)).toEqual({ kind: 'sign-in', providers: ['apple', 'google'] });
  });

  it('does not send somebody away from a room', () => {
    expect(accountView(guest(options('ready')), true)).toEqual({ kind: 'none' });
    expect(accountView(member(options('ready')), true)).toMatchObject({ kind: 'profile' });
  });

  it('keeps showing the account while the server does not answer', () => {
    const note = (s: AccountState) => accountView(s, false);
    expect(note(member(options('ready')))).toEqual({ kind: 'profile', provider: 'google', note: 'saved' });
    expect(note(member(options('ready'), true))).toMatchObject({ note: 'unsaved' });
    expect(note(member(options('down'), true))).toMatchObject({ note: 'down' });
    expect(note(member(null))).toMatchObject({ note: 'down' });
  });
});

describe('the way back from Apple or Google', () => {
  it('takes the result out of the address and leaves the rest', () => {
    const p = new URLSearchParams('room=ABCD&signin=cancelled');
    expect([takeSignInResult(p), p.toString()]).toEqual(['cancelled', 'room=ABCD']);
    expect(takeSignInResult(p)).toBeNull();
    expect(SIGN_IN_RESULTS.map((r) => takeSignInResult(new URLSearchParams(`signin=${r}`)))).toEqual([...SIGN_IN_RESULTS]);
    expect(takeSignInResult(new URLSearchParams('signin=<b>'))).toBe('failed');
  });

  it('does not believe "ok" without the server', () => {
    expect(checkedResult('ok', true, member(options('ready')))).toBe('ok');
    expect(checkedResult('ok', false, guest(options('ready')))).toBe('failed');
    expect(checkedResult('ok', false, guest(null))).toBe('unavailable');
    expect(checkedResult('busy', false, guest(options('ready')))).toBe('busy');
  });

  it('brings a typed room code back once, and only a real one', () => {
    const items = new Map<string, string>();
    const storage = { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k) };
    keepRoomCode(storage, 'K7QX');
    expect([takeRoomCode(storage), takeRoomCode(storage)]).toEqual(['K7QX', '']);
    keepRoomCode(storage, 'K7');
    expect(takeRoomCode(storage)).toBe('');
    keepRoomCode(storage, 'K7QX');
    keepRoomCode(storage, '');
    expect(takeRoomCode(storage)).toBe('');
    expect(takeRoomCode(null)).toBe('');
  });
});

describe('the logos', () => {
  const dir = new URL('../assets/signin/', import.meta.url);
  it('Google: the official file, unchanged', () => {
    const hash = createHash('sha256').update(readFileSync(new URL('google-g.png', dir))).digest('hex');
    expect(hash).toBe('549a81cda776769840f37f184d34eb673ff9e5c0671c67172818e91273753e1a');
  });
  // Shows as "skipped" until somebody adds the file: see assets/signin/README.md. Needed before sign-in is switched on.
  it.skipIf(!existsSync(new URL('apple-logo-text-black.svg', dir)))('Apple: the official file is there', () => {
    expect(readFileSync(new URL('apple-logo-text-black.svg', dir), 'utf8')).toContain('<svg');
  });
});
