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
    CanvasKitInit(o: { locateFile(f: string): string }): Promise<unknown>;
  }
}

window.sceneList = SCENES.map(({ name, web, sizes }) => ({ name, web: web ?? {}, sizes: sizes ?? null }));
window.runScene = async (name) => {
  const scene = SCENES.find((s) => s.name === name);
  if (!scene) return { error: `no scene ${name}` };
  try {
    (globalThis as { CanvasKit?: unknown }).CanvasKit = await window.CanvasKitInit({ locateFile: (f) => `/canvaskit/${f}` });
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
