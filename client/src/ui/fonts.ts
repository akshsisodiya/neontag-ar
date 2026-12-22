// App fonts (Graphite UI refresh, #57): Inter (body / UI) and Inter Tight (display: names, big numbers), bundled
// from @fontsource-variable (latin subset, @font-face in styles.css) so the installed PWA works offline: the build
// precaches the hashed .woff2 files with the rest of /assets/ (swBuild.ts → precacheUrls).
//
// Canvas text (nameplates, HUD) cannot wait for a CSS font swap: a canvas draws with whatever the font is at that
// moment. main.ts starts loading both faces at boot; the game screen awaits `fontsReady()` before it draws text.

/** CSS family names of the bundled variable fonts (as declared by the @font-face rules in styles.css). */
export const FONT_UI_FAMILY = 'Inter Variable';
export const FONT_DISPLAY_FAMILY = 'Inter Tight Variable';
// The full stacks live where they are used: --font / --font-d in styles.css and DISPLAY_STACK / UI_STACK in
// fx/text.ts (canvas).

/** Never wait longer than this for the fonts (a slow first load draws with the fallback, then swaps). */
export const FONT_LOAD_TIMEOUT_MS = 2500;

/** The part of `document.fonts` used here (injectable for tests). */
export interface FontLoader {
  load(font: string, text?: string): Promise<unknown>;
}

/** Font strings to load: every weight the UI and the HUD use comes from the same variable file, one load per face. */
export const FONT_LOADS: readonly string[] = [`500 16px '${FONT_UI_FAMILY}'`, `600 16px '${FONT_DISPLAY_FAMILY}'`];

/**
 * Loads both faces. Resolves `true` when they loaded, `false` on failure or after `timeoutMs` (never rejects, so a
 * caller can always await it before drawing).
 */
export function loadFonts(fonts: FontLoader | null | undefined, timeoutMs = FONT_LOAD_TIMEOUT_MS, setTimer: (cb: () => void, ms: number) => unknown = setTimeout): Promise<boolean> {
  if (!fonts) return Promise.resolve(false);
  const all = Promise.all(FONT_LOADS.map((f) => fonts.load(f))).then(
    () => true,
    () => false,
  );
  const timeout = new Promise<boolean>((resolve) => {
    setTimer(() => resolve(false), timeoutMs);
  });
  return Promise.race([all, timeout]);
}

let pending: Promise<boolean> | null = null;

/** Starts loading the app fonts once (idempotent); the same promise for every caller. */
export function fontsReady(): Promise<boolean> {
  if (!pending) {
    const fonts = typeof document !== 'undefined' && 'fonts' in document ? (document.fonts as FontLoader) : null;
    pending = loadFonts(fonts);
  }
  return pending;
}
