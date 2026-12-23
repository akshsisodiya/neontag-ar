import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { deployFailed, liveCommit, waitForWeb } from './wait-for-web.mjs';

const [A, B, C] = ['a', 'b', 'c'].map((x) => x.repeat(40)); // A is older than B, B older than C

/** Runs waitForWeb for B on a clock without waiting; `answers` are what the server says, the last one stays. */
function wait(answers, extra = {}) {
  let time = 0;
  let i = 0;
  const log = [];
  const result = waitForWeb({
    commit: B,
    live: async () => answers[Math.min(i++, answers.length - 1)],
    compare: async (base, head) => (head > base ? 'ahead' : 'behind'),
    failed: async () => false,
    timeoutMs: 60_000,
    sleep: async (ms) => void (time += ms),
    now: () => time,
    log: (line) => log.push(line),
    ...extra,
  });
  return { result, log };
}

describe('waitForWeb', () => {
  it('waits through the sleeping server and the old version', async () => {
    const { result, log } = wait([{ problem: 'HTTP 502' }, { problem: 'HTTP 502' }, { commit: A }, { commit: A }, { commit: B }]);
    expect(await result).toBe(B);
    expect(log).toHaveLength(3); // one line per change
  });

  it('accepts a newer commit, but not one from another history', async () => {
    expect(await wait([{ commit: C }]).result).toBe(C);
    await expect(wait([{ commit: C }], { compare: async () => 'diverged' }).result).rejects.toThrow('within 1 minutes');
  });

  it('gives up with what it saw last', async () => {
    await expect(wait([{ commit: A }]).result).rejects.toThrow(`last seen: it runs ${A}`);
  });

  it('stops at once when the deploy failed', async () => {
    const { result, log } = wait([{ commit: A }], { failed: async () => true });
    await expect(result).rejects.toThrow('web deploy');
    expect(log).toEqual([]);
  });

  it('survives GitHub errors and commits GitHub does not know yet', async () => {
    const replies = [null, new Error('502'), 'ahead'];
    const compare = async () => {
      const r = replies.shift();
      if (r instanceof Error) throw r;
      return r;
    };
    expect(await wait([{ commit: C }], { compare }).result).toBe(C);
  });
});

it('believes only a failure of this deploy or a newer one', async () => {
  const github = (sha, state) => ({ get: async (path) => (path.includes('statuses') ? [{ state }] : [{ id: 1, sha }]) });
  const includes = async (sha) => sha >= B;
  expect(await deployFailed(github(B, 'failure'), B, includes)).toBe(true);
  expect(await deployFailed(github(C, 'error'), B, includes)).toBe(true);
  expect(await deployFailed(github(A, 'failure'), B, includes)).toBe(false);
  expect(await deployFailed(github(B, 'in_progress'), B, includes)).toBe(false);
  expect(await deployFailed({ get: async () => [] }, B, includes)).toBe(false);
});

describe('liveCommit', () => {
  let server;
  afterEach(() => new Promise((done) => (server ? server.close(done) : done())));
  const serve = (handler) =>
    new Promise((done) => {
      server = createServer(handler).listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${server.address().port}`));
    });

  it('reads /healthz', async () => {
    const url = await serve((req, res) => res.end(JSON.stringify({ ok: true, commit: req.url === '/healthz' ? A : null })));
    expect(await liveCommit(url)).toEqual({ commit: A });
  });

  it('reports everything else as a problem', async () => {
    let answer = { status: 503, body: '' };
    const url = await serve((_, res) => (answer ? res.writeHead(answer.status).end(answer.body) : undefined));
    expect(await liveCommit(url)).toEqual({ problem: 'HTTP 503' });
    answer = { status: 200, body: '{"ok":true}' };
    expect((await liveCommit(url)).problem).toContain('does not tell its commit');
    answer = { status: 200, body: '<html>' };
    expect((await liveCommit(url)).problem).toContain('not reachable');
    answer = null;
    expect((await liveCommit(url, 50)).problem).toContain('no answer in time');
    server.closeAllConnections();
  });
});
