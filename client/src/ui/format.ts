// Pure formatting / derivation helpers for the lobby and results screens (unit-tested).

import { MIN_PLAYERS_TO_START, TEAM_NAMES, type GameSettings, type TeamId } from '../../../shared/constants';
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

/** Short read-only summary of the match settings (lobby, non-host view). */
export function settingsSummary(s: GameSettings): string[] {
  return [modeLabel(s.mode), durationLabel(s.durationSec), killLimitLabel(s.killLimit), `${s.maxHealth} HP`, `${s.respawnSec}s respawn`];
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

/** Players who have not scanned their outfit, when that matters (3+ players). */
/**
 * Outfit scans only matter from 3 players on: with a single opponent every detected person is that opponent
 * (SPEC §5.5), so a 2-player game needs no scan.
 */
export function outfitScanMatters(playerCount: number): boolean {
  return playerCount >= 3;
}

export function unscannedWarning(players: readonly PlayerState[]): string | null {
  if (!outfitScanMatters(players.length)) return null;
  const missing = players.filter((p) => !p.signature).length;
  if (missing === 0) return null;
  return `${missing} of ${players.length} players still need to scan their outfit — with 3+ players the game can only tell people apart by their clothes.`;
}

export function endReasonLabel(reason: EndReason): string {
  switch (reason) {
    case 'time':
      return 'Time is up';
    case 'kill_limit':
      return 'Kill limit reached';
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
  const subtitle = endReasonLabel(results.reason);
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
