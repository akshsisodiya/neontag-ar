// The end of a match: who won, the standings, and the host's way back to the lobby (client/src/ui/screens/ResultsScreen.ts).

import { useEffect, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { useApp } from '../../app/AppContext';
import {
  BONUS_POINTS,
  KILL_POINTS,
  TEAM_COLORS,
  TEAM_NAMES,
  accuracyLabel,
  didIWin,
  ordinal,
  winnerBanner,
  type MatchResults,
  type RoomSnapshot,
  type Standing,
} from '../../logic';
import { color } from '../../theme/tokens';
import { Button, Card, Columns, MAX_FONT_SCALE, Page, T } from '../../ui/components';

/** A second tap would only earn an error. */
const LOBBY_LOCK_MS = 2000;
/** Widths at normal text size. */
const RANK = 20;
const COLUMNS = [{ head: 'K', width: 28 }, { head: 'D', width: 28 }, { head: 'Acc', width: 44 }, { head: 'HS', width: 28 }];
const BONUS_COLUMNS = [{ head: 'Score', width: 48 }, ...COLUMNS.slice(0, 3)];
/** The columns grow with the text of the phone. */
const useTextScale = (): number => Math.min(MAX_FONT_SCALE, Math.max(1, useWindowDimensions().fontScale));
const OUTCOME = { win: 'Victory', lose: 'Defeat', draw: 'Result' } as const;

export function Results({ room }: { room: RoomSnapshot }) {
  const app = useApp();
  const { store, conn, sfx } = app.services;
  const { results } = room;
  const { myId } = store;
  const team = store.me()?.team ?? null;
  const [locked, setLocked] = useState(false);
  useEffect(() => {
    if (!locked) return;
    const timer = setTimeout(() => setLocked(false), LOBBY_LOCK_MS);
    return () => clearTimeout(timer);
  }, [locked]);

  const endedAt = results?.endedAt ?? null;
  const won = results !== null && didIWin(results, myId, team);
  useEffect(() => {
    if (endedAt !== null) sfx.play(won ? 'victory' : 'defeat');
    // Once for every match, not when something else about it changes: `won` is left out on purpose.
  }, [endedAt, sfx]);

  const nameOf = (id: string): string => results?.standings.find((s) => s.playerId === id)?.name ?? store.player(id)?.name ?? 'Someone';
  const banner = results ? winnerBanner(results, myId, team, nameOf) : null;
  const mine = results?.standings.find((s) => s.playerId === myId);
  const online = conn.status === 'open';
  return (
    <Page title="Match over" back={{ label: 'Leave', onPress: () => app.askLeave() }} testID="screen-results">
      <View style={styles.page}>
        <Columns
          left={
            <Card>
              <T variant="kicker" style={banner?.tone === 'win' && { color: color.accent }}>
                {`${OUTCOME[banner?.tone ?? 'draw']}${mine && results ? ` · ${ordinal(mine.rank)} of ${results.standings.length}` : ''}`}
              </T>
              <T variant="title" accessibilityRole="header" testID="results-title">
                {banner?.title ?? 'No results'}
              </T>
              {banner ? <T>{banner.subtitle}</T> : null}
              {results?.teamScores ? <Teams results={results} /> : null}
            </Card>
          }
          right={
            store.isHost() ? (
              <Button
                label="Back to lobby"
                aside={online ? 'For everyone' : 'Reconnecting…'}
                variant="primary"
                disabled={!online || locked}
                onPress={() => {
                  if (app.send({ t: 'lobby' })) setLocked(true);
                }}
                testID="results-lobby"
              />
            ) : (
              <T variant="note" testID="results-waiting">
                {`Waiting for ${store.player(room.hostId)?.name ?? 'the host'} to return to the lobby…`}
              </T>
            )
          }
        />
        {results ? <Standings results={results} myId={myId} /> : null}
      </View>
    </Page>
  );
}

function Teams({ results }: { results: MatchResults }) {
  return (
    <View style={styles.row} testID="results-teams">
      {([0, 1] as const).map((t) => (
        <T key={t} variant="strong" style={{ color: TEAM_COLORS[t] }}>
          {`${TEAM_NAMES[t]} ${results.teamScores?.[t] ?? 0}${results.teamPoints ? ` · ${results.teamPoints[t]} pts` : ''}`}
        </T>
      ))}
    </View>
  );
}

/** Over the whole width of the screen: in half of it a small phone has no room for the names. */
function Standings({ results, myId }: { results: MatchResults; myId: string | null }) {
  const bonuses = results.bonuses === true;
  const scale = useTextScale();
  return (
    <Card>
      <View style={styles.row} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <T variant="kicker" style={[styles.rank, { width: RANK * scale }]}>
          #
        </T>
        <T variant="kicker" numberOfLines={1} style={styles.fill}>
          Player
        </T>
        {(bonuses ? BONUS_COLUMNS : COLUMNS).map(({ head, width }) => (
          <T key={head} variant="kicker" numberOfLines={1} style={[styles.number, { width: width * scale }]}>
            {head}
          </T>
        ))}
      </View>
      {results.standings.map((s) => (
        <Row key={s.playerId} s={s} me={s.playerId === myId} bonuses={bonuses} scale={scale} />
      ))}
      <T variant="note">{bonuses ? `Score: ${KILL_POINTS} per kill, ${BONUS_POINTS} per bonus target` : 'HS = headshots'}</T>
    </Card>
  );
}

function Row({ s, me, bonuses, scale }: { s: Standing; me: boolean; bonuses: boolean; scale: number }) {
  const accuracy = accuracyLabel(s.shots, s.hits);
  const numbers = bonuses ? [s.score, s.kills, s.deaths, accuracy] : [s.kills, s.deaths, accuracy, s.headshots];
  const spoken = `${ordinal(s.rank)}, ${s.name}${me ? ', you' : ''}, ${bonuses ? `score ${s.score}, ` : ''}${s.kills} kills, ${s.deaths} deaths, accuracy ${accuracy}`;
  return (
    <View style={styles.row} accessible accessibilityLabel={spoken} testID="results-row">
      <T style={[styles.rank, { width: RANK * scale }]}>{s.rank}</T>
      <View style={[styles.dot, { backgroundColor: s.team !== null ? TEAM_COLORS[s.team] : s.color }]} />
      <View style={[styles.row, styles.fill]} testID="results-name">
        <T variant="strong" numberOfLines={1} style={[styles.name, me && { color: color.accent }]}>
          {s.name}
        </T>
        {me ? (
          <T variant="kicker" style={{ color: color.accent }}>
            you
          </T>
        ) : null}
      </View>
      {numbers.map((n, i) => (
        <T key={i} numberOfLines={1} style={[styles.number, { width: (bonuses ? BONUS_COLUMNS : COLUMNS)[i].width * scale }]}>
          {n}
        </T>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { gap: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rank: { fontVariant: ['tabular-nums'] },
  dot: { width: 8, height: 8, borderRadius: 4 },
  fill: { flex: 1 },
  name: { flexShrink: 1 },
  number: { textAlign: 'right', fontVariant: ['tabular-nums'] },
});
