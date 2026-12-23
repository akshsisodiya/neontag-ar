// Results: winner banner, team scores, standings (rank, name, K, D, accuracy, headshots); host: Back to lobby.
// With bonus targets (ADR-0034) a SCORE column (100 per kill + bonus points, "◆n" claims under it) follows the name,
// teams show their points under the kills, and HS gives way when the table is narrow (a container query in CSS).

import { BONUS_POINTS, KILL_POINTS, TEAM_COLORS, TEAM_NAMES } from '../../../../shared/constants';
import type { MatchResults, Standing } from '../../../../shared/protocol';
import type { Screen } from '../../types';
import { Disposer, h, setClass, setText } from '../dom';
import { accuracyLabel, didIWin, ordinal, winnerBanner } from '../format';
import { connectionChip, type ShellContext } from '../shell';
import { button, confirmSheet, iconButton, setButtonLabel, type SheetHandle } from '../widgets';

/** Results whose jingle already played (endedAt), so re-opening the screen stays quiet. */
let jinglePlayedFor: number | null = null;

/**
 * After sending 'lobby' the button stays locked this long (or until the phase changes): a double tap would
 * otherwise send a second 'lobby' that the server rejects with INVALID_STATE ("Not possible right now").
 * Same pattern as the lobby's Start lock.
 */
const LOBBY_LOCK_MS = 2000;

export function createResultsScreen(ctx: ShellContext): Screen {
  const d = new Disposer();
  let leaveAsk: SheetHandle | null = null;

  return {
    mount(root: HTMLElement) {
      const { store, conn } = ctx;
      const chip = connectionChip();
      const header = h('header', { class: 'scr-top' }, h('div', { class: 'scr-top__title', text: 'Match over' }), chip.el);

      // Outcome card (Graphite, #57): eyebrow (Victory / Defeat / Result, and your place), the outcome, how it
      // ended, and three of your own numbers (score with bonus targets, else headshots; kills / deaths; accuracy).
      const eyebrow = h('span', { class: 'res-banner__eyebrow' });
      const title = h('h1', { class: 'res-banner__title', testid: 'results-title' });
      const subtitle = h('p', { class: 'res-banner__sub' });
      const statScore = h('b');
      const statHs = h('b');
      const statKd = h('b');
      const statAcc = h('b');
      const stat = (value: HTMLElement, label: string): HTMLElement => h('div', { class: 'res-stat' }, value, h('span', { text: label }));
      const scoreStat = stat(statScore, 'Score');
      const hsStat = stat(statHs, 'Headshots');
      const stats = h('div', { class: 'res-stats', hidden: true }, scoreStat, hsStat, stat(statKd, 'K / D'), stat(statAcc, 'Accuracy'));
      const banner = h('section', { class: 'res-banner', testid: 'results-banner' }, eyebrow, title, subtitle, stats);

      const teamScore = (t: 0 | 1): { el: HTMLElement; value: HTMLElement; points: HTMLElement } => {
        const value = h('span', { class: 'res-team__score' });
        const points = h('span', { class: 'res-team__points', hidden: true, testid: `results-team-points-${t}` });
        const el = h('div', { class: `res-team res-team--${t}` }, h('span', { class: 'res-team__name', text: TEAM_NAMES[t] }), value, points);
        el.style.setProperty('--tc', TEAM_COLORS[t]);
        return { el, value, points };
      };
      const red = teamScore(0);
      const blue = teamScore(1);
      const teams = h('section', { class: 'res-teams', testid: 'results-teams', hidden: true }, red.el, h('span', { class: 'res-teams__vs', text: 'vs' }), blue.el);

      const tbody = h('tbody');
      const scoreTh = h('th', { text: 'Score', attrs: { scope: 'col', title: 'Score: 100 per kill, 25 per bonus', class: 'res-table__score' } });
      const table = h(
        'table',
        { class: 'res-table', testid: 'results-table' },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', { text: '#', attrs: { scope: 'col' } }),
            h('th', { text: 'Player', attrs: { scope: 'col', class: 'res-table__name' } }),
            scoreTh,
            h('th', { text: 'K', attrs: { scope: 'col', title: 'Kills' } }),
            h('th', { text: 'D', attrs: { scope: 'col', title: 'Deaths' } }),
            h('th', { text: 'Acc', attrs: { scope: 'col', title: 'Accuracy' } }),
            h('th', { text: 'HS', attrs: { scope: 'col', title: 'Headshots', class: 'res-table__hs' } }),
          ),
        ),
        tbody,
      );
      const empty = h('p', { class: 'ui-note', text: 'No results to show.', hidden: true });
      const scoreNote = h('span', { text: `Score: ${KILL_POINTS} per kill, ${BONUS_POINTS} per bonus target` });
      const foot = h('p', { class: 'res-foot' }, scoreNote, h('span', { class: 'res-foot__hs', text: 'HS = headshots' }));
      const card = h('section', { class: 'ui-card res-card', attrs: { 'aria-label': 'Standings' } }, table, empty, foot);

      const waiting = h('p', { class: 'res-waiting', testid: 'results-waiting' });
      const backBtn = button('Back to lobby', { variant: 'primary', icon: 'users', testid: 'results-back', lockLandscape: true });
      let lobbyLockedUntil = 0;
      backBtn.addEventListener('click', () => {
        const room = store.room;
        if (!room) return;
        if (room.phase === 'lobby') ctx.navigate({ name: 'lobby' });
        else if (Date.now() < lobbyLockedUntil) return;
        else if (!conn.send({ t: 'lobby' })) ctx.toast('Not connected — try again in a moment', 'error');
        else {
          lobbyLockedUntil = Date.now() + LOBBY_LOCK_MS;
          render();
          d.timeout(render, LOBBY_LOCK_MS + 50);
        }
      });
      const leaveBtn = iconButton('exit', 'Leave the room', { testid: 'results-leave', cls: 'res-leave', onClick: () => store.leave() });
      const footer = h('footer', { class: 'scr-actions' }, waiting, backBtn, leaveBtn);

      root.append(h('main', { class: 'scr scr--results', testid: 'screen-results' }, header, banner, teams, card, footer));

      let renderedFor: MatchResults | null = null;

      function renderTable(results: MatchResults): void {
        const myId = store.myId;
        const bonuses = results.bonuses === true;
        scoreTh.hidden = !bonuses;
        setClass(table, 'has-score', bonuses);
        const rows = results.standings.map((s: Standing) => {
          const tr = h(
            'tr',
            { class: `res-row${s.playerId === myId ? ' is-me' : ''}${s.rank === 1 ? ' is-first' : ''}`, testid: 'results-row' },
            h('td', { class: 'res-table__rank', text: String(s.rank) }),
            h(
              'td',
              { class: 'res-table__name' },
              h('span', { class: 'res-dot', attrs: { 'aria-hidden': 'true' } }),
              h('span', { class: 'res-name', text: s.name }),
              s.playerId === myId ? h('span', { class: 'ui-tag', text: 'You' }) : null,
            ),
            bonuses
              ? h(
                  'td',
                  { class: 'res-table__score', testid: 'results-score' },
                  h('span', { class: 'res-score', text: String(s.score) }),
                  h('span', { class: 'res-claims', text: `◆${s.bonusClaims}`, attrs: { title: `${s.bonusClaims} bonus targets` } }),
                )
              : null,
            h('td', { class: 'res-table__k', text: String(s.kills) }),
            h('td', { class: 'res-table__d', text: String(s.deaths) }),
            h('td', { text: accuracyLabel(s.shots, s.hits) }),
            h('td', { class: 'res-table__hs', text: String(s.headshots) }),
          );
          tr.style.setProperty('--pc', s.team !== null ? TEAM_COLORS[s.team] : s.color);
          return tr;
        });
        tbody.replaceChildren(...rows);
        empty.hidden = rows.length > 0;
        table.hidden = rows.length === 0;
        foot.hidden = rows.length === 0;
        scoreNote.hidden = !bonuses;

        // Your own line in the outcome card.
        const mine = results.standings.find((s) => s.playerId === myId) ?? null;
        stats.hidden = !mine;
        if (mine) {
          scoreStat.hidden = !bonuses;
          hsStat.hidden = bonuses;
          setText(statScore, String(mine.score));
          setText(statHs, String(mine.headshots));
          setText(statKd, `${mine.kills} / ${mine.deaths}`);
          setText(statAcc, accuracyLabel(mine.shots, mine.hits));
        }
      }

      function render(): void {
        const room = store.room;
        const results = room?.results ?? null;
        chip.update(conn.status);
        if (!room || !results) {
          setText(title, 'No results');
          setText(subtitle, room ? 'The last match has no results yet.' : 'You are not in a room.');
          setText(eyebrow, 'Result');
          stats.hidden = true;
          foot.hidden = true;
          table.hidden = true;
          empty.hidden = false;
          backBtn.hidden = !room;
          waiting.hidden = true;
          return;
        }
        const me = store.me();
        const nameOf = (id: string): string => results.standings.find((s) => s.playerId === id)?.name ?? store.player(id)?.name ?? 'Someone';
        const b = winnerBanner(results, store.myId, me?.team ?? null, nameOf);
        setText(title, b.title);
        setText(subtitle, b.subtitle);
        banner.dataset.tone = b.tone;
        const mine = results.standings.find((s) => s.playerId === store.myId);
        const outcome = b.tone === 'win' ? 'Victory' : b.tone === 'lose' ? 'Defeat' : 'Result'; // the page title already says "Match over"
        setText(eyebrow, mine ? `${outcome} · ${ordinal(mine.rank)} of ${results.standings.length}` : outcome);
        if (results.teamScores) {
          teams.hidden = false;
          setText(red.value, String(results.teamScores[0]));
          setText(blue.value, String(results.teamScores[1]));
          setClass(red.el, 'is-winner', results.winnerTeam === 0);
          setClass(blue.el, 'is-winner', results.winnerTeam === 1);
          const pts = results.teamPoints ?? null;
          red.points.hidden = blue.points.hidden = !pts;
          if (pts) {
            setText(red.points, `${pts[0]} pts`);
            setText(blue.points, `${pts[1]} pts`);
          }
        } else {
          teams.hidden = true;
        }
        if (renderedFor !== results) {
          renderedFor = results;
          renderTable(results);
        }

        const host = store.isHost();
        const inLobby = room.phase === 'lobby';
        // Viewing the last results from the lobby: everyone may go back. After a match: the host decides.
        backBtn.hidden = !inLobby && !host;
        setButtonLabel(backBtn, 'Back to lobby', inLobby || conn.status === 'open' ? undefined : 'Reconnecting…');
        backBtn.disabled = !inLobby && (conn.status !== 'open' || Date.now() < lobbyLockedUntil);
        waiting.hidden = inLobby || host;
        const hostName = store.player(room.hostId)?.name ?? 'the host';
        setText(waiting, `Waiting for ${hostName} to return to the lobby…`);

        if (room.phase === 'ended' && jinglePlayedFor !== results.endedAt) {
          jinglePlayedFor = results.endedAt;
          ctx.sfx.play(didIWin(results, store.myId, me?.team ?? null) ? 'victory' : 'defeat');
        }
      }

      render();
      d.add(store.subscribe(render));
      d.add(conn.onStatus(render));
    },

    unmount() {
      leaveAsk?.close();
      leaveAsk = null;
      d.dispose();
    },

    /** System back (ADR-0021): back to the lobby when it is open again, otherwise ask before leaving the room. */
    onBack() {
      if (ctx.store.room?.phase === 'lobby') {
        ctx.navigate({ name: 'lobby' });
        return;
      }
      if (leaveAsk) return;
      const ask = confirmSheet({ title: 'Leave the room?', text: 'You can join again with the room code.', okLabel: 'Leave', cancelLabel: 'Stay', testid: 'leave-sheet' });
      leaveAsk = ask;
      void ask.result.then((ok) => {
        if (leaveAsk === ask) leaveAsk = null;
        if (ok) ctx.store.leave();
      });
    },
  };
}
