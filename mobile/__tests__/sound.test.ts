// The sound files that go into both apps, and when they are played.

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { NativeSfx } from '../src/audio/NativeSfx';
import { SFX_NAMES } from '../src/logic';

const DIR = path.join(__dirname, '../modules/neontag-native/media/sounds');

it('there is a file for every sound, short, small, audible and not distorted', () => {
  expect(readdirSync(DIR).sort()).toEqual(SFX_NAMES.map((n) => `${n}.wav`).sort());
  let total = 0;
  for (const name of SFX_NAMES) {
    const file = readFileSync(path.join(DIR, `${name}.wav`));
    total += file.length;
    // PCM, mono, 16 bits.
    expect([name, file.toString('latin1', 0, 4), file.readUInt16LE(20), file.readUInt16LE(22), file.readUInt16LE(34)]).toEqual([name, 'RIFF', 1, 1, 16]);
    const samples = new Int16Array(new Uint8Array(file.subarray(44)).buffer);
    const seconds = samples.length / file.readUInt32LE(24);
    let peak = 0;
    let clipped = 0;
    for (const s of samples) {
      peak = Math.max(peak, Math.abs(s));
      if (Math.abs(s) >= 32_767) clipped++;
    }
    expect({ name, short: seconds > 0.01 && seconds < 2, audible: peak > 700, clean: clipped < 5 }).toEqual({ name, short: true, audible: true, clean: true });
  }
  expect(total).toBeLessThan(1_500_000);
});

it('the iPhone module names only sounds that exist', () => {
  const swift = readFileSync(path.join(__dirname, '../modules/neontag-native/ios/SoundController.swift'), 'utf8');
  const names = [...(/overlapping: Set<String> = \[([^\]]*)\]/.exec(swift)?.[1] ?? '').matchAll(/"(\w+)"/g)].map((m) => m[1]);
  expect(names.length).toBeGreaterThan(5);
  expect(names.filter((n) => !(SFX_NAMES as readonly string[]).includes(n))).toEqual([]);
});

it('is silent when muted and in the background', () => {
  const heard: string[] = [];
  const prepared: string[][] = [];
  const sfx = new NativeSfx({ prepare: (n) => void prepared.push(n), play: (n, v) => void heard.push(`${n} ${v}`), stopAll: () => void heard.push('stop') });
  expect(prepared).toEqual([[...SFX_NAMES]]);
  sfx.play('hit');
  sfx.play('ui_tap', { volume: 0.6 });
  sfx.setMuted(true);
  sfx.setMuted(true);
  sfx.play('hit');
  sfx.setMuted(false);
  sfx.setAway(true);
  sfx.play('kill');
  sfx.setAway(false);
  sfx.play('go');
  expect(heard).toEqual(['hit 1', 'ui_tap 0.6', 'stop', 'stop', 'go 1']);
});
