// The real Skia as WebAssembly, behind the same interface as on the phone (react-native-skia's web version), loaded through the app's own
// src/draw/skiaPackage.ts.

import { readFileSync } from 'fs';
import type { SkiaModule } from '../../src/draw/skia';

type Skia = SkiaModule['Skia'];

export interface RealSkia {
  module: SkiaModule;
  /** Every text given to a paragraph so far. */
  texts(): string[];
  install: jest.Mock;
}

export async function loadRealSkia(): Promise<RealSkia> {
  const init = require('canvaskit-wasm/full') as (o: { wasmBinary: Uint8Array }) => Promise<unknown>;
  const kit = await init({ wasmBinary: readFileSync(require.resolve('canvaskit-wasm/bin/full/canvaskit.wasm')) });
  const { JsiSkApi } = require('react-native-skia/src/skia/web') as { JsiSkApi(kit: unknown): Skia };

  // WebAssembly has no system fonts and insists on a font list: an empty one, so texts are laid out but not visible.
  const Skia = JsiSkApi(kit);
  const fonts = Skia.TypefaceFontProvider.Make();
  const texts: string[] = [];
  const make = Skia.ParagraphBuilder.Make.bind(Skia.ParagraphBuilder);
  Skia.ParagraphBuilder.Make = (style) => {
    const builder = make(style, fonts);
    // As on phones, where the native builder does not have it.
    Object.assign(builder, { dispose: undefined });
    const add = builder.addText.bind(builder);
    builder.addText = (t) => {
      texts.push(t);
      return add(t);
    };
    return builder;
  };
  // On a phone the library's native module puts these objects there when JavaScript calls install().
  const install = jest.fn(() => {
    Object.assign(globalThis, { SkiaApi: Skia, SkiaViewApi: {} });
    return true;
  });
  jest.doMock('react-native-skia/src/specs/NativeSkiaModule', () => ({ __esModule: true, default: { install } }));
  return { module: require('../../src/draw/skiaPackage') as SkiaModule, texts: () => texts, install };
}
