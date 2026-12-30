// Makes the native app's fonts from the web app's (`npm run fonts` in mobile/). Run it after a change of client/src/ui/icons.ts or of the
// font packages, and commit the files. It needs python3 with fonttools: pip install 'fonttools[woff]==4.60.1' (PYTHON=<path> picks one).
//   media/fonts/Inter-*.ttf, InterTight-*.ttf   one file per weight: React Native cannot choose a weight of a variable font everywhere
//   media/fonts/LightOpsIcons.ttf               the line icons, one letter each: sharp at every size, in every colour, without an SVG library
//   src/theme/iconGlyphs.ts                     icon name → letter
//   src/draw/fontData.ts                        the fonts of texts in the drawing, which cannot read the app's font files
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { NATIVE_ICONS } from './native-icons.mjs';

const MOBILE = resolve(import.meta.dirname, '../..');
const ROOT = resolve(MOBILE, '..');
const OUT = join(MOBILE, 'modules/neontag-native/media/fonts');
const SOURCE = join(ROOT, 'client/src/ui/icons.ts');
const FIRST = 0xe000;

const { outputFiles } = await build({ entryPoints: [SOURCE], bundle: true, write: false, format: 'esm' });
const web = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

const CanvasKitInit = createRequire(import.meta.url)('canvaskit-wasm/bin/full/canvaskit.js');
const kit = await CanvasKitInit();
const PEN = { cap: kit.StrokeCap.Round, join: kit.StrokeJoin.Round };

const union = (a, b) => {
  const both = kit.Path.MakeFromOp(a, b, kit.PathOp.Union);
  if (!both) throw new Error('two shapes do not combine');
  return both;
};

/** The area that the lines cover: contours that do not cross, holes included. */
function outline(paths, width, filled) {
  let all = null;
  for (const d of paths) {
    const path = kit.Path.MakeFromSVGString(d);
    if (!path) throw new Error(`not a path: ${d}`);
    const line = path.makeStroked({ width, ...PEN });
    const shape = filled ? union(line, path) : line;
    all = union(all ?? shape, shape);
  }
  return all.toSVGString();
}

const icons = {};
const add = (name, svg, box = 24, down = 0) => {
  if (icons[name]) throw new Error(`two icons named ${name}`);
  icons[name] = { svg, box, down };
};
for (const [name, paths] of Object.entries(web.ICONS)) add(name, outline(paths, 1.5, web.FILLED_ICONS.has(name)));
for (const [name, paths] of Object.entries(web.HUD_ICONS)) {
  const native = `hud${name[0].toUpperCase()}${name.slice(1)}`;
  // The arrow of the kill feed is drawn in a 16×8 box: here it is in the middle of 16×16.
  if (name === 'arrow') add(native, outline(paths, 1.5, false), 16, 4);
  else add(native, outline(paths, 1.5, false));
}
for (const [name, paths] of Object.entries(NATIVE_ICONS)) add(name, outline(paths, 1.5, false));
const { LOGO } = web;
add('logoRing', outline([LOGO.ring], 1.4, false), 30);
add('logoMark', union(kit.Path.MakeFromSVGString(outline([LOGO.inner, LOGO.ticks], 1.4, false)), kit.Path.MakeFromSVGString(LOGO.dot)).toSVGString(), 30);

mkdirSync(OUT, { recursive: true });
const python = process.env.PYTHON ?? 'python3';
execFileSync(python, ['-I', join(import.meta.dirname, 'fonts.py'), join(ROOT, 'node_modules/@fontsource-variable'), OUT], {
  input: JSON.stringify(Object.values(icons).map((icon, i) => ({ code: FIRST + i, ...icon }))),
  stdio: ['pipe', 'inherit', 'inherit'],
});

const names = Object.keys(icons);
const hash = createHash('sha256').update(readFileSync(SOURCE)).digest('hex').slice(0, 16);
writeFileSync(
  join(MOBILE, 'src/theme/iconGlyphs.ts'),
  `// Made by scripts/fonts/make-fonts.mjs from client/src/ui/icons.ts: do not edit. The letters of the font LightOpsIcons.

/** Of client/src/ui/icons.ts when the font was made (checked in __tests__/fonts.test.ts). */
export const ICON_SOURCE = '${hash}';

export const GLYPHS = {
${names.map((n, i) => `  ${n}: '\\u${(FIRST + i).toString(16)}',`).join('\n')}
} as const;

export type IconName = keyof typeof GLYPHS;
`,
);
const data = (file) => readFileSync(join(OUT, file)).toString('base64');
writeFileSync(
  join(MOBILE, 'src/draw/fontData.ts'),
  `// Made by scripts/fonts/make-fonts.mjs: do not edit. Two of the font files of modules/neontag-native/media/fonts as base64.

export const INTER_SEMIBOLD = '${data('Inter-SemiBold.ttf')}';
export const INTER_TIGHT_SEMIBOLD = '${data('InterTight-SemiBold.ttf')}';
`,
);
console.log(`${names.length} icons`);
