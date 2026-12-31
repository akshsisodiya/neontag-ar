import { Image, View } from 'react-native';
import { HUD_PICTURES } from '../../draw/pictures';
import type { AnyWeaponId } from '../../logic';

export interface WeaponPictureProps {
  weapon: AnyWeaponId;
  /** The free corner of the weapon panel, in dp. The picture fills it as well as its shape allows. */
  width: number;
  height: number;
}

/** The held weapon from the side, in the weapon panel. */
export function WeaponPicture({ weapon, width, height }: WeaponPictureProps) {
  return (
    <View style={{ width, height }} pointerEvents="none" testID="hud-weapon-picture">
      <Image source={HUD_PICTURES.get(weapon)} style={{ width, height }} resizeMode="contain" fadeDuration={0} accessible={false} />
    </View>
  );
}
