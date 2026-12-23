// Stands in for the match until the native HUD exists. The player stays in the room and sends nothing, so the match of
// the web players goes on undisturbed. A host can still bring everybody back to the lobby after it.

import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useApp } from '../app/AppContext';
import { formatClock, winnerBanner } from '../logic';
import { color } from '../theme/tokens';
import { Button, Card, Page, T } from '../ui/components';

export function MatchScreen() {
  const app = useApp();
  const { store, conn } = app.services;
  const { room } = store;
  const [, tick] = useState(0);
  const running = room !== null && room.phase !== 'ended';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, [running]);

  if (!room) return null;
  const leave = { label: 'Leave', onPress: () => app.askLeave() };

  if (room.phase === 'ended') {
    const banner = room.results
      ? winnerBanner(room.results, store.myId, store.me()?.team ?? null, (id) => room.results?.standings.find((s) => s.playerId === id)?.name ?? 'Player')
      : null;
    return (
      <Page title="Match over" back={leave} testID="screen-match">
        <View style={styles.center}>
          <Card style={styles.card}>
            <T variant="title" testID="match-result">
              {banner?.title ?? 'Match over'}
            </T>
            {banner ? <T>{banner.subtitle}</T> : null}
            {store.isHost() ? (
              <Button label="Back to lobby" aside="For everyone" variant="primary" disabled={conn.status !== 'open'} onPress={() => app.send({ t: 'lobby' })} testID="match-lobby" />
            ) : (
              <T variant="note">The host brings everyone back to the lobby.</T>
            )}
          </Card>
        </View>
      </Page>
    );
  }

  const left = room.phaseEndsAt === null ? null : formatClock(room.phaseEndsAt - store.serverNow());
  return (
    <Page title={room.phase === 'countdown' ? 'Match starting' : 'Match running'} back={leave} testID="screen-match">
      <View style={styles.center}>
        <Card style={styles.card}>
          {left ? (
            <T variant="title" style={styles.clock} testID="match-clock">
              {left}
            </T>
          ) : null}
          <T variant="heading">Playing in the app comes next</T>
          <T>
            You are still in room {room.code}, and the others can tag you. To play in this match, leave here and join with the code in your phone’s browser.
          </T>
        </Card>
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  card: { maxWidth: 460 },
  clock: { color: color.accent, fontVariant: ['tabular-nums'] },
});
