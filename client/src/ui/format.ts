// Pure formatting / derivation helpers for the lobby and results screens (unit-tested).

import { BONUS_POINTS, KILL_POINTS, MIN_PLAYERS_TO_START, MOTION_PROTOCOL_VERSION, TEAM_NAMES, type GameSettings, type Place, type TeamId } from '../../../shared/constants';
import type { EndReason, MatchResults, PlayerState, RoomSnapshot } from '../../../shared/protocol';
import { accuracy } from '../../../shared/rules';

export function durationLabel(sec: number): string {
  if (sec % 60 === 0) return `${sec / 60} min`;
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

export function killLimitLabel(n: number): string {
  return n === 0 ? 'No limit' : `${n} kills`;
}

export function modeLabel(mode: GameSettings['mode']): string {
  return mode === 'teams' ? 'Teams' : 'Free for all';
}

export function placeLabel(place: Place): string {
  return place === 'private' ? 'Normal' : 'Public place';
}

/**
 * The lobby's rule note. With bonus targets (ADR-0034) the kill limit is a score limit (KILL_POINTS per kill), and the
 * mild catch-up is disclosed.
 */
export function matchRule(settings: GameSettings, teams: boolean): string {
  const length = durationLabel(settings.durationSec);
  let rule: string;
  if (settings.killLimit === 0) rule = `Time limit only: ${length}.`;
  else if (settings.bonuses) rule = `First to ${settings.killLimit * KILL_POINTS} points${teams ? ' (team total)' : ''} (${KILL_POINTS} per kill, ${BONUS_POINTS} per bonus) or best after ${length}.`;
  else rule = `First to ${killLimitLabel(settings.killLimit)}${teams ? ' (team total)' : ''} or best after ${length}.`;
  if (settings.bonuses) rule += ' Shoot your gold ◆ bonus targets for a weapon, shield or heal; trailing players find them slightly more often.';
  return rule;
}

/** What the place means for the match, in one line (lobby). */
export function placeRule(place: Place): string {
  return place === 'private'
    ? 'Normal: names appear by clothes. “Anna?” is a guess, and you can hit it. Tap WHO? or NOT beside the crosshair to put a name right.'
    : 'Public place: a name appears when the person moves like that player’s phone, or when you tap WHO? Without a name a shot counts only if the clothes clearly match a player.';
}

/**
 * Public place: this player's phone gives no movement, so the others confirm them by tap. Only said once it is known: after
 * Ready, after a match, or for an app that cannot send it. The host has no Ready: `hostSettled` = in the lobby long enough for the
 * phone to have found out.
 */
export function confirmedByTapOnly(p: PlayerState, room: RoomSnapshot, hostSettled = true): boolean {
  if (room.settings.place !== 'public' || p.motion === 'ok') return false;
  return p.ready || (p.id === room.hostId && hostSettled) || room.results !== null || (p.protocol ?? 1) < MOTION_PROTOCOL_VERSION;
}

/**
 * Short read-only summary of the lobby's "Match settings" card. The match length is not in it: the lobby shows it
 * up front in its own card (issue #53).
 */
export function settingsSummary(s: GameSettings): string[] {
  const limit = s.bonuses && s.killLimit > 0 ? `${s.killLimit * KILL_POINTS} points` : killLimitLabel(s.killLimit);
  return [placeLabel(s.place), modeLabel(s.mode), limit, `${s.maxHealth} HP`, `${s.respawnSec}s respawn`, s.bonuses ? 'Bonus targets' : 'No bonuses'];
}

/** Host taps the lobby shows before the server's snapshot confirms them: the value and until when (ms) to trust it. */
export type PendingSettings = { [K in keyof GameSettings]?: { value: GameSettings[K]; until: number } };

function put<K extends keyof GameSettings>(s: GameSettings, key: K, value: GameSettings[K]): void {
  s[key] = value;
}

/**
 * The settings the lobby shows: the snapshot's, overlaid with the host's unconfirmed taps, so an older snapshot
 * that arrives after a newer tap does not flip the picker back for a moment. A tap is dropped from `pending` (which
 * is updated in place) once a snapshot carries its value, or once it expires — the server ignored or refused it.
 */
export function withPendingSettings(s: GameSettings, pending: PendingSettings, now: number): GameSettings {
  const out: GameSettings = { ...s };
  for (const key of Object.keys(pending) as (keyof GameSettings)[]) {
    const p = pending[key];
    if (!p || now >= p.until || s[key] === p.value) {
      delete pending[key];
      continue;
    }
    put(out, key, p.value);
  }
  return out;
}

export function inviteUrl(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, '')}/?room=${encodeURIComponent(code)}`;
}

export function accuracyLabel(shots: number, hits: number): string {
  return shots > 0 ? `${Math.round(accuracy(shots, hits) * 100)}%` : '—';
}

export function connectedCount(players: readonly PlayerState[]): number {
  let n = 0;
  for (const p of players) if (p.connected) n++;
  return n;
}

/** Why the host cannot start yet, or null when starting is allowed. */
export function startBlockReason(room: RoomSnapshot): string | null {
  if (room.phase !== 'lobby') return 'Match in progress';
  const connected = connectedCount(room.players);
  if (connected < MIN_PLAYERS_TO_START) {
    const missing = MIN_PLAYERS_TO_START - connected;
    return `Waiting for ${missing} more player${missing === 1 ? '' : 's'}`;
  }
  return null;
}

/**
 * Outfit scans matter as soon as there is an opponent: they tell players apart, and tell players from other
 * people in the room (SPEC §5.5, ADR-0036).
 */
export function outfitScanMatters(playerCount: number): boolean {
  return playerCount >= 2;
}

/** Players who have not scanned their outfit, when that matters. */
export function unscannedWarning(players: readonly PlayerState[], place: Place = 'private'): string | null {
  if (!outfitScanMatters(players.length)) return null;
  const missing = players.filter((p) => !p.signature).length;
  if (missing === 0) return null;
  const who = `${missing} of ${players.length} players still need to scan their outfit`;
  if (place === 'public') return `${who} — without it you have to say who somebody is: aim at them and tap WHO?`;
  return `${who} — the game tells players from other people by their clothes.`;
}

/** Why the match ended. With bonus targets the kill limit is a score limit (the wire keeps 'kill_limit', ADR-0034). */
export function endReasonLabel(reason: EndReason, bonuses = false): string {
  switch (reason) {
    case 'time':
      return 'Time is up';
    case 'kill_limit':
      return bonuses ? 'Score limit reached' : 'Kill limit reached';
    case 'host_ended':
      return 'Ended by the host';
    case 'not_enough_players':
      return 'Not enough players left';
  }
}

export interface Banner {
  title: string;
  subtitle: string;
  tone: 'win' | 'lose' | 'draw';
}

/** Winner banner text from the local player's point of view. */
export function winnerBanner(results: MatchResults, myId: string | null, myTeam: TeamId | null, nameOf: (id: string) => string): Banner {
  const subtitle = endReasonLabel(results.reason, results.bonuses === true);
  if (results.teamScores) {
    const t = results.winnerTeam;
    if (t === null) return { title: 'Draw', subtitle, tone: 'draw' };
    const team = `${TEAM_NAMES[t]} team wins`;
    if (myTeam === null) return { title: team, subtitle, tone: 'draw' };
    return myTeam === t ? { title: 'Your team wins!', subtitle: `${TEAM_NAMES[t]} · ${subtitle}`, tone: 'win' } : { title: team, subtitle, tone: 'lose' };
  }
  const winners = results.winnerIds;
  if (winners.length === 0) return { title: 'No winner', subtitle, tone: 'draw' };
  const iWon = myId !== null && winners.includes(myId);
  if (winners.length === 1) {
    return iWon ? { title: 'You win!', subtitle, tone: 'win' } : { title: `${nameOf(winners[0])} wins`, subtitle, tone: 'lose' };
  }
  const names = winners.map(nameOf).join(' & ');
  return { title: iWon ? 'Shared victory!' : 'Draw', subtitle: `${names} · ${subtitle}`, tone: iWon ? 'win' : 'draw' };
}

/** Did the local player (or their team) win? Drives the victory / defeat jingle. */
export function didIWin(results: MatchResults, myId: string | null, myTeam: TeamId | null): boolean {
  if (results.teamScores) return myTeam !== null && results.winnerTeam === myTeam;
  return myId !== null && results.winnerIds.includes(myId);
}

/** 1 → "1st", 2 → "2nd", 11 → "11th" … */
export function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th';
  return `${n}${suffix}`;
}
