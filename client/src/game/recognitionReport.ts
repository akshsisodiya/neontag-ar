// The report for testers (docs/design/recognition.md, SPEC §5.5): why a person in view has a name, or has none. The last 5 minutes of
// play stay in memory as numbers; the tester shares them as text. Nothing is sent by itself.
//
// What goes in is changed at the door: players become P1, P2, ... and no id, name, picture or outfit description is kept.
// Pure and platform-free: time comes in, text goes out.

import type { FinderStats, FoundBy, NameReason } from '../types';
import type { PersonInView } from './MatchEngine';

/** What the report remembers. */
export const REPORT_KEEP_MS = 5 * 60_000;
/** The screens call add() about this often. Calls in between only renew what lines() and missed() use. */
export const REPORT_EVERY_MS = 500;
/** Presses of MISSED that are kept. */
export const REPORT_MAX_MISSED = 100;
/** A little early is fine: timers are not exact. */
const MIN_GAP_MS = REPORT_EVERY_MS * 0.8;
/** An older look says nothing about now. */
const FRESH_MS = 2000;
const MAX_SAMPLES = REPORT_KEEP_MS / MIN_GAP_MS;
const MAX_PEOPLE = 8;
const MAX_PLAYERS = 24;

/** One look at the picture. */
export interface RecognitionSample {
  /** MatchEngine.peopleInView(). */
  people: readonly PersonInView[];
  /** Analysed pictures per second, milliseconds per picture (PoseSourceStatus). */
  fps?: number | null;
  inferenceMs?: number | null;
  /** Work of the person detector (VisionStats.finder); null or absent = not loaded. */
  finder?: FinderStats | null;
}

/** Facts about this phone for the head of the text. Nothing about the person who plays. */
export interface RecognitionReportInfo {
  /** App and version, e.g. "web 1.0.4". */
  app: string;
  /** Phone model and system; on the web the browser's own description. */
  phone: string;
  /** "Who is around" of the room. */
  place?: string | null;
}

export interface RecognitionReport {
  /** Call about every REPORT_EVERY_MS during a match. */
  add(sample: RecognitionSample): void;
  /** MISSED was pressed: a player is in front of me and has no name. */
  missed(): void;
  /** For the panel: one line per person in the newest sample. Empty = nobody found. */
  lines(): string[];
  /** The file for Share. */
  text(info: RecognitionReportInfo): string;
  clear(): void;
}

interface Row {
  at: number;
  fps: number | null;
  ms: number | null;
  people: string[];
  reasons: NameReason[];
  finder: string;
  found: FoundBy[];
}

const REASONS: Record<NameReason, string> = {
  named: 'named',
  picked: 'named with WHO?',
  not_read: 'not read',
  too_far: 'too far from every scan',
  better_elsewhere: 'somebody fits better',
  same_place: 'at the place of somebody with a name',
  second_reading: 'waiting for 2nd reading',
  dismissed: 'NOT pressed',
  no_scan: 'no scan to compare',
  not_confirmed: 'not confirmed (public place)',
  no_players: 'no other players',
};

/** The reason in words, for the panel and the text. */
export function reasonText(reason: NameReason): string {
  return REASONS[reason];
}

export function createRecognitionReport({ now }: { now: () => number }): RecognitionReport {
  let rows: Row[] = [];
  let marks: Row[] = [];
  let newest: Row | null = null;
  const numbers = new Map<string, number>();

  const player = (id: string): string => {
    let n = numbers.get(id);
    if (n === undefined) {
      if (numbers.size >= MAX_PLAYERS) return 'P?';
      numbers.set(id, (n = numbers.size + 1));
    }
    return `P${n}`;
  };

  const personLine = (p: PersonInView): string => {
    const parts = [`#${p.trackId}`, `${p.foundBy} ${Math.round(100 * p.height)} %`, OUTFIT[p.outfit]];
    for (const d of p.distances) parts.push(`${player(d.playerId)} ${d.distance === null ? '-' : d.distance.toFixed(2)}`);
    parts.push(`limit ${p.limit.toFixed(2)}`);
    const reason = reasonText(p.reason);
    parts.push(p.playerId === null ? `no name: ${reason}` : `${player(p.playerId)}${p.sure ? '' : '?'}: ${reason}`);
    if (p.countsFor !== null && p.countsFor !== p.playerId) parts.push(`shots count for ${player(p.countsFor)}`);
    if (p.lost) parts.push('lost');
    if (p.aimed) parts.push('aimed');
    return parts.join(', ');
  };

  /** Counted back from the newest look, not from now: the match can still be shared long after its end. Called only when something is added. */
  const prune = (newestAt: number): void => {
    const from = newestAt - REPORT_KEEP_MS;
    while (rows.length > 0 && (rows[0].at < from || rows.length > MAX_SAMPLES)) rows.shift();
    while (marks.length > 0 && (marks[0].at < from || marks.length > REPORT_MAX_MISSED)) marks.shift();
  };

  const fresh = (at: number): Row | null => (newest && at - newest.at <= FRESH_MS ? newest : null);

  return {
    add({ people, fps, inferenceMs, finder }) {
      const at = now();
      prune(at);
      // Nothing left that uses the old numbers: count from P1 again, so a long evening never runs out of them.
      if (rows.length === 0 && marks.length === 0) numbers.clear();
      const seen = people.slice(0, MAX_PEOPLE);
      newest = { at, fps: finite(fps), ms: finite(inferenceMs), people: seen.map(personLine), reasons: seen.map((p) => p.reason), finder: finderText(finder), found: seen.filter((p) => !p.lost).map((p) => p.foundBy) };
      const last = rows[rows.length - 1];
      if (!last || at - last.at >= MIN_GAP_MS) rows.push(newest);
      prune(at);
    },
    missed() {
      const at = now();
      marks.push({ ...(fresh(at) ?? NOTHING), at });
      prune(at);
    },
    lines() {
      return fresh(now())?.people.slice() ?? [];
    },
    text(info) {
      const at = now();
      const ago = (r: Row): string => `-${(Math.max(0, at - r.at) / 1000).toFixed(1)} s`;
      const row = (r: Row): string[] => [
        `${ago(r)} | ${r.fps === null ? '-' : r.fps.toFixed(1)} pictures/s, ${r.ms === null ? '-' : Math.round(r.ms)} ms, ${r.finder}`,
        ...(r.people.length > 0 ? r.people : ['nobody found']).map((l) => `  ${l}`),
      ];
      const count = new Map<NameReason, number>();
      for (const r of rows) for (const reason of r.reasons) count.set(reason, (count.get(reason) ?? 0) + 1);
      const found = (by: FoundBy): number => rows.reduce((n, r) => n + r.found.filter((f) => f === by).length, 0);
      const sums = [...count].sort((a, b) => b[1] - a[1]).map(([reason, n]) => `  ${reasonText(reason)}: ${n}`);
      return [
        'Light Ops recognition report',
        `App: ${oneLine(info.app)}`,
        `Phone: ${oneLine(info.phone)}`,
        ...(info.place ? [`Place: ${oneLine(info.place)}`] : []),
        `Pictures per second: ${mean(rows.map((r) => r.fps), 1)}, milliseconds per picture: ${mean(rows.map((r) => r.ms), 0)}`,
        'Numbers only: no pictures, no names of players, no outfit descriptions.',
        'One line per person: number, height in the picture, outfit, outfit distance to each player (small = alike), limit, result.',
        '',
        `Looks: ${rows.length}, with nobody found: ${rows.filter((r) => r.people.length === 0).length}`,
        `Found by skeleton: ${found('skeleton')}, by a closer look (crop): ${found('crop')}, by a box only: ${found('box')}`,
        'People by reason:',
        ...(sums.length > 0 ? sums : ['  none']),
        '',
        `MISSED pressed: ${marks.length}`,
        ...marks.flatMap(row),
        '',
        'All looks, oldest first:',
        ...rows.flatMap(row),
        '',
      ].join('\n');
    },
    clear() {
      rows = [];
      marks = [];
      newest = null;
      numbers.clear();
    },
  };
}

const OUTFIT: Record<PersonInView['outfit'], string> = { full: 'outfit read', partial: 'outfit half read', none: 'outfit not read' };
const NOTHING: Omit<Row, 'at'> = { fps: null, ms: null, people: [], reasons: [], finder: finderText(null), found: [] };

/** How often the person detector runs, and the milliseconds of pose model, detector and closer look. */
function finderText(f: FinderStats | null | undefined): string {
  if (!f) return 'person detector not loaded';
  const ms = `pose ${Math.round(f.poseMs)} ms, detector ${Math.round(f.detectorMs)} ms, crop ${Math.round(f.cropMs)} ms`;
  return f.every === 0 ? `person detector off: too slow (${ms})` : `person detector in 1 of ${f.every} pictures (${ms})`;
}

function finite(n: number | null | undefined): number | null {
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function mean(values: Array<number | null>, digits: number): string {
  const known = values.filter((v): v is number => v !== null);
  return known.length === 0 ? '-' : (known.reduce((a, b) => a + b, 0) / known.length).toFixed(digits);
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim().slice(0, 200);
}
