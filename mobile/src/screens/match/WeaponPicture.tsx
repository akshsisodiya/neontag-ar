import { useSyncExternalStore } from 'react';
import { Image, View } from 'react-native';
import { onGraphicsStatus, weaponPicture } from '../../draw/matchGraphics';
import type { AnyWeaponId } from '../../logic';

export interface WeaponPictureProps {
  weapon: AnyWeaponId;
  /** The free corner of the weapon panel, in dp. The picture fills it as well as its shape allows. */
  width: number;
  height: number;
}

/** The held weapon from the side, in the weapon panel. Empty while the picture is not loaded. */
export function WeaponPicture({ weapon, width, height }: WeaponPictureProps) {
  const uri = useSyncExternalStore(onGraphicsStatus, () => weaponPicture(weapon));
  return (
    <View style={{ width, height }} pointerEvents="none" testID="hud-weapon-picture">
      {uri ? <Image source={{ uri }} style={{ width, height }} resizeMode="contain" fadeDuration={0} accessible={false} /> : null}
    </View>
  );
}
