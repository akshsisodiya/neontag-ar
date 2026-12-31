import { describe, expect, it } from 'vitest';
import { fireLabel, isLowAmmo, scopeLabel } from './hudFormat';
import { HudRows } from './hudRows';
import type { KillFeedEntry } from './hudView';

const kill = (name: string): KillFeedEntry => ({
  killer: { name, color: '#fff' },
  victim: { name: 'Bob', color: '#fff' },
  weapon: 'rifle',
  headshot: false,
  involvesMe: false,
});

describe('HudRows', () => {
  it('merges quick hits of one player into one row and keeps it as long as the last one', () => {
    const r = new HudRows();
    r.addHit('Anna', '#abc', 10, 1000);
    const first = r.notices[0];
    r.addHit('Anna', '#abc', 12, 1899, 5);
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toMatchObject({ id: first.id, text: '−22 ◇5', amount: 22, shielded: 5 });
    expect(first.text).toBe('−10');
    r.tick(3698);
    expect(r.notices).toHaveLength(1);
    r.tick(3699);
    expect(r.notices).toHaveLength(0);
  });

  it('starts a new row for somebody else, after a reward and after a pause', () => {
    const r = new HudRows();
    r.addHit('Anna', '#abc', 10, 0);
    r.addHit('Ben', '#abc', 10, 100);
    r.addReward('◆ SHIELD', 'shield', 200);
    r.addHit('Ben', '#abc', 10, 300);
    expect(r.notices.map((n) => n.text)).toEqual(['−10', '◆ SHIELD', '−10']);
    r.addHit('Ben', '#abc', 10, 1200);
    expect(r.notices.map((n) => n.kind)).toEqual(['shield', 'hit', 'hit']);
    // Rewards go away earlier than hits.
    r.tick(1600);
    expect(r.notices.map((n) => n.kind)).toEqual(['hit', 'hit']);
  });

  it('keeps the newest four tags for five seconds, and the same list while nothing changes', () => {
    const r = new HudRows();
    for (const [i, n] of ['a', 'b', 'c', 'd', 'e'].entries()) r.addKill(kill(n), i * 1000);
    expect(r.feed.map((f) => f.entry.killer.name)).toEqual(['b', 'c', 'd', 'e']);
    const before = r.feed;
    r.tick(5999);
    expect(r.feed).toBe(before);
    r.tick(6000);
    expect(r.feed.map((f) => f.entry.killer.name)).toEqual(['c', 'd', 'e']);
    r.clear();
    expect(r.feed).toEqual([]);
  });
});

it('names the buttons', () => {
  expect(['ready', 'locked', 'reloading', 'switching', 'dead'].map((s) => fireLabel(s as 'ready', false))).toEqual(['FIRE', 'FIRE', 'RELOAD', 'SWITCH', '—']);
  expect(fireLabel('reloading', true)).toBe('YES');
  expect([scopeLabel(1, 1.5), scopeLabel(1.5, 1.5)]).toEqual(['×1.5', '×1']);
  expect([isLowAmmo(8, 30), isLowAmmo(7, 30), isLowAmmo(1, 3), isLowAmmo(2, 3)]).toEqual([false, true, true, false]);
});
