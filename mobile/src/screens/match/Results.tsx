// The end of a match: who won, the standings, and the host's way back to the lobby (client/src/ui/screens/ResultsScreen.ts).

import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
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
import { Button, Card, Columns, Page, T } from '../../ui/components';

/** A second tap would only earn an error. */
const LOBBY_LOCK_MS = 2000;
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
      <Columns
        left={
          <>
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
            {store.isHost() ? (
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
            )}
          </>
        }
        right={results ? <Standings results={results} myId={myId} /> : null}
      />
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

function Standings({ results, myId }: { results: MatchResults; myId: string | null }) {
  const bonuses = results.bonuses === true;
  return (
    <Card>
      <View style={styles.row} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <T variant="kicker" style={styles.rank}>
          #
        </T>
        <T variant="kicker" style={styles.name}>
          Player
        </T>
        {(bonuses ? ['Score', 'K', 'D', 'Acc'] : ['K', 'D', 'Acc', 'HS']).map((h) => (
          <T key={h} variant="kicker" style={styles.number}>
            {h}
          </T>
        ))}
      </View>
      {results.standings.map((s) => (
        <Row key={s.playerId} s={s} me={s.playerId === myId} bonuses={bonuses} />
      ))}
      <T variant="note">{bonuses ? `Score: ${KILL_POINTS} per kill, ${BONUS_POINTS} per bonus target` : 'HS = headshots'}</T>
    </Card>
  );
}

function Row({ s, me, bonuses }: { s: Standing; me: boolean; bonuses: boolean }) {
  const accuracy = accuracyLabel(s.shots, s.hits);
  const numbers = bonuses ? [s.score, s.kills, s.deaths, accuracy] : [s.kills, s.deaths, accuracy, s.headshots];
  const spoken = `${ordinal(s.rank)}, ${s.name}${me ? ', you' : ''}, ${bonuses ? `score ${s.score}, ` : ''}${s.kills} kills, ${s.deaths} deaths, accuracy ${accuracy}`;
  return (
    <View style={styles.row} accessible accessibilityLabel={spoken} testID="results-row">
      <T style={styles.rank}>{s.rank}</T>
      <View style={[styles.dot, { backgroundColor: s.team !== null ? TEAM_COLORS[s.team] : s.color }]} />
      <T variant="strong" numberOfLines={1} style={[styles.name, me && { color: color.accent }]}>
        {me ? `${s.name} (you)` : s.name}
      </T>
      {numbers.map((n, i) => (
        <T key={i} numberOfLines={1} style={styles.number}>
          {n}
        </T>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rank: { width: 20, fontVariant: ['tabular-nums'] },
  dot: { width: 8, height: 8, borderRadius: 4 },
  name: { flex: 1 },
  number: { width: 44, textAlign: 'right', fontVariant: ['tabular-nums'] },
});
