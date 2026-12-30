// Which changes reach players, and therefore make a release (ADR-0042).
import { execFileSync } from 'node:child_process';

const SHIPPED = [
  /^(mobile|shared|server|client\/src|client\/public)\//,
  /^client\/index\.html$/,
  /^package(-lock)?\.json$/,
  /^scripts\/fetch-assets\.mjs$/,
];
/** Inside those folders, but in neither the web app nor the APK. */
const NOT_SHIPPED = [
  /\.md$/,
  /\.test\.tsx?$/,
  /(^|\/)__tests__\//,
  /^server\/test\//,
  /^mobile\/(preview|scripts)\//,
  /^mobile\/ios\//,
  /^mobile\/modules\/[^/]+\/ios\//,
  /^mobile\/modules\/[^/]+\/android\/src\/test\//,
  /^mobile\/modules\/[^/]+\/[^/]+\.podspec$/,
  /^mobile\/(modules\/[^/]+\/)?(Package\.swift|Gemfile(\.lock)?|jest\.config\.js|\.gitignore)$/,
];

export const isAppChange = (path) => SHIPPED.some((r) => r.test(path)) && !NOT_SHIPPED.some((r) => r.test(path));

export function git(args, cwd = process.cwd()) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** Files that differ between two commits; a moved file counts at both places. */
export function changedFiles(base, head, cwd) {
  return git(['diff', '--name-only', '--no-renames', '-z', base, head], cwd).split('\0').filter(Boolean);
}

/** 'same' | 'ahead' (`head` contains `base`) | 'behind' | 'diverged' */
export function relation(base, head, cwd) {
  if (base === head) return 'same';
  const common = git(['merge-base', base, head], cwd).trim();
  if (common === base) return 'ahead';
  return common === head ? 'behind' : 'diverged';
}

/**
 * What went into the main branch after `base` (null = everything), newest first, one entry per merge or direct commit:
 * [{ sha, subject, body, app }]. `app`: it changed something that reaches players.
 */
export function mainCommits(base, head, cwd) {
  const range = base ? `${base}..${head}` : head;
  const log = git(['log', '--first-parent', '--format=%H%x1f%P%x1f%s%x1f%b%x1e', range], cwd);
  return log
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha, parents, subject, body = ''] = r.split('\x1f');
      const parent = parents.split(' ')[0];
      const app = !parent || changedFiles(parent, sha, cwd).some(isAppChange);
      return { sha, subject, body: body.trim(), app };
    });
}
