import './clock';
import { realTimeout } from './clock';
import { Phone } from './phone';
import { SCENES } from './scenes';

interface Result { error?: string }
declare global {
  interface Window {
    /** Called by shots.mjs. */
    runScene(name: string): Promise<Result>;
    sceneList: Array<{ name: string; web: Record<string, string>; sizes: string[] | null }>;
    /** Fonts for names in other scripts, best first. */
    fallbackFonts: string[];
    CanvasKitInit(o: { locateFile(f: string): string }): Promise<unknown>;
  }
}

interface Kit {
  TypefaceFontProvider: { Make(): { registerFont(data: ArrayBuffer, family: string): void } };
  TextStyle: new (o: { fontFamilies?: string[] }) => object;
}

/** What a phone does by itself: letters that the app's fonts do not have come from other fonts. */
async function addFallbackFonts(kit: Kit): Promise<void> {
  const fonts = await Promise.all(window.fallbackFonts.map(async (_, i) => (await fetch(`/fallback/${i}`)).arrayBuffer()));
  const make = kit.TypefaceFontProvider.Make;
  kit.TypefaceFontProvider.Make = () => {
    const provider = make();
    fonts.forEach((data, i) => provider.registerFont(data, `fallback${i}`));
    return provider;
  };
  const { TextStyle } = kit;
  kit.TextStyle = function (o: { fontFamilies?: string[] }) {
    return new TextStyle({ ...o, fontFamilies: [...(o.fontFamilies ?? []), ...fonts.map((_, i) => `fallback${i}`)] });
  } as unknown as Kit['TextStyle'];
}

window.sceneList = SCENES.map(({ name, web, sizes }) => ({ name, web: web ?? {}, sizes: sizes ?? null }));
window.runScene = async (name) => {
  const scene = SCENES.find((s) => s.name === name);
  if (!scene) return { error: `no scene ${name}` };
  try {
    (globalThis as { CanvasKit?: unknown }).CanvasKit = await window.CanvasKitInit({ locateFile: (f) => `/canvaskit/${f}` });
    if (scene.scripts) await addFallbackFonts((globalThis as unknown as { CanvasKit: Kit }).CanvasKit);
    const phone = new Phone();
    let timer = 0;
    const late = new Promise<never>((_, reject) => {
      timer = realTimeout(() => reject(new Error('the scene did not end')), 90_000);
    });
    await Promise.race([scene.run(phone), late]);
    void timer;
    return {};
  } catch (e) {
    return { error: e instanceof Error ? (e.stack ?? e.message) : String(e) };
  }
};
