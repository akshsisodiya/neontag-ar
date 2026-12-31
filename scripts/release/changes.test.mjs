import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changedFiles, isAppChange, mainCommits, relation } from './changes.mjs';

describe('isAppChange', () => {
  it.each([
    'mobile/src/screens/HomeScreen.tsx', 'mobile/android/app/build.gradle', 'mobile/package-lock.json', 'mobile/modules/neontag-native/cpp/neontag_frame.cpp',
    'mobile/modules/neontag-native/android/src/main/AndroidManifest.xml', 'shared/protocol.ts', 'client/src/main.ts', 'client/src/ui/style.css', 'client/public/sw.js',
    'client/index.html', 'server/Room.ts', 'package-lock.json', 'scripts/fetch-assets.mjs',
  ])('%s reaches players', (path) => expect(isAppChange(path)).toBe(true));

  it.each([
    'docs/STATUS.md', 'README.md', 'SPEC.md', 'mobile/README.md', 'mobile/__tests__/App.test.tsx', 'mobile/preview/scenes.ts', 'mobile/scripts/fonts/fonts.py', 'mobile/ios/NeonTag/SceneDelegate.swift',
    'mobile/modules/neontag-native/ios/CameraSession.swift', 'mobile/modules/neontag-native/android/src/test/java/A.kt', 'mobile/modules/neontag-native/NeonTagNative.podspec',
    'mobile/Gemfile.lock', 'shared/rules.test.ts', 'server/test/client.ts', 'client/dev/fx.html', 'e2e/pwa.spec.ts', 'scripts/release/plan.mjs',
    '.github/workflows/release.yml', 'assets/blender/render.py', 'deploy/oci/deploy.sh', 'render.yaml',
  ])('%s does not', (path) => expect(isAppChange(path)).toBe(false));
});

describe('git history', () => {
  let dir;
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (file, message) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), message);
    git('add', '.');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const merge = (branch, message) => {
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', message, branch);
    return git('rev-parse', 'HEAD');
  };
  let first, feature, docs, side;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'release-git-'));
    git('init', '-q', '-b', 'main');
    first = commit('server/a.ts', 'Start');
    git('checkout', '-qb', 'feature');
    commit('shared/ä b.ts', 'wip');
    commit('docs/x.md', 'wip docs');
    feature = merge('feature', 'Merge pull request #7 from me/feature\n\nA feature');
    git('checkout', '-qb', 'docs');
    commit('docs/y.md', 'Write');
    docs = merge('docs', 'Merge pull request #8 from me/docs\n\nDocs');
    git('checkout', '-qb', 'side', first);
    side = commit('z', 'side');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('lists merges, not the commits inside them, and marks those that reach players', () => {
    expect(mainCommits(first, docs, dir)).toEqual([
      { sha: docs, subject: 'Merge pull request #8 from me/docs', body: 'Docs', app: false },
      { sha: feature, subject: 'Merge pull request #7 from me/feature', body: 'A feature', app: true },
    ]);
    expect(mainCommits(null, docs, dir).map((c) => c.app)).toEqual([false, true, true]);
    expect(mainCommits(docs, docs, dir)).toEqual([]);
  });

  it('counts a file that was moved out of the app', () => {
    git('checkout', '-qb', 'moved', first);
    git('mv', 'server/a.ts', 'a.ts');
    git('commit', '-qm', 'Move');
    const moved = git('rev-parse', 'HEAD');
    expect(changedFiles(first, moved, dir).sort()).toEqual(['a.ts', 'server/a.ts']);
  });

  it('compares commits', () => {
    expect(changedFiles(first, docs, dir).sort()).toEqual(['docs/x.md', 'docs/y.md', 'shared/ä b.ts']);
    expect(relation(docs, docs, dir)).toBe('same');
    expect(relation(first, docs, dir)).toBe('ahead');
    expect(relation(docs, first, dir)).toBe('behind');
    expect(relation(docs, side, dir)).toBe('diverged');
  });
});
