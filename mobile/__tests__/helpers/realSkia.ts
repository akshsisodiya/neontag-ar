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
  /** Calls from the app into the library since the last take(), by class and method. On a phone each of them crosses from JavaScript to C++. */
  takeCalls(): Map<string, number>;
}

const CLASSES = ['Canvas', 'Image', 'ImageFactory', 'Paint', 'Paragraph', 'ParagraphBuilder', 'ParagraphBuilderFactory', 'Path', 'PathBuilder', 'PathBuilderFactory', 'PathEffect', 'PathEffectFactory', 'PathFactory', 'Shader', 'ShaderFactory', 'Surface', 'SurfaceFactory'];
/** The web build's classes call each other: only the outermost call counts. */
function countCalls(): () => Map<string, number> {
  let calls = new Map<string, number>();
  let inside = false;
  for (const name of CLASSES) {
    const exported = require(`react-native-skia/src/skia/web/JsiSk${name}`) as Record<string, { prototype: Record<string, unknown> }>;
    const { prototype } = exported[`JsiSk${name}`];
    for (const [method, d] of Object.entries(Object.getOwnPropertyDescriptors(prototype))) {
      const inner = d.value as unknown;
      if (method === 'constructor' || typeof inner !== 'function') continue;
      prototype[method] = function (this: unknown, ...args: unknown[]): unknown {
        if (inside) return inner.apply(this, args) as unknown;
        inside = true;
        calls.set(`${name}.${method}`, (calls.get(`${name}.${method}`) ?? 0) + 1);
        try {
          return inner.apply(this, args) as unknown;
        } finally {
          inside = false;
        }
      };
    }
  }
  return () => {
    const taken = calls;
    calls = new Map();
    return taken;
  };
}

export async function loadRealSkia(): Promise<RealSkia> {
  const init = require('canvaskit-wasm/full') as (o: { wasmBinary: Uint8Array }) => Promise<unknown>;
  const kit = await init({ wasmBinary: readFileSync(require.resolve('canvaskit-wasm/bin/full/canvaskit.wasm')) });
  const { JsiSkApi } = require('react-native-skia/src/skia/web') as { JsiSkApi(kit: unknown): Skia };

  const Skia = JsiSkApi(kit);
  const takeCalls = countCalls();
  // Jest gives a file's place as the address of a picture (helpers/pictureTransformer.js).
  Skia.Data.fromURI = (uri) => Promise.resolve(Skia.Data.fromBytes(new Uint8Array(readFileSync(uri))));
  const texts: string[] = [];
  const make = Skia.ParagraphBuilder.Make.bind(Skia.ParagraphBuilder);
  // On a phone the system's fonts are always there. WebAssembly has none and insists on a list.
  const none = Skia.TypefaceFontProvider.Make();
  Skia.ParagraphBuilder.Make = (style, fonts = none) => {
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
  return { module: require('../../src/draw/skiaPackage') as SkiaModule, texts: () => texts, install, takeCalls };
}
