import { StyleSheet } from 'react-native';
import { useHud, type HudStore } from '../../app/hudStore';
import { CameraPreview } from '../../vision';

/** The camera picture. Follows the scope without the rest of the screen. */
export function Picture({ hud }: { hud: HudStore }) {
  const zoom = useHud(hud, (s) => s.zoom);
  return <CameraPreview style={StyleSheet.absoluteFill} zoom={zoom} />;
}
