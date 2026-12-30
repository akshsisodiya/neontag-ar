// The parts of react-native-skia that the app uses, by their paths inside the package (ADR-0048). The package's own index would add its
// React renderer, its animation helpers and their dependencies: about 0.4 MB more bytecode, all of it run at the first import and none of
// it needed. The version in package.json is exact, because these paths can change in any release; bundling fails when one is gone.
//
// `require`, because the paths lead to the library's TypeScript sources: an import would check them with our compiler settings.

import { font } from '../theme/tokens';
import { INTER_SEMIBOLD, INTER_TIGHT_SEMIBOLD } from './fontData';

type Package = typeof import('react-native-skia');

// First: it installs the native part, which the others read while they load. It throws when the app was built without the library.
require('react-native-skia/src/skia/NativeSetup');

export const { Skia } = require('react-native-skia/src/skia/Skia') as Pick<Package, 'Skia'>;
export const { SkiaPictureView } = require('react-native-skia/src/views/SkiaPictureView') as Pick<Package, 'SkiaPictureView'>;
export const { BlendMode, ClipOp, FillType, FilterMode, FontWeight, ImageFormat, MipmapMode, PaintStyle, StrokeCap, StrokeJoin, TileMode } =
  require('react-native-skia/src/skia/types') as Pick<
    Package,
    'BlendMode' | 'ClipOp' | 'FillType' | 'FilterMode' | 'FontWeight' | 'ImageFormat' | 'MipmapMode' | 'PaintStyle' | 'StrokeCap' | 'StrokeJoin' | 'TileMode'
  >;

/** The fonts of texts in the drawing, by the names of theme/tokens.ts. Characters they do not have come from the phone's own fonts. */
export const fonts = Skia.TypefaceFontProvider.Make();
for (const [name, base64] of [[font.semibold, INTER_SEMIBOLD], [font.display, INTER_TIGHT_SEMIBOLD]] as const) {
  const typeface = Skia.Typeface.MakeFreeTypeFaceFromData(Skia.Data.fromBase64(base64));
  if (typeface) fonts.registerFont(typeface, name);
}
