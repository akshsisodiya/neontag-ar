// The fonts (ADR-0054): the files are there under the names the styles use, both apps contain them, and the icons are those of the web app.

import { createHash } from 'crypto';
import { readFileSync, readdirSync } from 'fs';
import path from 'path';
import { INTER_SEMIBOLD, INTER_TIGHT_SEMIBOLD } from '../src/draw/fontData';
import { GLYPHS, ICON_SOURCE } from '../src/theme/iconGlyphs';
import { font } from '../src/theme/tokens';

const read = (file: string): Buffer => readFileSync(path.join(__dirname, '..', file));
const FONTS = 'modules/neontag-native/media/fonts';
const files = readdirSync(path.join(__dirname, '..', FONTS)).sort();

const table = (f: Buffer, tag: string): Buffer => {
  for (let i = 0; i < f.readUInt16BE(4); i++) {
    const at = 12 + 16 * i;
    if (f.toString('latin1', at, at + 4) === tag) return f.subarray(f.readUInt32BE(at + 8), f.readUInt32BE(at + 8) + f.readUInt32BE(at + 12));
  }
  throw new Error(`no table ${tag}`);
};
/** Name records in UTF-16, by id. */
function names(f: Buffer): Map<number, string> {
  const t = table(f, 'name');
  const out = new Map<number, string>();
  for (let i = 0; i < t.readUInt16BE(2); i++) {
    const at = 6 + 12 * i;
    if (t.readUInt16BE(at) !== 3) continue;
    const from = t.readUInt16BE(4) + t.readUInt16BE(at + 10);
    out.set(t.readUInt16BE(at + 6), Buffer.from(t.subarray(from, from + t.readUInt16BE(at + 8))).swap16().toString('utf16le'));
  }
  return out;
}

it('has one file for every font of the theme, found by the same name on Android (file) and iOS (family, PostScript name)', () => {
  expect(files).toEqual(Object.values(font).map((f) => `${f}.ttf`).sort());
  for (const file of files) {
    const n = names(read(`${FONTS}/${file}`));
    const name = path.basename(file, '.ttf');
    expect([n.get(1), n.get(6)]).toEqual([name, name]);
  }
});

it('puts every font into the iPhone app', () => {
  const project = read('ios/NeonTag.xcodeproj/project.pbxproj').toString();
  const plist = read('ios/NeonTag/Info.plist').toString();
  const resources = /13B07F8E1A680F5B00A75B9A \/\* Resources \*\/ = \{[^}]*\}/.exec(project)?.[0] ?? '';
  for (const file of files) {
    expect(resources).toContain(`${file} in Resources`);
    expect(plist).toContain(`<string>${file}</string>`);
  }
});

it('draws with the same files', () => {
  expect(Buffer.from(INTER_SEMIBOLD, 'base64').equals(read(`${FONTS}/Inter-SemiBold.ttf`))).toBe(true);
  expect(Buffer.from(INTER_TIGHT_SEMIBOLD, 'base64').equals(read(`${FONTS}/InterTight-SemiBold.ttf`))).toBe(true);
});

it('has the icons of the web app: after a change there, run `npm run fonts`', () => {
  const source = readFileSync(path.join(__dirname, '../../client/src/ui/icons.ts'));
  expect(createHash('sha256').update(source).digest('hex').slice(0, 16)).toBe(ICON_SOURCE);
  // Every letter once, in the private area of Unicode.
  const letters = Object.values(GLYPHS);
  expect(new Set(letters).size).toBe(letters.length);
  expect(table(read(`${FONTS}/LightOpsIcons.ttf`), 'maxp').readUInt16BE(4)).toBe(letters.length + 1);
});

it('names the authors of the fonts in the app', () => {
  const notices = read('modules/neontag-native/notices/third-party-notices.txt').toString();
  expect(notices).toMatch(/SIL OPEN FONT LICENSE Version 1\.1/);
  expect(notices).toContain('16. Inter');
  expect(notices).toContain('17. Inter Tight');
});
