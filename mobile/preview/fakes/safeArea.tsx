// 'react-native-safe-area-context' in the preview: the scene says how much of the screen a notch and the home bar take.

import type { ReactNode } from 'react';
import { View, type ViewProps } from 'react-native';
import { device } from '../device';

export function SafeAreaProvider({ children, style }: { children: ReactNode; style?: ViewProps['style'] }) {
  return <View style={[{ flex: 1 }, style]}>{children}</View>;
}

/** Adds the insets to the view's own padding, as the native one does. */
export function SafeAreaView({ style, ...rest }: ViewProps) {
  const { insets } = device;
  return (
    <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }} pointerEvents="box-none">
      <View {...rest} style={[{ flex: 1 }, style]} />
    </View>
  );
}

export const useSafeAreaInsets = () => device.insets;
export const useSafeAreaFrame = () => ({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
export const SafeAreaInsetsContext = null;
