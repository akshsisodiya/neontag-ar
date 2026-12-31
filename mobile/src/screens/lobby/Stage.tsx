// The squad stage: the drawing (stagePainter.ts), and over it what is touched and read. One button per player.

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import type { LobbyPictures } from '../../draw/lobbyPictures';
import { StillCanvas } from '../../draw/StillCanvas';
import { TEAM_COLORS, describePlayer, layoutStage, type StageArea, type StageFigure, type StageLayout, type StagePlayer, type Word } from '../../logic';
import { color, font } from '../../theme/tokens';
import { Icon } from '../../ui/Icon';
import { Appear, lessMotion } from '../../ui/motion';
import { GLIDE_MS, glide } from './glide';
import { StagePainter } from './stagePainter';

interface StageProps {
  pictures: LobbyPictures | null;
  players: readonly StagePlayer[];
  layout: StageLayout;
  /** Its size, to tell a turned phone from players who come and go. */
  screen: string;
  onPlayer(id: string): void;
  onFree(): void;
}

/** The stage appears as one piece, once the arena and everybody on it are drawn; after this time (ms) with what is there. */
const WAIT_MS = 2500;
const FADE_MS = 240;

export function useStageLayout(pictures: LobbyPictures | null, players: readonly StagePlayer[], area: StageArea): StageLayout {
  // A plain comparison by value: the screen renders with every message of the room.
  const key = JSON.stringify([players, area]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for players and area.
  return useMemo(() => layoutStage(players, area, pictures?.measure), [key, pictures]);
}

export function Stage({ pictures, players, layout, screen, onPlayer, onFree }: StageProps) {
  const painter = useMemo(() => (pictures ? new StagePainter(pictures, lessMotion) : null), [pictures]);
  useEffect(() => () => painter?.dispose(), [painter]);
  // Names, marks and rings of players whose figure is not drawn yet would float on their own.
  const [drawn, setDrawn] = useState('');
  const [arena, setArena] = useState(false);
  const latest = useRef(players);
  latest.current = players;
  const looks = JSON.stringify(players);
  // A new function makes the canvas draw.
  const paint = useMemo(() => {
    painter?.set(latest.current, layout, screen, performance.now());
    return (...args: Parameters<StagePainter['paint']>): boolean => {
      if (!painter) return false;
      const again = painter.paint(...args);
      setArena(painter.arena);
      setDrawn([...painter.drawn].sort().join(' '));
      return again;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `looks` stands for the players.
  }, [painter, layout, looks, screen]);
  const byId = new Map(layout.figures.map((f) => [f.id, f]));
  // Who was there when the lobby opened is there at once, words too.
  const [opened, setOpened] = useState(false);
  const there = new Set(drawn.split(' '));
  const missing = pictures ? players.filter((p) => !there.has(p.id)).map((p) => p.id).join(' ') : '';
  const [overdue, setOverdue] = useState('');
  const awaited = missing !== '' ? missing : opened || arena || !pictures ? '' : 'arena';
  useEffect(() => {
    if (awaited === '') return;
    const timer = setTimeout(() => setOverdue(awaited), WAIT_MS);
    return () => clearTimeout(timer);
  }, [awaited]);
  const late = awaited !== '' && overdue === awaited;
  const shows = (id: string): boolean => !pictures || there.has(id) || late;
  if (!opened && (late || awaited === '')) setOpened(true);
  const [light] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!opened) return;
    if (lessMotion()) light.setValue(1);
    else Animated.timing(light, { toValue: 1, duration: FADE_MS, useNativeDriver: true }).start();
  }, [opened, light]);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none" testID="lobby-players">
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: light }]} pointerEvents="none">
        <StillCanvas pictures={pictures} paint={paint} testID="lobby-stage" />
      </Animated.View>
      {layout.free.map((f) => (
        <Pressable
          key={`${f.x < layout.figures[0]?.x ? 'left' : 'right'}`}
          accessibilityRole="button"
          accessibilityLabel="Free place. Invite a player"
          onPress={onFree}
          testID="lobby-free"
          style={[styles.free, { left: f.x - 34, top: f.y - 24 }]}
        />
      ))}
      {players.map((p) => {
        const f = byId.get(p.id);
        return f ? <PlayerButton key={p.id} p={p} f={f} onPress={onPlayer} /> : null;
      })}
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: light }]} pointerEvents="box-none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {players.map((p) => {
          const f = byId.get(p.id);
          return f?.scanMark && (!pictures || there.has(p.id)) ? <Mark key={p.id} f={f} small={layout.small} fresh={opened} /> : null;
        })}
        {players.map((p) => {
          const f = byId.get(p.id);
          return f && shows(p.id) ? <Label key={p.id} p={p} f={f} small={layout.small} fresh={opened} onPress={onPlayer} /> : null;
        })}
      </Animated.View>
    </View>
  );
}

function PlayerButton({ p, f, onPress }: { p: StagePlayer; f: StageFigure; onPress(id: string): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${describePlayer(p)}. ${p.me ? 'Change your character' : 'Details'}`}
      onPress={() => onPress(p.id)}
      testID="lobby-player"
      style={{ position: 'absolute', zIndex: f.depth, left: f.x - f.size * 0.21, top: f.headY - 4, width: f.size * 0.42, height: f.y - f.headY + 12 }}
    />
  );
}

/** Its children stand at (x, y); after a change they glide there. */
function Glide({ x, y, front, children }: { x: number; y: number; front?: boolean; children: ReactNode }) {
  const [way] = useState(() => new Animated.ValueXY());
  const last = useRef({ x, y });
  useLayoutEffect(() => {
    const { x: x0, y: y0 } = last.current;
    last.current = { x, y };
    if ((x0 === x && y0 === y) || lessMotion()) return;
    way.setValue({ x: x0 - x, y: y0 - y });
    const a = Animated.timing(way, { toValue: { x: 0, y: 0 }, duration: GLIDE_MS, easing: glide, useNativeDriver: true });
    a.start();
    return () => {
      a.stop();
      way.setValue({ x: 0, y: 0 });
    };
  }, [way, x, y]);
  return (
    <Animated.View pointerEvents="box-none" style={[styles.point, { left: x, top: y, zIndex: front ? 2 : 1, transform: [{ translateX: way.x }, { translateY: way.y }] }]}>
      {children}
    </Animated.View>
  );
}

function MaybeAppear({ fresh, children }: { fresh: boolean; children: ReactNode }) {
  const [comes] = useState(fresh);
  return comes ? <Appear ms={300}>{children}</Appear> : <>{children}</>;
}

const Label = memo(function Label({ p, f, small, fresh, onPress }: { p: StagePlayer; f: StageFigure; small: boolean; fresh: boolean; onPress(id: string): void }) {
  const { label } = f;
  return (
    <Glide x={label.x} y={label.bottom} front={p.me}>
      <View style={styles.above} pointerEvents="box-none">
        <MaybeAppear fresh={fresh}>
          <Pressable accessible={false} onPress={() => onPress(p.id)} style={[styles.label, small && styles.labelSmall]}>
            {label.lines.map((words, i) => (
              <View key={i} style={[styles.line, small && styles.lineSmall]}>
                {i === 0 ? (
                  <Text allowFontScaling={false} numberOfLines={1} style={[styles.name, small && styles.nameSmall, p.offline && styles.nameOffline]} testID="lobby-player-name">
                    {label.name}
                  </Text>
                ) : null}
                {words.map((w, k) => (
                  <View key={w.kind} style={[styles.line, small && styles.lineSmall]}>
                    {i > 0 && k > 0 ? (
                      <Text allowFontScaling={false} style={[styles.word, small && styles.wordSmall, { color: color.text4 }]}>
                        ·
                      </Text>
                    ) : null}
                    <WordView w={w} p={p} small={small} />
                  </View>
                ))}
              </View>
            ))}
          </Pressable>
        </MaybeAppear>
      </View>
    </Glide>
  );
});

function WordView({ w, p, small }: { w: Word; p: StagePlayer; small: boolean }) {
  const ink =
    w.kind === 'you' || w.kind === 'ready' ? color.accent : w.kind === 'team' ? TEAM_COLORS[p.team ?? 0] : w.kind === 'scan' || w.kind === 'old' ? '#ecc987' : w.kind === 'tap' || w.kind === 'offline' ? '#dfe5e8' : color.text2;
  const strong = ['you', 'ready', 'team', 'scan', 'old'].includes(w.kind);
  return (
    <View style={styles.wordBox}>
      {w.icon ? <Icon name={w.icon} size={small ? 12 : 13} ink={ink} /> : null}
      <Text allowFontScaling={false} numberOfLines={1} style={[styles.word, small && styles.wordSmall, strong && styles.wordStrong, { color: ink }]}>
        {w.text}
      </Text>
    </View>
  );
}

/** Not scanned: there is no face yet, so the words stand where the face will be. */
function Mark({ f, small, fresh }: { f: StageFigure; small: boolean; fresh: boolean }) {
  const two = f.scanMark === 'two-lines';
  const size = small ? 15 : two ? 20 : 26;
  return (
    <Glide x={f.x + f.scanMarkX} y={f.headY - 4 + f.size * (small ? 0.25 : 0.265)}>
      <View style={styles.around} pointerEvents="none">
        <MaybeAppear fresh={fresh}>
          <View style={[styles.mark, small && styles.markSmall]}>
            <View style={[styles.markIcon, small && styles.markIconSmall]}>
              <Icon name="shirt" size={size} ink="#050708" />
            </View>
            {f.scanMark === 'icon' ? null : (
              <Text allowFontScaling={false} style={[styles.markText, small && styles.markTextSmall]}>
                {two ? 'Scan\nneeded' : 'Scan needed'}
              </Text>
            )}
          </View>
        </MaybeAppear>
      </View>
    </Glide>
  );
}

const styles = StyleSheet.create({
  free: { position: 'absolute', width: 68, height: 48 },
  point: { position: 'absolute', width: 0, height: 0 },
  /** Wide boxes around a point: the text inside takes the width that it needs. */
  above: { position: 'absolute', left: -160, width: 320, bottom: 0, alignItems: 'center' },
  around: { position: 'absolute', left: -80, width: 160, top: -50, height: 100, alignItems: 'center', justifyContent: 'center' },
  label: { alignItems: 'center', paddingHorizontal: 7, paddingBottom: 2, borderRadius: 7, backgroundColor: 'rgba(10, 12, 14, 0.72)' },
  labelSmall: { paddingHorizontal: 4, paddingBottom: 1, borderRadius: 6 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  lineSmall: { gap: 4 },
  name: { color: '#fff', fontFamily: font.display, fontSize: 14, lineHeight: 17, includeFontPadding: false },
  nameSmall: { fontSize: 13, lineHeight: 16 },
  nameOffline: { color: '#dde2e5' },
  wordBox: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  word: { fontFamily: font.medium, fontSize: 12, lineHeight: 15, includeFontPadding: false },
  wordSmall: { lineHeight: 14, letterSpacing: -0.18 },
  wordStrong: { fontFamily: font.semibold },
  mark: { alignItems: 'center', gap: 2 },
  markSmall: { gap: 1 },
  markIcon: { padding: 3, borderRadius: 9, backgroundColor: '#e7bd6c' },
  markIconSmall: { padding: 2, borderRadius: 6 },
  markText: { color: '#050708', fontFamily: font.semibold, fontSize: 12.5, lineHeight: 14, textAlign: 'center', includeFontPadding: false },
  markTextSmall: { fontSize: 12, lineHeight: 13 },
});
