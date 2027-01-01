// Short movements of the interface, with React Native's own Animated on the native side. Nothing moves when the system asks for less motion.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';

/** Until the system has answered: no movement. */
let reduced = true;

export const lessMotion = (): boolean => reduced;

/** Asks the system once and follows changes. Call it while the app is shown. */
export function watchReduceMotion(): () => void {
  let heard = false;
  const set = (v: boolean): void => {
    heard = true;
    reduced = v;
  };
  const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', set);
  AccessibilityInfo.isReduceMotionEnabled().then(
    (v) => {
      if (!heard) set(v);
    },
    () => undefined,
  );
  return () => sub.remove();
}

const run = (v: Animated.Value, toValue: number, duration: number, easing = Easing.out(Easing.cubic)): Animated.CompositeAnimation =>
  Animated.timing(v, { toValue, duration, easing, useNativeDriver: true });

type Way = 'fade' | 'up' | 'right' | 'pop';

const place = (v: Animated.Value, way: Way): object[] => {
  const way01 = (from: number, to: number) => v.interpolate({ inputRange: [0, 1], outputRange: [from, to] });
  if (way === 'up') return [{ translateY: way01(14, 0) }];
  if (way === 'right') return [{ translateX: way01(16, 0) }];
  if (way === 'pop') return [{ scale: way01(0.94, 1) }];
  return [];
};

interface AppearProps extends ViewProps {
  way?: Way;
  ms?: number;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}

/** Its content comes in when it is mounted. */
export function Appear({ way = 'fade', ms = 180, style, ...rest }: AppearProps) {
  const [v] = useState(() => new Animated.Value(reduced ? 1 : 0));
  useEffect(() => {
    const a = run(v, 1, ms);
    a.start();
    return () => a.stop();
  }, [v, ms]);
  return <Animated.View {...rest} style={[style, { opacity: v, transform: place(v, way) as never }]} />;
}

/** Shows itself once and fades away; also with less motion, because nothing moves. */
export function Flash({ ms, style }: { ms: number; style: StyleProp<ViewStyle> }) {
  const [v] = useState(() => new Animated.Value(1));
  useEffect(() => {
    const a = run(v, 0, ms, Easing.in(Easing.quad));
    a.start();
    return () => a.stop();
  }, [v, ms]);
  return <Animated.View style={[style, { opacity: v }]} pointerEvents="none" />;
}

/** Grows for a moment when `of` changes, away from its edge `from`. */
export function Bump({ of, from, children }: { of: string; from: 'left' | 'right'; children: ReactNode }) {
  const [v] = useState(() => new Animated.Value(1));
  const last = useRef(of);
  useEffect(() => {
    if (last.current === of) return;
    last.current = of;
    if (reduced) return;
    const a = Animated.sequence([run(v, 1.06, 90), run(v, 1, 110)]);
    a.start();
    return () => {
      a.stop();
      v.setValue(1);
    };
  }, [v, of]);
  return <Animated.View style={{ transformOrigin: from, transform: [{ scale: v }] }}>{children}</Animated.View>;
}

/** A number of the countdown: comes in large and fades until the next one. Give it the number as its key. */
export function Count({ children }: { children: ReactNode }) {
  const [v] = useState(() => new Animated.Value(reduced ? 1 : 0));
  useEffect(() => {
    if (reduced) return;
    const a = run(v, 3, 900, Easing.linear);
    a.start();
    return () => a.stop();
  }, [v]);
  const opacity = v.interpolate({ inputRange: [0, 0.54, 2.25, 3], outputRange: [0, 1, 1, 0.25] });
  const scale = v.interpolate({ inputRange: [0, 0.54, 3], outputRange: [1.25, 1, 0.96] });
  return <Animated.View style={{ opacity, transform: [{ scale }] }}>{children}</Animated.View>;
}

/** For a Pressable: it gives way a little under the finger. */
export function usePressScale(to = 0.97) {
  const [scale] = useState(() => new Animated.Value(1));
  const [pressed, setPressed] = useState(false);
  const move = (down: boolean): void => {
    setPressed(down);
    if (!reduced || !down) run(scale, down ? to : 1, down ? 60 : 140).start();
  };
  return { pressed, style: { transform: [{ scale }] }, onPressIn: () => move(true), onPressOut: () => move(false) };
}
