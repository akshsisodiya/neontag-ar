// The end of a match: who won, the standings, and the host's way back to the lobby (client/src/ui/screens/ResultsScreen.ts).

import { useEffect, useState } from 'react';
import { PixelRatio, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../../app/AppContext';
import { warmLobbyPictures } from '../../draw/lobbyPictures';
import {
  BONUS_POINTS,
  KILL_POINTS,
  TEAM_COLORS,
  TEAM_NAMES,
  accuracyLabel,
  didIWin,
  figureFor,
  lookOf,
  ordinal,
  winnerBanner,
  type MatchResults,
  type RoomSnapshot,
  type Standing,
} from '../../logic';
import { color, font, radius } from '../../theme/tokens';
import { Icon } from '../../ui/Icon';
import { Button, Card, MAX_FONT_SCALE, Page, T, Tag } from '../../ui/components';

/** A second tap would only earn an error. */
const LOBBY_LOCK_MS = 2000;
/** Widths at normal text size. */
const RANK = 20;
const COLUMNS = [{ head: 'K', width: 26 }, { head: 'D', width: 26 }, { head: 'Acc', width: 48 }, { head: 'HS', width: 28 }];
const BONUS_COLUMNS = [{ head: 'Score', width: 48 }, ...COLUMNS.slice(0, 3)];
/** From this much room on, at normal text size, the table stands beside the outcome. Below, long names would be cut in it. */
const WIDE = 705;
/** The columns grow with the text of the phone. */
const useTextScale = (): number => Math.min(MAX_FONT_SCALE, Math.max(1, useWindowDimensions().fontScale));
const OUTCOME = { win: 'Victory', lose: 'Defeat', draw: 'Result' } as const;
const TONE = { win: color.accent, lose: color.danger, draw: color.text3 } as const;

/** `last`: opened from the lobby, long after the match. */
export function Results({ room, last = false }: { room: RoomSnapshot; last?: boolean }) {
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
    if (endedAt !== null && !last) sfx.play(won ? 'victory' : 'defeat');
    // Once for every match, not when something else about it changes: `won` is left out on purpose.
  }, [endedAt, last, sfx]);

  const { width, height } = useWindowDimensions();
  // The match took the pictures of the lobby; most groups go back there.
  const { players } = room;
  useEffect(() => {
    const timer = setTimeout(() => {
      const figures = players.map((p, i) => figureFor(lookOf(p, i), p.signature !== null, 'idle', p.swatch));
      warmLobbyPictures(width, height, PixelRatio.get(), figures);
    }, 600);
    return () => clearTimeout(timer);
  }, [width, height, players]);
  const insets = useSafeAreaInsets();
  const scale = useTextScale();
  const wide = width - insets.left - insets.right - 32 >= WIDE + 200 * (scale - 1);

  const nameOf = (id: string): string => results?.standings.find((s) => s.playerId === id)?.name ?? store.player(id)?.name ?? 'Someone';
  const banner = results ? winnerBanner(results, myId, team, nameOf) : null;
  const tone = TONE[banner?.tone ?? 'draw'];
  const mine = results?.standings.find((s) => s.playerId === myId);
  const online = conn.status === 'open';

  const outcome = (
    <Card style={[styles.outcome, !wide && styles.fill]}>
      <View style={[styles.edge, { backgroundColor: tone }]} />
      <View style={styles.eyebrow}>
        {banner?.tone === 'win' ? <Icon name="trophy" size={16} ink={tone} /> : null}
        <T variant="kicker" style={{ color: tone }}>
          {`${OUTCOME[banner?.tone ?? 'draw']}${mine && results ? ` · ${ordinal(mine.rank)} of ${results.standings.length}` : ''}`}
        </T>
      </View>
      <T variant="title" accessibilityRole="header" numberOfLines={2} style={styles.title} testID="results-title">
        {banner?.title ?? 'No results'}
      </T>
      {banner ? <T variant="note">{banner.subtitle}</T> : null}
      {wide && mine ? <Mine s={mine} bonuses={results?.bonuses === true} /> : null}
    </Card>
  );
  const next = last ? (
    <Button label="Back to lobby" icon="users" variant="primary" onPress={() => app.back()} testID="results-back" style={styles.next} />
  ) : store.isHost() ? (
    <Button
      label={online ? 'Back to lobby' : 'Reconnecting…'}
      icon="users"
      variant="primary"
      disabled={!online || locked}
      onPress={() => {
        if (app.send({ t: 'lobby' })) setLocked(true);
      }}
      testID="results-lobby"
      style={styles.next}
    />
  ) : (
    <T variant="note" style={!wide && styles.waiting} testID="results-waiting">
      {`Waiting for ${store.player(room.hostId)?.name ?? 'the host'} to return to the lobby…`}
    </T>
  );
  const teams = results?.teamScores ? <Teams results={results} /> : null;
  const table = results && results.standings.length > 0 ? <Standings results={results} myId={myId} scale={scale} /> : null;
  return (
    <Page title={last ? 'Last match' : 'Match over'} back={last ? { label: 'Back', onPress: () => app.back() } : { label: 'Leave', exit: true, onPress: () => app.askLeave() }} testID="screen-results">
      {wide ? (
        <View style={styles.columns}>
          <View style={styles.side}>
            {outcome}
            {next}
          </View>
          <View style={styles.main}>
            {teams}
            {table}
          </View>
        </View>
      ) : (
        <View style={styles.stack}>
          <View style={styles.head}>
            {outcome}
            <View style={styles.headEnd}>{next}</View>
          </View>
          {teams}
          {table}
        </View>
      )}
    </Page>
  );
}

/** Your own line in the outcome card. */
function Mine({ s, bonuses }: { s: Standing; bonuses: boolean }) {
  const figures = [
    bonuses ? ['Score', s.score] : ['Headshots', s.headshots],
    ['K / D', `${s.kills} / ${s.deaths}`],
    ['Accuracy', accuracyLabel(s.shots, s.hits)],
  ];
  return (
    <View style={styles.figures}>
      {figures.map(([label, value]) => (
        <View key={label} style={styles.figure} accessible accessibilityLabel={`${label} ${value}`}>
          <T style={styles.figureValue}>{value}</T>
          <T numberOfLines={1} style={styles.figureLabel}>
            {label}
          </T>
        </View>
      ))}
    </View>
  );
}

function Teams({ results }: { results: MatchResults }) {
  return (
    <View style={styles.teams} testID="results-teams">
      {([0, 1] as const).map((t) => (
        <View key={t} style={[styles.team, results.winnerTeam === t && { borderColor: TEAM_COLORS[t] }]} accessible>
          <T style={[styles.teamName, { color: TEAM_COLORS[t] }]}>{TEAM_NAMES[t]}</T>
          <T style={styles.teamScore}>{results.teamScores?.[t] ?? 0}</T>
          {results.teamPoints ? <T variant="note">{`${results.teamPoints[t]} pts`}</T> : null}
        </View>
      ))}
    </View>
  );
}

function Standings({ results, myId, scale }: { results: MatchResults; myId: string | null; scale: number }) {
  const bonuses = results.bonuses === true;
  return (
    <Card style={styles.table}>
      <View style={[styles.row, styles.tableHead]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <T style={[styles.th, styles.rank, { width: RANK * scale }]}>#</T>
        <T style={[styles.th, styles.fill]}>Player</T>
        {(bonuses ? BONUS_COLUMNS : COLUMNS).map(({ head, width }) => (
          <T key={head} numberOfLines={1} style={[styles.th, styles.number, { width: width * scale }]}>
            {head}
          </T>
        ))}
      </View>
      {results.standings.map((s) => (
        <Row key={s.playerId} s={s} me={s.playerId === myId} bonuses={bonuses} scale={scale} />
      ))}
      <T style={styles.foot}>{bonuses ? `Score: ${KILL_POINTS} per kill, ${BONUS_POINTS} per bonus target` : 'HS = headshots'}</T>
    </Card>
  );
}

function Row({ s, me, bonuses, scale }: { s: Standing; me: boolean; bonuses: boolean; scale: number }) {
  const accuracy = accuracyLabel(s.shots, s.hits);
  const numbers = bonuses ? [s.score, s.kills, s.deaths, accuracy] : [s.kills, s.deaths, accuracy, s.headshots];
  const spoken = `${ordinal(s.rank)}, ${s.name}${me ? ', you' : ''}, ${bonuses ? `score ${s.score}, ` : ''}${s.kills} kills, ${s.deaths} deaths, accuracy ${accuracy}`;
  return (
    <View style={[styles.row, styles.line, me && styles.me]} accessible accessibilityLabel={spoken} testID="results-row">
      <T style={[styles.rankText, styles.rank, { width: RANK * scale }, me && { color: color.accent }]}>{s.rank}</T>
      <View style={[styles.dot, { backgroundColor: s.team !== null ? TEAM_COLORS[s.team] : s.color }]} />
      <View style={[styles.name, styles.fill]} testID="results-name">
        <T numberOfLines={1} style={styles.nameText}>
          {s.name}
        </T>
        {me ? <Tag label="You" tone="accent" /> : null}
      </View>
      {numbers.map((n, i) => (
        <View key={i} style={{ width: (bonuses ? BONUS_COLUMNS : COLUMNS)[i].width * scale }}>
          <T numberOfLines={1} style={[styles.number, bonuses && i === 0 && styles.score]}>
            {n}
          </T>
          {bonuses && i === 0 ? <T numberOfLines={1} style={[styles.number, styles.claims]}>{`◆${s.bonusClaims}`}</T> : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  columns: { flexDirection: 'row', gap: 14 },
  side: { width: 230, gap: 10 },
  main: { flex: 1, gap: 10 },
  stack: { gap: 10 },
  head: { flexDirection: 'row', gap: 10, alignItems: 'stretch' },
  headEnd: { width: 190, justifyContent: 'center' },
  next: { minHeight: 48 },
  waiting: { textAlign: 'center' },
  outcome: { gap: 4, paddingVertical: 14, paddingLeft: 18, overflow: 'hidden' },
  edge: { position: 'absolute', left: 0, top: 14, bottom: 14, width: 2, borderTopRightRadius: 2, borderBottomRightRadius: 2 },
  eyebrow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  title: { fontSize: 26, lineHeight: 31 },
  figures: { flexDirection: 'row', gap: 8, marginTop: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: color.line },
  figure: { flexGrow: 1, gap: 3 },
  figureValue: { color: color.text, fontFamily: font.display, fontSize: 17, lineHeight: 21, fontVariant: ['tabular-nums'] },
  figureLabel: { color: color.text4, fontFamily: font.medium, fontSize: 9, lineHeight: 12, letterSpacing: 0.8, textTransform: 'uppercase' },
  teams: { flexDirection: 'row', gap: 8 },
  team: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 14, borderRadius: radius.md, borderWidth: 1, borderColor: color.line, backgroundColor: color.surface },
  teamName: { flex: 1, fontFamily: font.semibold, fontSize: 10.5, lineHeight: 14, letterSpacing: 1.4, textTransform: 'uppercase' },
  teamScore: { color: color.text, fontFamily: font.display, fontSize: 22, lineHeight: 27, fontVariant: ['tabular-nums'] },
  table: { padding: 0, paddingVertical: 4, gap: 0, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
  tableHead: { minHeight: 30 },
  th: { color: color.text4, fontFamily: font.semibold, fontSize: 10, lineHeight: 13, letterSpacing: 1, textTransform: 'uppercase' },
  line: { minHeight: 42, borderTopWidth: 1, borderTopColor: color.line, borderLeftWidth: 2, borderLeftColor: 'transparent', paddingLeft: 10 },
  me: { backgroundColor: '#13181a', borderLeftColor: color.accent },
  rank: { textAlign: 'center' },
  rankText: { color: color.text4, fontFamily: font.display, fontVariant: ['tabular-nums'] },
  dot: { width: 8, height: 8, borderRadius: 4 },
  name: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  nameText: { flexShrink: 1, color: color.text, fontFamily: font.display, fontSize: 14, lineHeight: 18 },
  number: { textAlign: 'right', fontFamily: font.medium, fontVariant: ['tabular-nums'] },
  score: { color: color.text, fontFamily: font.display, fontSize: 14.5, lineHeight: 17 },
  claims: { color: color.warn, fontFamily: font.semibold, fontSize: 10.5, lineHeight: 14 },
  foot: { color: color.text4, fontFamily: font.regular, fontSize: 11, lineHeight: 15, paddingHorizontal: 12, paddingTop: 9, paddingBottom: 6, borderTopWidth: 1, borderTopColor: color.line },
});
