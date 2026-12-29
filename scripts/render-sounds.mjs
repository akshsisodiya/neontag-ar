// Makes the sound files of the native app from the web app's recipes (client/src/audio/Sfx.ts), so both apps sound alike.
// Run it after a change of a recipe and commit the files: npm run sounds (needs Chromium: npx playwright install chromium)
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const OUT = new URL('../mobile/modules/neontag-native/media/sounds/', import.meta.url);
const RATE = 32_000;

const { outputFiles } = await build({
  entryPoints: [new URL('../client/src/audio/Sfx.ts', import.meta.url).pathname],
  bundle: true,
  format: 'iife',
  globalName: 'Audio_',
  write: false,
});

/** In the page: one sound as 16-bit samples, without the silence before and after it. */
async function render({ name, rate }) {
  // The noise starts at a random place: always the same one, so that the files change only with the recipes (up to rounding).
  let seed = 7;
  Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  class Offline extends OfflineAudioContext {
    // Sfx plays into a running context only. This one runs when everything is planned.
    get state() {
      return 'running';
    }
  }
  const ctx = new Offline(1, 2.5 * rate, rate);
  const sfx = new Audio_.Sfx({ createContext: () => ctx });
  await sfx.unlock();
  sfx.play(name);
  const v = (await ctx.startRendering()).getChannelData(0);
  const audible = (x) => Math.abs(x) > 0.0008;
  const from = v.findIndex(audible);
  const to = v.findLastIndex(audible) + 1;
  const fade = 0.004 * rate;
  return Array.from(v.subarray(from, to), (x, i) => Math.round(Math.max(-1, Math.min(1, x * Math.min(1, (to - from - i) / fade))) * 32767));
}

function wav(samples) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22); // mono
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => b.writeInt16LE(s, 44 + i * 2));
  return b;
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.addScriptTag({ content: outputFiles[0].text });
  const names = await page.evaluate(() => Audio_.SFX_NAMES);
  mkdirSync(OUT, { recursive: true });
  for (const f of readdirSync(OUT)) rmSync(new URL(f, OUT));
  let total = 0;
  for (const name of names) {
    const file = wav(await page.evaluate(render, { name, rate: RATE }));
    writeFileSync(new URL(`${name}.wav`, OUT), file);
    total += file.length;
    console.log(name.padEnd(14), `${((file.length - 44) / 2 / RATE).toFixed(2)} s`);
  }
  console.log(`${names.length} files, ${(total / 1e6).toFixed(2)} MB`);
} finally {
  await browser.close();
}
