// What the lobby says (ADR-0056): the words of its bars and sheets, and the players as the stage needs them. No DOM: the native app uses
// the same module.

import { MAX_PLAYERS, TEAM_NAMES, type GameSettings } from '../../../../shared/constants';
import type { PlayerState, RoomSnapshot } from '../../../../shared/protocol';
import type { LookAlikes } from '../../game/lookAlikes';
import { isLegacyClient } from '../../game/targeting';
import { confirmedByTapOnly, durationLabel, modeLabel, outfitScanMatters, placeLabel, startBlockReason } from '../format';
import { lookOf } from './looks';
import type { StagePlayer } from './squad';

/** Removing a player takes a second tap within this time. */
export const KICK_SURE_MS = 4000;

/** The room's players for layoutStage(). `hostSettled`: see confirmedByTapOnly(). */
export function stagePlayers(room: RoomSnapshot, meId: string | null, hostSettled = true): StagePlayer[] {
  const teams = room.settings.mode === 'teams';
  return room.players.map((p, i) => ({
    id: p.id,
    name: p.name,
    me: p.id === meId,
    host: p.id === room.hostId,
    team: teams ? (p.team ?? 0) : null,
    look: lookOf(p, i),
    scanned: p.signature !== null,
    swatch: p.swatch,
    ready: p.ready,
    offline: !p.connected,
    tap: confirmedByTapOnly(p, room, hostSettled),
    old: room.settings.bonuses && isLegacyClient(p),
  }));
}

/** One player in words, for screen readers: everything the picture and its label show. */
export function describePlayer(p: StagePlayer): string {
  const parts = [p.name];
  if (p.me) parts.push('you');
  if (p.host) parts.push('host');
  if (p.team !== null) parts.push(`${TEAM_NAMES[p.team]} team`);
  if (p.offline) parts.push('offline');
  else if (!p.host) parts.push(p.ready ? 'ready' : 'not ready');
  if (!p.scanned) parts.push('scan needed');
  if (p.tap && !p.me) parts.push('confirm by tap');
  if (p.old) parts.push('update app');
  return parts.join(', ');
}

/** What the sheet of a player explains. `alike`: names of the players who look like them (alikeNames). */
export function playerFacts(p: StagePlayer, alike: readonly string[] = []): { title: string; text: string }[] {
  const facts: { title: string; text: string }[] = [];
  if (p.offline) facts.push({ title: 'Offline.', text: 'This phone has lost its connection to the room.' });
  if (!p.scanned) facts.push({ title: 'Scan needed.', text: `Without it the game can only guess who ${p.name} is.` });
  if (p.tap) facts.push({ title: 'Confirm by tap.', text: `This phone shares no movement. Aim at ${p.name} and tap WHO? beside the crosshair.` });
  if (p.old) facts.push({ title: 'Update app.', text: 'This older app version gets no bonus targets.' });
  if (alike.length > 0) facts.push({ title: `Looks like ${listNames(alike)}.`, text: 'The phones may mix them up. A jacket and a new scan help.' });
  if (facts.length === 0) facts.push({ title: 'All set.', text: 'The outfit is scanned.' });
  return facts;
}

/** "4 of 7 ready": the host has no Ready button and does not count. */
export function readyLine(room: Pick<RoomSnapshot, 'players' | 'hostId'>): string {
  const guests = room.players.filter((p) => p.id !== room.hostId);
  return `${guests.filter((p) => p.ready).length} of ${guests.length} ready`;
}

/** "2 need a scan", or null when nobody does or it does not matter yet. */
export function scanLine(players: readonly PlayerState[]): string | null {
  const missing = players.filter((p) => !p.signature).length;
  if (missing === 0 || !outfitScanMatters(players.length)) return null;
  return `${missing} need${missing === 1 ? 's' : ''} a scan`;
}

export interface MainButton {
  /** start: the host's; ready: "I'm ready"; cancel: ready, a tap takes it back. */
  action: 'start' | 'ready' | 'cancel';
  icon: 'play' | 'check';
  label: string;
  sub: string;
  disabled: boolean;
  /** Filled = the next step. Before the own scan that is the scan. */
  filled: boolean;
}

/** The one main button of the bottom bar. `locked`: a Start tap is on its way. */
export function mainButton(room: RoomSnapshot, me: PlayerState | null, o: { online: boolean; locked: boolean; small: boolean }): MainButton {
  const host = me !== null && room.hostId === me.id;
  const scanned = me?.signature != null;
  const ready = readyLine(room);
  // The team switch takes its room from this button.
  const short = ready.replace(' ready', '');
  if (host) {
    const block = startBlockReason(room);
    const scan = scanLine(room.players);
    return {
      action: 'start',
      icon: 'play',
      label: 'Start match',
      sub: !o.online ? 'Reconnecting…' : (block ?? (scan ? `${room.settings.mode === 'teams' ? short : ready} · ${scan}` : ready)),
      disabled: !o.online || block !== null || o.locked,
      filled: scanned,
    };
  }
  if (me?.ready) {
    return { action: 'cancel', icon: 'check', label: 'You are ready', sub: !o.online ? 'Reconnecting…' : o.small ? `${short} · tap to cancel` : `${ready} · tap to cancel`, disabled: !o.online, filled: false };
  }
  return { action: 'ready', icon: 'check', label: 'I’m ready', sub: !o.online ? 'Reconnecting…' : ready, disabled: !o.online || !me, filled: scanned };
}

/** Names in a sentence: "Bo", "Bo and Cy", "Bo, Cy and 2 others". */
function listNames(names: readonly string[]): string {
  const shown = names.length <= 3 ? names : [...names.slice(0, 2), `${names.length - 2} others`];
  return shown.length < 2 ? shown.join() : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** Who looks like this player (ids from LookAlikeFinder). */
export function alikeNames(pairs: readonly LookAlikes[], players: readonly Pick<PlayerState, 'id' | 'name'>[], id: string): string[] {
  const others = pairs.flatMap(({ a, b }) => (a === id ? [b] : b === id ? [a] : []));
  return others.flatMap((o) => players.find((p) => p.id === o)?.name ?? []);
}

/** The one line about outfits that the phones will mix up, or null. My own comes first; the sheets of the players have all of them. */
export function lookAlikeNote(pairs: readonly LookAlikes[], players: readonly Pick<PlayerState, 'id' | 'name'>[], meId: string | null): string | null {
  const mine = meId === null ? [] : alikeNames(pairs, players, meId);
  if (mine.length > 1) return `You look like ${listNames(mine)}. Put on a jacket and scan again.`;
  if (mine.length === 1) return `You and ${mine[0]} look alike. One of you could put on a jacket and scan again.`;
  for (const { a, b } of pairs) {
    const names = [a, b].flatMap((id) => players.find((p) => p.id === id)?.name ?? []);
    if (names.length === 2) return `${listNames(names)} look alike. One of them could put on a jacket and scan again.`;
  }
  return null;
}

/** "5 min ago"; null when the time is not known. */
export function scanAge(savedAt: number, now: number): string | null {
  const min = Math.floor((now - savedAt) / 60_000);
  if (savedAt <= 0 || !(min >= 0)) return null;
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  return min < 48 * 60 ? `${Math.floor(min / 60)} h ago` : `${Math.floor(min / 1440)} days ago`;
}

/**
 * The outfit button. `old`: a saved scan waits for an answer to "Still wearing this?". `better`: scanned with an older version of the app
 * (wantsBetterScan); it works, but a new scan is better. `age`: scanAge() of the scan, when known.
 */
export function scanButton(scanned: boolean, small: boolean, old = false, { better = false, age = null }: { better?: boolean; age?: string | null } = {}): { label: string; sub: string } {
  if (old) return { label: 'Outfit scan', sub: small ? 'Old scan' : 'Still the same?' };
  if (scanned && better) return { label: 'Scan again', sub: small ? 'Works better' : 'For better recognition' };
  if (scanned) return { label: 'Rescan outfit', sub: age ? `Scanned ${age}` : 'Scanned' };
  return small ? { label: 'Scan outfit', sub: 'Not scanned' } : { label: 'Scan your outfit', sub: 'So the game knows you' };
}

/** The question about a saved scan that is too old to be used unasked (signatureStore.isOldScan). `savedAt` 0 = not known. */
export function oldScanQuestion(savedAt: number, now: number): { title: string; text: string; no: string; yes: string } {
  const hours = Math.floor((now - savedAt) / 3_600_000);
  const age = savedAt <= 0 || hours < 1 ? 'from an earlier day' : hours < 48 ? `${hours} hours old` : `${Math.floor(hours / 24)} days old`;
  return { title: 'Still wearing this?', text: `Your outfit scan is ${age}. In other clothes the others may not see who you are.`, no: 'No, scan again', yes: 'Yes, same clothes' };
}

/** Movement of this phone: allowed; not asked yet; refused; allowed, but no readings (`silent`). */
export type MotionStatus = 'allowed' | 'ask' | 'refused' | 'silent';

export function motionButton(status: MotionStatus, small: boolean): { label: string; sub: string } {
  switch (status) {
    case 'allowed':
      return { label: 'Motion', sub: 'Allowed' };
    case 'ask':
      return { label: 'Motion', sub: small ? 'Not asked' : 'Not asked yet' };
    case 'refused':
      return { label: 'Motion off', sub: small ? 'By tap' : 'Confirmed by tap' };
    case 'silent':
      return { label: 'Motion', sub: small ? 'No signal' : 'Nothing seen yet' };
  }
}

/** Second line of the settings button. The match length only where it has no picker beside it. */
export function settingsLine(s: GameSettings, withLength: boolean): string[] {
  return [...(withLength ? [durationLabel(s.durationSec)] : []), modeLabel(s.mode), placeLabel(s.place)];
}

/** The rules as a guest reads them. */
export function settingsFacts(s: GameSettings): { label: string; value: string }[] {
  return [
    { label: 'Match length', value: durationLabel(s.durationSec) },
    { label: 'Mode', value: modeLabel(s.mode) },
    { label: 'Place', value: placeLabel(s.place) },
    { label: 'Kill limit', value: s.killLimit === 0 ? 'None' : String(s.killLimit) },
    { label: 'Health', value: String(s.maxHealth) },
    { label: 'Respawn', value: `${s.respawnSec} s` },
    { label: 'Bonus targets', value: s.bonuses ? 'On' : 'Off' },
  ];
}

export function playerCount(n: number): string {
  return `${n}/${MAX_PLAYERS}`;
}

/** The question before the phone's own one, at the first Ready or Start (ADR-0044, ADR-0056). */
export function motionQuestion(action: 'start' | 'ready'): { title: string; no: string; yes: string } {
  return action === 'start' ? { title: 'Allow motion access?', no: 'Not now, start without', yes: 'Allow and start' } : { title: 'Allow motion access?', no: 'Not now, ready without', yes: 'Allow and get ready' };
}
