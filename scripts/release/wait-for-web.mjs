#!/usr/bin/env node
// Waits until the web server runs commit COMMIT or a newer one of the same history, so that app and server fit together.
// SERVER_URL, COMMIT, GITHUB_REPOSITORY, GITHUB_TOKEN; TIMEOUT_MINUTES (default 25).
import { setTimeout as delay } from 'node:timers/promises';
import { need, needCommit, runMain } from './cli.mjs';
import { GitHub } from './github.mjs';

/** The commit /healthz tells: { commit } or { problem }. A sleeping server answers after 30-60 s. */
export async function liveCommit(server, timeoutMs = 90_000) {
  try {
    const res = await fetch(new URL('/healthz', server), { signal: AbortSignal.timeout(timeoutMs), headers: { 'Cache-Control': 'no-cache' } });
    if (!res.ok) return { problem: `HTTP ${res.status}` };
    const body = await res.json();
    if (typeof body?.commit !== 'string' || !/^[0-9a-f]{40}$/.test(body.commit)) return { problem: 'it does not tell its commit (a version from before this check, or not on Render)' };
    return { commit: body.commit };
  } catch (e) {
    return { problem: e.name === 'TimeoutError' ? 'no answer in time (sleeping or restarting)' : `not reachable (${e.cause?.code ?? e.message})` };
  }
}

/**
 * Render reports its deploys to GitHub. true: the newest one is for `commit` or a newer commit, and it failed, so waiting is
 * useless. Everything unclear is false: /healthz decides.
 */
export async function deployFailed(github, commit, includes) {
  const [newest] = await github.get('/deployments?per_page=1');
  if (!newest || !(await includes(newest.sha))) return false;
  const [status] = await github.get(`/deployments/${newest.id}/statuses?per_page=1`);
  return status?.state === 'failure' || status?.state === 'error';
}

export async function waitForWeb({ commit, live, compare, failed, timeoutMs, intervalMs = 15_000, sleep = delay, now = Date.now, log = console.log }) {
  const end = now() + timeoutMs;
  const known = new Map([[commit, true]]);
  /** Whether `other` is `commit` or was built on top of it. */
  const includes = async (other) => {
    if (!known.has(other)) {
      const relation = await compare(commit, other);
      if (relation === null) return false; // not known to GitHub yet: ask again
      known.set(other, relation === 'ahead' || relation === 'identical');
    }
    return known.get(other);
  };
  let last = '';
  for (;;) {
    let state;
    try {
      const { commit: running, problem } = await live();
      if (running && (await includes(running))) {
        log(running === commit ? `The web server runs ${commit}` : `The web server runs ${running}, which contains ${commit}`);
        return running;
      }
      state = running ? `it runs ${running}` : problem;
      if (await failed(includes)) throw Object.assign(new Error(`Render says that the web deploy of ${commit} (or a newer commit) failed. Nothing was published. Look at the service's Events and Logs on Render, then run this workflow again.`), { final: true });
    } catch (e) {
      if (e.final) throw e;
      state = `${state ? `${state}; ` : ''}GitHub: ${e.message}`;
    }
    if (state !== last) log(`Waiting for the web server: ${state}`);
    last = state;
    if (now() >= end) {
      throw new Error(`The web server did not get to ${commit} within ${Math.round(timeoutMs / 60_000)} minutes; last seen: ${last}. Nothing was published. Check the deploy on Render, then run this workflow again.`);
    }
    await sleep(Math.min(intervalMs, end - now()));
  }
}

runMain(import.meta.url, async () => {
  const commit = needCommit(process.env, 'COMMIT');
  const server = need(process.env, 'SERVER_URL');
  const minutes = Number(process.env.TIMEOUT_MINUTES || 25);
  if (!(minutes > 0)) throw new Error('TIMEOUT_MINUTES is not a positive number');
  const github = GitHub.fromEnv();
  console.log(`Server: ${server}`);
  await waitForWeb({
    commit,
    live: () => liveCommit(server),
    compare: (base, head) => github.compare(base, head),
    failed: (includes) => deployFailed(github, commit, includes),
    timeoutMs: minutes * 60_000,
  });
});
