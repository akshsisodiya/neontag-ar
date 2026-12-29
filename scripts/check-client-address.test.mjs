import { describe, expect, it } from 'vitest';
import { check } from './check-client-address.mjs';

const server = (client) => async (_url, { headers }) => {
  const c = client(headers);
  return typeof c === 'number' ? { ok: false, status: c } : { ok: true, json: async () => ({ ok: true, client: c }) };
};
const run = (client) => check('https://game.example', server(client));

describe('check-client-address', () => {
  it('good: forged headers do nothing or are refused on the way', async () => {
    const r = await run((h) => (h['CF-Connecting-IP'] ? 403 : { source: 'header', group: 'aaaa' }));
    expect(r.ok).toBe(true);
    expect(r.lines.join('\n')).toContain('refused on the way (403)');
  });

  it('bad: a forged header changes the group, or the address is unknown', async () => {
    expect((await run((h) => ({ source: 'forwarded', group: h['X-Forwarded-For'] ? 'bbbb' : 'aaaa' }))).ok).toBe(false);
    expect((await run(() => ({ source: 'unknown', group: null }))).ok).toBe(false);
  });

  it.each([502, 503, 429])('cannot tell: %i on a forged request is not a refusal', async (status) => {
    const r = await run((h) => (h['X-Forwarded-For'] ? status : { source: 'header', group: 'aaaa' }));
    expect(r.ok).toBeNull();
    expect(r.lines.join('\n')).toContain('Run the check again');
  });

  it('cannot tell: an old server, an error, an address that changes by itself', async () => {
    expect((await run(() => undefined)).ok).toBeNull();
    expect((await run(() => 502)).ok).toBeNull();
    let n = 0;
    expect((await run(() => ({ source: 'header', group: String(n++) }))).ok).toBeNull();
  });
});
