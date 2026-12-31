// The only way to the drawing library react-native-skia (ADR-0048): another version or another library changes only src/draw.

import type { ISkiaViewApi, SkPicture } from 'react-native-skia';

export type { SkCanvas, SkImage, SkPaint, SkPath, SkPathEffect, SkPicture, SkRect, SkRSXform, SkShader, SkSurface } from 'react-native-skia';

export type SkiaModule = typeof import('./skiaPackage');

/**
 * Loads the library at its first use, not when the app starts. It throws when its native part is missing or cannot start; the app then
 * still runs, and only the drawing is missing.
 */
export function loadSkia(): SkiaModule {
  return require('./skiaPackage') as SkiaModule;
}

/** Shows a picture in a SkiaPictureView (its `nativeId`) without React. The view keeps its own reference to the picture. */
export function showPicture(nativeId: number, picture: SkPicture): void {
  // The library's native part puts this object there; its package does not export it.
  (globalThis as unknown as { SkiaViewApi: ISkiaViewApi }).SkiaViewApi.setJsiProperty(nativeId, 'picture', picture);
}
