import { View } from 'react-native';
import type { AnyWeaponId } from '../../logic';

export interface WeaponPictureProps {
  weapon: AnyWeaponId;
  /** The free corner of the weapon panel, in dp. The picture stands at its right edge, in the middle of its height. */
  width: number;
  height: number;
}

/** The held weapon from the side, in the weapon panel. The place is ready; the pictures come with the match drawing's artwork (#79). */
export function WeaponPicture({ width, height }: WeaponPictureProps) {
  return <View style={{ width, height }} testID="hud-weapon-picture" />;
}
