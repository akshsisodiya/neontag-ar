import { describe, expect, it, vi } from 'vitest';
import { accountRequest } from './accountRequest';

const answer = (status: number, text: string | null) => vi.fn<typeof fetch>(async () => new Response(text, { status }));

describe('accountRequest', () => {
  it('sends JSON in the default mode, so that the browser names the origin', async () => {
    const f = answer(200, '{"revocation":"done"}');
    expect(await accountRequest(f)('DELETE', '/api/account', { confirm: true })).toEqual({ status: 200, body: { revocation: 'done' } });
    const [path, init] = f.mock.calls[0];
    expect(path).toBe('/api/account');
    expect(init).toMatchObject({ method: 'DELETE', body: '{"confirm":true}', headers: { 'Content-Type': 'application/json' }, cache: 'no-store' });
    expect(init).not.toHaveProperty('mode');
  });

  it('a GET has no body and no content type', async () => {
    const f = answer(200, '{}');
    await accountRequest(f)('GET', '/api/account');
    expect(f.mock.calls[0][1]).not.toHaveProperty('body');
    expect(f.mock.calls[0][1]).not.toHaveProperty('headers');
  });

  it('an empty answer or a page is no JSON', async () => {
    expect(await accountRequest(answer(204, null))('POST', '/api/auth/signout', {})).toEqual({ status: 204, body: null });
    expect(await accountRequest(answer(200, '<!doctype html>'))('GET', '/api/auth/options')).toEqual({ status: 200, body: null });
  });

  it('gives up after the time', async () => {
    const silent: typeof fetch = (_url, init) =>
      new Promise((_ok, fail) => init?.signal?.addEventListener('abort', () => fail(new Error('aborted'))));
    await expect(accountRequest(silent, 5)('GET', '/api/account')).rejects.toThrow('aborted');
  });
});
