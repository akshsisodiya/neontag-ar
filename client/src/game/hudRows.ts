// Kill feed and notices as data: how many rows, how long, and which hits become one row. Drawn by the web page (Hud.ts) and the native
// app. The lists are replaced, never changed, so a view can compare them by identity.

import { hitAmountText, type KillFeedEntry } from './hudView';

const KILL_FEED_MAX = 4;
const KILL_FEED_MS = 5000;
const NOTICE_MAX = 3;
const NOTICE_MS = 1800;
/** Reward confirmations ("◆ NOVA CANNON · 15 s · +25"). */
const REWARD_NOTICE_MS = 1400;
/** Hits by the same shooter within this window are merged into one notice. */
const NOTICE_MERGE_MS = 900;

export interface FeedRow {
  readonly id: number;
  readonly entry: KillFeedEntry;
  readonly expiresAt: number;
}

export interface NoticeRow {
  readonly id: number;
  readonly kind: 'hit' | 'reward' | 'shield' | 'end';
  /** A reward's text, or what a hit took ("−20", "−12 ◇20"). */
  readonly text: string;
  /** Hits only: who, damage so far, and how much of it a bonus shield absorbed. */
  readonly shooter: string;
  readonly color: string;
  readonly amount: number;
  readonly shielded: number;
  readonly expiresAt: number;
  readonly updatedAt: number;
}

export class HudRows {
  /** Oldest first. */
  feed: readonly FeedRow[] = [];
  /** Oldest first. */
  notices: readonly NoticeRow[] = [];
  private nextId = 1;

  addKill(entry: KillFeedEntry, now: number): void {
    this.feed = [...this.feed, { id: this.nextId++, entry, expiresAt: now + KILL_FEED_MS }].slice(-KILL_FEED_MAX);
  }

  addHit(shooter: string, color: string, amount: number, now: number, shielded = 0): void {
    const last = this.notices[this.notices.length - 1];
    const merge = last?.kind === 'hit' && last.shooter === shooter && now - last.updatedAt < NOTICE_MERGE_MS ? last : null;
    const total = (merge?.amount ?? 0) + amount;
    const absorbed = (merge?.shielded ?? 0) + shielded;
    const row: NoticeRow = {
      id: merge?.id ?? this.nextId++,
      kind: 'hit',
      text: hitAmountText(total, absorbed),
      shooter,
      color: merge?.color ?? color,
      amount: total,
      shielded: absorbed,
      expiresAt: now + NOTICE_MS,
      updatedAt: now,
    };
    this.push(merge ? this.notices.slice(0, -1) : this.notices, row);
  }

  addReward(text: string, kind: 'reward' | 'shield' | 'end', now: number): void {
    this.push(this.notices, { id: this.nextId++, kind, text, shooter: '', color: '', amount: 0, shielded: 0, expiresAt: now + REWARD_NOTICE_MS, updatedAt: now });
  }

  /** Drops what is old enough. */
  tick(now: number): void {
    if (this.feed.some((r) => r.expiresAt <= now)) this.feed = this.feed.filter((r) => r.expiresAt > now);
    if (this.notices.some((r) => r.expiresAt <= now)) this.notices = this.notices.filter((r) => r.expiresAt > now);
  }

  clear(): void {
    if (this.feed.length > 0) this.feed = [];
    if (this.notices.length > 0) this.notices = [];
  }

  private push(before: readonly NoticeRow[], row: NoticeRow): void {
    this.notices = [...before, row].slice(-NOTICE_MAX);
  }
}
