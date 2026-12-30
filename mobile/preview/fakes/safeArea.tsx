// 'react-native-safe-area-context' in the preview: the scene says how much of the screen a notch and the home bar take.

import type { ReactNode } from 'react';
import { View, type ViewProps } from 'react-native';
import type { SafeAreaViewProps } from 'react-native-safe-area-context';
import { device } from '../device';

export function SafeAreaProvider({ children, style }: { children: ReactNode; style?: ViewProps['style'] }) {
  return <View style={[{ flex: 1 }, style]}>{children}</View>;
}

/** Adds the insets to the view's own padding, as the native one does. */
export function SafeAreaView({ style, edges, ...rest }: SafeAreaViewProps) {
  const { insets } = device;
  const pad = (edge: 'top' | 'bottom' | 'left' | 'right'): number => (!Array.isArray(edges) || edges.includes(edge) ? insets[edge] : 0);
  return (
    <View style={{ flex: 1, paddingTop: pad('top'), paddingBottom: pad('bottom'), paddingLeft: pad('left'), paddingRight: pad('right') }} pointerEvents="box-none">
      <View {...rest} style={[{ flex: 1 }, style]} />
    </View>
  );
}

export const useSafeAreaInsets = () => device.insets;
export const useSafeAreaFrame = () => ({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
export const SafeAreaInsetsContext = null;
