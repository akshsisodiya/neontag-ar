import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NOTICES, changeFromCommit, collectChanges, plain, releaseNotes } from './notes.mjs';

const metadata = {
  tag: 'v1.0.7', versionName: '1.0.7', versionCode: 7, commit: 'a'.repeat(40), minSdk: 28,
  apk: { name: 'lightops-1.0.7.apk', size: 88_000_000, sha256: 'b'.repeat(64) }, certificateSha256: 'c'.repeat(64),
};
const notes = (changes, previousTag = 'v1.0.6') => releaseNotes({ metadata, changes, previousTag, repo: 'o/r' });

describe('plain', () => {
  it('leaves ordinary titles alone', () => {
    expect(plain('Rendered 3D assets: weapons & drones (#66)')).toBe('Rendered 3D assets: weapons &amp; drones (#66)');
  });

  it('takes the effect out of markup, mentions, links and line breaks', () => {
    expect(plain('a\n\n## b')).toBe('a ## b');
    expect(plain('<img src=x> [x](https://e.vil) `c` *d* @everyone')).toBe('&lt;img src=x&gt; \\[x\\](https:<!-- -->//e.vil) \\`c\\` \\*d\\* @<!-- -->everyone');
    expect(plain('a\u202Eb\u200Bc')).toBe('a b c');
    expect([...plain('x'.repeat(500))]).toHaveLength(160);
  });
});

it('reads the pull request from the commit message', () => {
  expect(changeFromCommit({ sha: 's', subject: 'Merge pull request #78 from me/b', body: 'Add the base\n\nmore' })).toEqual({ number: 78, title: 'Add the base' });
  expect(changeFromCommit({ sha: 's', subject: 'Add x (#5)', body: '' })).toEqual({ number: 5, title: 'Add x' });
  expect(changeFromCommit({ sha: 's', subject: 'Direct', body: '' })).toMatchObject({ number: null, title: 'Direct' });
});

it('prefers the title on GitHub, falls back to the commit, leaves out what players do not get', async () => {
  const commits = [
    { sha: '1', subject: 'Merge pull request #1 from a/b', body: 'Old title', app: true },
    { sha: '2', subject: 'Merge pull request #2 from a/b', body: 'Two', app: true },
    { sha: '3', subject: 'Merge pull request #3 from a/b', body: 'Docs', app: false },
    { sha: '4', subject: 'Hotfix', body: '', app: true },
  ];
  const github = {
    get: async (path) => {
      if (path.includes('/1/')) return [{ number: 9, title: 'Other', merge_commit_sha: 'x', merged_at: 'now' }, { number: 1, title: 'New title', merge_commit_sha: '1' }];
      if (path.includes('/2/')) throw new Error('500');
      return [];
    },
  };
  expect(await collectChanges(commits, github, () => {})).toEqual([
    { number: 1, title: 'New title' },
    { number: 2, title: 'Two' },
    { number: null, title: 'Hotfix', sha: '4' },
  ]);
});

describe('releaseNotes', () => {
  it('has the changes, the checksum and the install steps', () => {
    const text = notes([{ number: 78, title: 'Add the base' }]);
    for (const part of ['- Add the base (#78)', 'lightops-1.0.7.apk', 'b'.repeat(64), 'c'.repeat(64), '88.0 MB', 'compare/v1.0.6...v1.0.7', 'Android 9 or newer']) expect(text).toContain(part);
    expect(text).not.toContain('undefined');
    expect(text).toContain('updated in place');
    expect(text).not.toContain('Uninstall it first');
    expect(text).toContain(`https://github.com/o/r/blob/${metadata.commit}/${NOTICES}`);
    expect(existsSync(NOTICES)).toBe(true);
    // The app draws the web app's own graphics since ADR-0055.
    expect(text).toContain('effects are the same as in the web app');
    expect(text).not.toContain('simpler than in the web app');
  });

  it('tells testers to uninstall first when the key changed', () => {
    const text = releaseNotes({ metadata, changes: [], previousTag: 'v1.0.6', keyChanged: true, repo: 'o/r' });
    expect(text.indexOf('Uninstall it first')).toBeLessThan(text.indexOf('## What is new'));
    expect(text).toContain('Uninstall it first');
    expect(text).not.toContain('updated in place');
  });

  it('tells people with the old app once that this is a separate one, also when the key changed', () => {
    for (const keyChanged of [false, true]) {
      const text = releaseNotes({ metadata, changes: [], previousTag: 'v1.0.6', replacesTag: 'v1.0.6', keyChanged, repo: 'o/r' });
      expect(text.indexOf('this is a separate app')).toBeGreaterThan(0);
      expect(text.indexOf('this is a separate app')).toBeLessThan(text.indexOf('## What is new'));
      expect(text).toContain('Install Light Ops first, then remove the old app NeonTag AR');
      expect(text).toContain('version 1.0.6');
      expect(text).not.toContain('updated in place');
      expect(text).not.toContain('Uninstall it first');
    }
    expect(notes([])).not.toContain('NeonTag');
  });

  it('copes with the first release, a rebuild and a very long list', () => {
    expect(notes([{ number: 1, title: 'x' }], null)).toContain('First release');
    expect(notes([{ number: 1, title: 'x' }], null)).not.toContain('compare/');
    expect(notes([])).toContain('built again');
    expect(notes(Array.from({ length: 40 }, (_, i) => ({ number: i, title: 't' })))).toContain('and 10 more');
  });
});
