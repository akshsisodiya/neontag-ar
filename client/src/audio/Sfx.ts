// Synthesized sound effects (SPEC §6): every sound is built at play time from oscillators, a
// shared noise buffer, biquad filters and gain envelopes — no audio files.
//
// Graph: voice nodes -> master gain (volume / mute) -> DynamicsCompressor -> destination.
// The AudioContext is created lazily in unlock() (iOS only allows starting audio from a user
// gesture). play() is a silent no-op before unlock, while muted, or where WebAudio does not exist
// (e.g. node / old browsers) — it never throws.

import type { SfxEngineApi, SfxName } from '../types';

/** Creates the AudioContext (injectable so tests can use a fake). Returns null if unsupported. */
export type AudioContextFactory = () => AudioContext | null;

export interface SfxOptions {
  createContext?: AudioContextFactory;
  /** Master volume 0..1 (default 0.9). */
  volume?: number;
}

export const SFX_NAMES: readonly SfxName[] = [
  'shot_blaster',
  'shot_rifle',
  'shot_rail',
  'remote_shot',
  'hit',
  'headshot',
  'kill',
  'blocked',
  'hurt',
  'death',
  'respawn',
  'reload',
  'empty',
  'switch',
  'countdown',
  'go',
  'victory',
  'defeat',
  'ui_tap',
  'ui_join',
  'scan_done',
  'shot_nova',
  'bonus_spawn',
  'bonus_claim',
  'bonus_fizzle',
  'shield_up',
  'shield_hit',
  'shield_break',
  'heal',
  'reward_end',
];

type WebkitWindow = Window & { webkitAudioContext?: typeof AudioContext };

export const defaultAudioContextFactory: AudioContextFactory = () => {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext ?? (window as WebkitWindow).webkitAudioContext;
  if (typeof Ctor !== 'function') return null;
  try {
    return new Ctor({ latencyHint: 'interactive' });
  } catch {
    try {
      return new Ctor();
    } catch {
      return null;
    }
  }
};

/** Smallest value used for exponential ramps (they must never target 0). */
const SILENT = 0.0001;
/** Scheduling offset so the first envelope point is never in the past. */
const LEAD = 0.005;
/** Maximum simultaneously sounding voices; further play() calls are dropped. */
export const MAX_VOICES = 40;
/** The same sound is not retriggered faster than this (s): avoids phasing on duplicate events. */
const MIN_RETRIGGER = 0.028;
const NOISE_SECONDS = 2;
const HEARTBEAT_TICK_MS = 50;
const HEARTBEAT_LOOKAHEAD = 0.2;

/** Converts a detune in cents to a frequency multiplier. */
export function detuneToRatio(cents: number): number {
  return Number.isFinite(cents) ? Math.pow(2, cents / 1200) : 1;
}

/** Heartbeat period (s) for a low-health intensity in (0, 1]: faster as health drops. */
export function heartbeatPeriod(intensity: number): number {
  const k = Math.min(1, Math.max(0, intensity));
  return 1.05 - 0.5 * k;
}

/** One scheduled sound: where to connect and when to start. */
interface Voice {
  ctx: AudioContext;
  out: AudioNode;
  /** Start time (AudioContext clock). */
  t: number;
  /** Frequency multiplier (detune). */
  pitch: number;
  noise: AudioBuffer;
}

interface FilterSpec {
  type: BiquadFilterType;
  /** Start / end cutoff (Hz). End defaults to start. */
  f0: number;
  f1?: number;
  q?: number;
}

interface ToneSpec {
  type: OscillatorType;
  /** Start / end frequency (Hz, before detune). */
  f0: number;
  f1?: number;
  /** Seconds after the voice start. */
  at?: number;
  dur: number;
  vol: number;
  attack?: number;
  /** Pitch glide curve (default exponential). */
  glide?: 'exp' | 'lin';
  filter?: FilterSpec;
  /** Vibrato: rate (Hz) and depth (fraction of the frequency). */
  vibrato?: { rate: number; depth: number };
}

interface NoiseSpec {
  at?: number;
  dur: number;
  vol: number;
  attack?: number;
  filter: FilterSpec;
  /** Filter frequencies are not affected by detune when false (default true). */
  pitched?: boolean;
}

/** Linear attack to `peak`, exponential decay to silence at t0 + dur. */
function envelope(g: AudioParam, t0: number, attack: number, peak: number, dur: number): void {
  const a = Math.max(0.001, Math.min(attack, dur * 0.9));
  const p = Math.max(SILENT * 2, peak);
  g.setValueAtTime(SILENT, t0);
  g.linearRampToValueAtTime(p, t0 + a);
  g.exponentialRampToValueAtTime(SILENT, t0 + dur);
}

function sweep(param: AudioParam, t0: number, v0: number, v1: number, dur: number, curve: 'exp' | 'lin'): void {
  const a = Math.max(1, v0);
  const b = Math.max(1, v1);
  param.setValueAtTime(a, t0);
  if (a === b) return;
  if (curve === 'exp') param.exponentialRampToValueAtTime(b, t0 + dur);
  else param.linearRampToValueAtTime(b, t0 + dur);
}

function makeFilter(v: Voice, spec: FilterSpec, t0: number, dur: number, pitched: boolean): BiquadFilterNode {
  const f = v.ctx.createBiquadFilter();
  f.type = spec.type;
  const k = pitched ? v.pitch : 1;
  // Keep cutoffs below Nyquist so ramps stay well-defined.
  const nyq = v.ctx.sampleRate * 0.45;
  sweep(f.frequency, t0, Math.min(nyq, spec.f0 * k), Math.min(nyq, (spec.f1 ?? spec.f0) * k), dur, 'exp');
  f.Q.setValueAtTime(spec.q ?? 0.8, t0);
  return f;
}

/** Oscillator (+ optional filter / vibrato) through a decaying envelope. Returns the end time. */
function tone(v: Voice, s: ToneSpec): number {
  const ctx = v.ctx;
  const t0 = v.t + (s.at ?? 0);
  const end = t0 + s.dur;
  const o = ctx.createOscillator();
  o.type = s.type;
  sweep(o.frequency, t0, s.f0 * v.pitch, (s.f1 ?? s.f0) * v.pitch, s.dur, s.glide ?? 'exp');
  const g = ctx.createGain();
  envelope(g.gain, t0, s.attack ?? 0.004, s.vol, s.dur);
  let head: AudioNode = o;
  if (s.filter) {
    const f = makeFilter(v, s.filter, t0, s.dur, true);
    o.connect(f);
    head = f;
  }
  head.connect(g);
  g.connect(v.out);
  if (s.vibrato) {
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(s.vibrato.rate, t0);
    const depth = ctx.createGain();
    depth.gain.setValueAtTime(s.f0 * v.pitch * s.vibrato.depth, t0);
    lfo.connect(depth);
    depth.connect(o.frequency);
    lfo.start(t0);
    lfo.stop(end + 0.02);
  }
  o.start(t0);
  o.stop(end + 0.02);
  return end;
}

/** Filtered white-noise burst through a decaying envelope. Returns the end time. */
function noise(v: Voice, s: NoiseSpec): number {
  const ctx = v.ctx;
  const t0 = v.t + (s.at ?? 0);
  const end = t0 + s.dur;
  const src = ctx.createBufferSource();
  src.buffer = v.noise;
  const f = makeFilter(v, s.filter, t0, s.dur, s.pitched !== false);
  const g = ctx.createGain();
  envelope(g.gain, t0, s.attack ?? 0.002, s.vol, s.dur);
  src.connect(f);
  f.connect(g);
  g.connect(v.out);
  // Random offset into the buffer so repeated bursts do not sound identical.
  const maxOffset = Math.max(0, v.noise.duration - s.dur - 0.05);
  src.start(t0, Math.random() * maxOffset);
  src.stop(end + 0.02);
  return end;
}

type Recipe = (v: Voice) => number;

function tick(v: Voice, at: number, freq: number, vol: number): number {
  tone(v, { type: 'sine', f0: freq, at, dur: 0.06, vol, attack: 0.001 });
  tone(v, { type: 'triangle', f0: freq * 1.5, at, dur: 0.04, vol: vol * 0.45, attack: 0.001 });
  return noise(v, { at, dur: 0.016, vol: vol * 0.4, filter: { type: 'highpass', f0: 5000 } });
}

function chord(v: Voice, at: number, freqs: readonly number[], type: OscillatorType, dur: number, vol: number, filter?: FilterSpec): number {
  let end = v.t;
  for (const f of freqs) end = Math.max(end, tone(v, { type, f0: f, at, dur, vol, attack: 0.01, filter }));
  return end;
}

/** Sound designs. Each returns the time (AudioContext clock) at which the sound has ended. */
const RECIPES: Record<SfxName, Recipe> = {
  // Short square/saw "pew" with a fast pitch drop and a bright transient.
  shot_blaster: (v) => {
    const lp: FilterSpec = { type: 'lowpass', f0: 7500, f1: 900, q: 3 };
    tone(v, { type: 'square', f0: 1500, f1: 150, dur: 0.16, vol: 0.3, attack: 0.002, filter: lp });
    tone(v, { type: 'sawtooth', f0: 1535, f1: 158, dur: 0.14, vol: 0.16, attack: 0.002, filter: lp });
    tone(v, { type: 'sine', f0: 190, f1: 60, dur: 0.09, vol: 0.32, attack: 0.002 });
    return Math.max(v.t + 0.16, noise(v, { dur: 0.035, vol: 0.28, filter: { type: 'highpass', f0: 2600 } }));
  },
  // Shorter, lower, noisier pulse (fires ~9x per second).
  shot_rifle: (v) => {
    noise(v, { dur: 0.075, vol: 0.5, filter: { type: 'bandpass', f0: 1500, f1: 480, q: 1.2 } });
    tone(v, { type: 'square', f0: 640, f1: 120, dur: 0.075, vol: 0.2, attack: 0.002, filter: { type: 'lowpass', f0: 2600, f1: 700 } });
    return tone(v, { type: 'sine', f0: 150, f1: 52, dur: 0.08, vol: 0.38, attack: 0.002 });
  },
  // Charged whoosh, then a hard crack with a sub boom and a ringing zing.
  shot_rail: (v) => {
    noise(v, { dur: 0.13, vol: 0.32, attack: 0.1, filter: { type: 'bandpass', f0: 300, f1: 3800, q: 2.2 } });
    tone(v, { type: 'sine', f0: 400, f1: 2400, dur: 0.11, vol: 0.06, attack: 0.09, glide: 'exp' });
    noise(v, { at: 0.1, dur: 0.2, vol: 0.55, filter: { type: 'highpass', f0: 1800, f1: 900 } });
    tone(v, { type: 'sawtooth', f0: 2400, f1: 70, at: 0.1, dur: 0.45, vol: 0.28, attack: 0.002, filter: { type: 'lowpass', f0: 9000, f1: 500, q: 2 } });
    tone(v, { type: 'sine', f0: 115, f1: 36, at: 0.1, dur: 0.42, vol: 0.55, attack: 0.003 });
    return tone(v, { type: 'sine', f0: 1760, at: 0.1, dur: 0.55, vol: 0.05, attack: 0.01, vibrato: { rate: 30, depth: 0.01 } });
  },
  // Someone else firing: quieter, duller pew.
  remote_shot: (v) => {
    noise(v, { dur: 0.04, vol: 0.1, filter: { type: 'lowpass', f0: 1300 } });
    return tone(v, { type: 'triangle', f0: 1100, f1: 170, dur: 0.15, vol: 0.22, attack: 0.003, filter: { type: 'lowpass', f0: 1700, q: 1 } });
  },
  // Bright tick.
  hit: (v) => tick(v, 0, 2300, 0.34),
  // Double tick, the second one higher, with a little metallic ring.
  headshot: (v) => {
    tick(v, 0, 2300, 0.32);
    tick(v, 0.075, 3100, 0.36);
    return tone(v, { type: 'sine', f0: 6200, at: 0.075, dur: 0.16, vol: 0.05, attack: 0.001 });
  },
  // Descending synth arpeggio + noise burst + sub drop.
  kill: (v) => {
    const notes = [1318.5, 1046.5, 784, 523.25];
    let end = v.t;
    for (let i = 0; i < notes.length; i++) {
      end = tone(v, { type: 'square', f0: notes[i], at: i * 0.07, dur: 0.13, vol: 0.16, attack: 0.003, filter: { type: 'lowpass', f0: 3600, q: 1.5 } });
    }
    noise(v, { dur: 0.5, vol: 0.32, attack: 0.004, filter: { type: 'lowpass', f0: 3200, f1: 300, q: 0.7 } });
    tone(v, { type: 'sine', f0: 95, f1: 40, dur: 0.36, vol: 0.4, attack: 0.003 });
    return Math.max(end, v.t + 0.5);
  },
  // Metallic ping: inharmonic partials with a long ring.
  blocked: (v) => {
    tone(v, { type: 'sine', f0: 1650, dur: 0.5, vol: 0.24, attack: 0.001 });
    tone(v, { type: 'sine', f0: 1650 * 2.76, dur: 0.3, vol: 0.11, attack: 0.001 });
    tone(v, { type: 'sine', f0: 1650 * 5.4, dur: 0.17, vol: 0.05, attack: 0.001 });
    noise(v, { dur: 0.02, vol: 0.18, filter: { type: 'bandpass', f0: 4200, q: 4 } });
    return v.t + 0.5;
  },
  // Low thump + noise.
  hurt: (v) => {
    tone(v, { type: 'sine', f0: 155, f1: 46, dur: 0.26, vol: 0.7, attack: 0.002 });
    tone(v, { type: 'square', f0: 92, f1: 58, dur: 0.12, vol: 0.12, attack: 0.002, filter: { type: 'lowpass', f0: 420 } });
    return Math.max(v.t + 0.26, noise(v, { dur: 0.18, vol: 0.42, filter: { type: 'lowpass', f0: 800, f1: 180 } }));
  },
  // Long falling tone with a wobble.
  death: (v) => {
    tone(v, { type: 'sawtooth', f0: 520, f1: 55, dur: 1.2, vol: 0.28, attack: 0.01, filter: { type: 'lowpass', f0: 3200, f1: 220, q: 2 }, vibrato: { rate: 7, depth: 0.03 } });
    tone(v, { type: 'square', f0: 262, f1: 30, dur: 1.2, vol: 0.1, attack: 0.01, filter: { type: 'lowpass', f0: 900, f1: 150 } });
    noise(v, { dur: 0.7, vol: 0.22, attack: 0.01, filter: { type: 'lowpass', f0: 900, f1: 100 } });
    return v.t + 1.2;
  },
  // Rising shimmer + sparkles.
  respawn: (v) => {
    const base = [330, 495, 660];
    for (let i = 0; i < base.length; i++) {
      tone(v, { type: i === 0 ? 'triangle' : 'sine', f0: base[i], f1: base[i] * 4, at: i * 0.03, dur: 0.62, vol: 0.12, attack: 0.25, vibrato: { rate: 16, depth: 0.012 } });
    }
    const sparkle = [2637, 3136, 3951];
    let end = v.t + 0.65;
    for (let i = 0; i < sparkle.length; i++) {
      end = Math.max(end, tone(v, { type: 'triangle', f0: sparkle[i], at: 0.32 + i * 0.07, dur: 0.22, vol: 0.06, attack: 0.002 }));
    }
    return end;
  },
  // Mechanical clicks: release, cell out, charge whine, cell in, lock.
  reload: (v) => {
    noise(v, { dur: 0.03, vol: 0.45, filter: { type: 'bandpass', f0: 2300, q: 3 } });
    noise(v, { at: 0.15, dur: 0.06, vol: 0.38, filter: { type: 'bandpass', f0: 1150, q: 2 } });
    tone(v, { type: 'sine', f0: 380, f1: 950, at: 0.24, dur: 0.28, vol: 0.06, attack: 0.05 });
    noise(v, { at: 0.55, dur: 0.028, vol: 0.5, filter: { type: 'bandpass', f0: 3300, q: 4 } });
    return noise(v, { at: 0.63, dur: 0.045, vol: 0.42, filter: { type: 'bandpass', f0: 1800, q: 2.5 } });
  },
  // Dry click.
  empty: (v) => {
    tone(v, { type: 'square', f0: 220, dur: 0.028, vol: 0.08, attack: 0.001, filter: { type: 'lowpass', f0: 1200 } });
    return noise(v, { dur: 0.022, vol: 0.42, filter: { type: 'highpass', f0: 2600 } });
  },
  // Slide + latch.
  switch: (v) => {
    noise(v, { dur: 0.2, vol: 0.26, attack: 0.06, filter: { type: 'bandpass', f0: 700, f1: 2600, q: 1.6 } });
    return noise(v, { at: 0.2, dur: 0.03, vol: 0.42, filter: { type: 'bandpass', f0: 2900, q: 3 } });
  },
  countdown: (v) => {
    tone(v, { type: 'triangle', f0: 1760, dur: 0.12, vol: 0.05, attack: 0.004 });
    return tone(v, { type: 'sine', f0: 880, dur: 0.17, vol: 0.4, attack: 0.004 });
  },
  go: (v) => {
    tone(v, { type: 'square', f0: 1318.5, dur: 0.55, vol: 0.16, attack: 0.006, filter: { type: 'lowpass', f0: 5200, f1: 2400 } });
    tone(v, { type: 'sine', f0: 2637, dur: 0.45, vol: 0.09, attack: 0.006 });
    return tone(v, { type: 'sine', f0: 659.25, dur: 0.55, vol: 0.26, attack: 0.006 });
  },
  // Major arpeggio up, then a bright chord.
  victory: (v) => {
    const notes = [523.25, 659.25, 784, 1046.5];
    for (let i = 0; i < notes.length; i++) {
      tone(v, { type: 'square', f0: notes[i], at: i * 0.11, dur: 0.17, vol: 0.15, attack: 0.004, filter: { type: 'lowpass', f0: 4200 } });
    }
    chord(v, 0.45, [1046.5, 1318.5, 1568], 'triangle', 0.95, 0.12);
    return chord(v, 0.45, [523.25], 'sine', 1.0, 0.2);
  },
  // Slow descending minor line, last note wobbling.
  defeat: (v) => {
    const notes = [392, 370, 349.2, 311.1];
    let end = v.t;
    for (let i = 0; i < notes.length; i++) {
      const last = i === notes.length - 1;
      end = tone(v, {
        type: 'sawtooth',
        f0: notes[i],
        at: i * 0.24,
        dur: last ? 1.0 : 0.3,
        vol: 0.14,
        attack: 0.01,
        filter: { type: 'lowpass', f0: 1800, f1: last ? 500 : 1400 },
        vibrato: last ? { rate: 5, depth: 0.02 } : undefined,
      });
    }
    return end;
  },
  ui_tap: (v) => {
    noise(v, { dur: 0.012, vol: 0.05, filter: { type: 'highpass', f0: 4000 } });
    return tone(v, { type: 'sine', f0: 1250, dur: 0.045, vol: 0.2, attack: 0.002 });
  },
  ui_join: (v) => {
    tone(v, { type: 'sine', f0: 660, dur: 0.11, vol: 0.22, attack: 0.004 });
    tone(v, { type: 'triangle', f0: 1980, at: 0.08, dur: 0.1, vol: 0.05, attack: 0.004 });
    return tone(v, { type: 'sine', f0: 990, at: 0.08, dur: 0.18, vol: 0.22, attack: 0.004 });
  },
  scan_done: (v) => {
    const notes = [784, 988, 1318.5];
    let end = v.t;
    for (let i = 0; i < notes.length; i++) {
      tone(v, { type: 'triangle', f0: notes[i] * 2, at: i * 0.09, dur: 0.2, vol: 0.04, attack: 0.003 });
      end = tone(v, { type: 'sine', f0: notes[i], at: i * 0.09, dur: 0.38, vol: 0.2, attack: 0.003 });
    }
    return end;
  },

  // --- Bonus targets (ADR-0034): soft and short, never louder than a hit ---------------------------------------
  // Deep, round "thoom" with a gold shimmer: heavier than the rail but not harsher.
  shot_nova: (v) => {
    noise(v, { dur: 0.09, vol: 0.22, attack: 0.05, filter: { type: 'bandpass', f0: 500, f1: 2600, q: 1.8 } });
    tone(v, { type: 'triangle', f0: 880, f1: 110, at: 0.05, dur: 0.32, vol: 0.2, attack: 0.003, filter: { type: 'lowpass', f0: 5200, f1: 600, q: 1.4 } });
    tone(v, { type: 'sine', f0: 98, f1: 38, at: 0.05, dur: 0.4, vol: 0.5, attack: 0.003 });
    return tone(v, { type: 'sine', f0: 1975, at: 0.06, dur: 0.42, vol: 0.04, attack: 0.01, vibrato: { rate: 11, depth: 0.008 } });
  },
  // Spawn cue: a soft two-note chime (660 -> 990 Hz), low volume.
  bonus_spawn: (v) => {
    tone(v, { type: 'sine', f0: 660, dur: 0.16, vol: 0.09, attack: 0.01 });
    return tone(v, { type: 'sine', f0: 990, at: 0.1, dur: 0.28, vol: 0.08, attack: 0.01 });
  },
  // Claim: glassy shatter + a rising bell.
  bonus_claim: (v) => {
    noise(v, { dur: 0.16, vol: 0.18, filter: { type: 'highpass', f0: 4200, f1: 2600 } });
    tone(v, { type: 'sine', f0: 1318.5, dur: 0.3, vol: 0.12, attack: 0.003 });
    return tone(v, { type: 'triangle', f0: 1975.5, at: 0.07, dur: 0.38, vol: 0.07, attack: 0.003 });
  },
  // Expired: a quiet falling blip.
  bonus_fizzle: (v) => tone(v, { type: 'sine', f0: 700, f1: 260, dur: 0.24, vol: 0.07, attack: 0.004 }),
  // Shield up: an airy rising swell.
  shield_up: (v) => {
    noise(v, { dur: 0.35, vol: 0.08, attack: 0.15, filter: { type: 'bandpass', f0: 900, f1: 3600, q: 1.2 } });
    return tone(v, { type: 'sine', f0: 523.25, f1: 1046.5, dur: 0.4, vol: 0.1, attack: 0.12 });
  },
  // Shield absorbed a hit: a muted glassy tap.
  shield_hit: (v) => {
    tone(v, { type: 'sine', f0: 2093, dur: 0.12, vol: 0.09, attack: 0.001 });
    return noise(v, { dur: 0.03, vol: 0.12, filter: { type: 'bandpass', f0: 5200, q: 3 } });
  },
  // Shield broke: a short crystalline crack.
  shield_break: (v) => {
    noise(v, { dur: 0.22, vol: 0.22, filter: { type: 'highpass', f0: 3000, f1: 1400 } });
    return tone(v, { type: 'triangle', f0: 1568, f1: 784, dur: 0.26, vol: 0.08, attack: 0.002 });
  },
  // Heal: two warm rising notes.
  heal: (v) => {
    tone(v, { type: 'sine', f0: 392, f1: 523.25, dur: 0.3, vol: 0.12, attack: 0.05 });
    return tone(v, { type: 'sine', f0: 659.25, at: 0.12, dur: 0.34, vol: 0.1, attack: 0.04 });
  },
  // A reward ran out: a soft blip down.
  reward_end: (v) => tone(v, { type: 'sine', f0: 880, f1: 587.3, dur: 0.16, vol: 0.08, attack: 0.004 }),
};

export class Sfx implements SfxEngineApi {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private unavailable = false;
  private unlocked = false;
  private primed = false;
  private _muted = false;
  /** The page is hidden (app in the background): silent, and the context is suspended. */
  private background = false;
  private readonly volume: number;
  private readonly createContext: AudioContextFactory;
  /** End times of recently started voices (ring buffer) for the voice cap. */
  private readonly voiceEnds = new Float64Array(MAX_VOICES);
  private voiceCursor = 0;
  private readonly lastPlayed = new Map<SfxName, number>();
  private heartbeatIntensity = 0;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private nextBeat = 0;

  constructor(opts: SfxOptions = {}) {
    this.createContext = opts.createContext ?? defaultAudioContextFactory;
    this.volume = Math.min(1, Math.max(0, opts.volume ?? 0.9));
  }

  get muted(): boolean {
    return this._muted;
  }

  /** True once an AudioContext exists and unlock() has been called. */
  get ready(): boolean {
    return this.unlocked && this.ctx !== null;
  }

  async unlock(): Promise<void> {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.unlocked = true;
    try {
      // iOS: starting a (silent) buffer inside the user gesture fully unlocks output.
      if (!this.primed) {
        const b = ctx.createBuffer(1, 1, ctx.sampleRate);
        const s = ctx.createBufferSource();
        s.buffer = b;
        s.connect(ctx.destination);
        s.start(0);
        this.primed = true;
      }
      if (ctx.state !== 'running') await ctx.resume();
    } catch {
      // Stays suspended; play() keeps trying to resume on later (gesture-driven) calls.
    }
    this.syncHeartbeat();
  }

  play(name: SfxName, opts?: { volume?: number; detune?: number }): void {
    const ctx = this.ctx;
    const master = this.master;
    const noiseBuf = this.noiseBuffer;
    if (!ctx || !master || !noiseBuf || !this.unlocked || this._muted || this.background) return;
    const recipe = RECIPES[name];
    if (!recipe) return;
    try {
      if (ctx.state !== 'running') {
        // Suspended / interrupted (iOS): try to resume; skip this sound rather than queueing it.
        this.tryResume(ctx);
        return;
      }
      const now = ctx.currentTime;
      const last = this.lastPlayed.get(name);
      if (last !== undefined && now - last < MIN_RETRIGGER) return;
      if (this.activeVoices(now) >= MAX_VOICES) return;
      this.lastPlayed.set(name, now);
      const vol = Math.min(2, Math.max(0, opts?.volume ?? 1));
      if (vol <= 0) return;
      const out = ctx.createGain();
      out.gain.setValueAtTime(vol, now);
      out.connect(master);
      const end = recipe({ ctx, out, t: now + LEAD, pitch: detuneToRatio(opts?.detune ?? 0), noise: noiseBuf });
      this.voiceEnds[this.voiceCursor] = end;
      this.voiceCursor = (this.voiceCursor + 1) % MAX_VOICES;
    } catch {
      // A failing sound must never break the game loop.
    }
  }

  setHeartbeat(intensity: number): void {
    const k = Number.isFinite(intensity) ? Math.min(1, Math.max(0, intensity)) : 0;
    this.heartbeatIntensity = k;
    this.syncHeartbeat();
  }

  /**
   * The page went to the background (true) or came back (false). Android Chrome keeps a running AudioContext
   * audible in the background, and a match keeps sending shot events while hidden: suspend the context so no
   * laser / hurt / death sound plays over other apps, and resume it on return (allowed once unlocked).
   */
  setBackground(hidden: boolean): void {
    this.background = !!hidden;
    const ctx = this.ctx;
    if (ctx) {
      try {
        if (this.background) {
          if (ctx.state === 'running') ctx.suspend().catch(() => undefined);
        } else if (this.unlocked) {
          this.tryResume(ctx);
        }
      } catch {
        // suspend() / resume() unavailable: play() still honours the background flag.
      }
    }
    this.syncHeartbeat();
  }

  setMuted(muted: boolean): void {
    this._muted = !!muted;
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    try {
      const t = ctx.currentTime;
      master.gain.cancelScheduledValues(t);
      master.gain.setValueAtTime(master.gain.value, t);
      master.gain.linearRampToValueAtTime(this._muted ? 0 : this.volume, t + 0.05);
    } catch {
      // Ignore: mute state is still honoured by play().
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx || this.unavailable) return this.ctx;
    let ctx: AudioContext | null = null;
    try {
      ctx = this.createContext();
    } catch {
      ctx = null;
    }
    if (!ctx) {
      this.unavailable = true;
      return null;
    }
    try {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-14, 0);
      comp.knee.setValueAtTime(12, 0);
      comp.ratio.setValueAtTime(6, 0);
      comp.attack.setValueAtTime(0.003, 0);
      comp.release.setValueAtTime(0.15, 0);
      comp.connect(ctx.destination);
      const master = ctx.createGain();
      master.gain.setValueAtTime(this._muted ? 0 : this.volume, 0);
      master.connect(comp);
      this.noiseBuffer = makeNoiseBuffer(ctx);
      this.master = master;
      this.ctx = ctx;
    } catch {
      this.unavailable = true;
      this.ctx = null;
      this.master = null;
      this.noiseBuffer = null;
      try {
        void ctx.close();
      } catch {
        // Nothing else to clean up.
      }
    }
    return this.ctx;
  }

  private tryResume(ctx: AudioContext): void {
    try {
      ctx.resume().catch(() => undefined);
    } catch {
      // resume() unavailable / throwing: nothing to do.
    }
  }

  private activeVoices(now: number): number {
    let n = 0;
    for (let i = 0; i < MAX_VOICES; i++) if (this.voiceEnds[i] > now) n++;
    return n;
  }

  /** Starts or stops the heartbeat scheduler according to intensity and context state. */
  private syncHeartbeat(): void {
    const shouldRun = this.heartbeatIntensity > 0 && this.ctx !== null && this.unlocked && !this.background;
    if (shouldRun && this.heartbeatTimer === null) {
      this.nextBeat = 0;
      this.heartbeatTimer = setInterval(() => this.heartbeatTick(), HEARTBEAT_TICK_MS);
      this.heartbeatTick();
    } else if (!shouldRun && this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /** Look-ahead scheduler: queues every beat that falls within the next HEARTBEAT_LOOKAHEAD s. */
  private heartbeatTick(): void {
    const ctx = this.ctx;
    const master = this.master;
    const noiseBuf = this.noiseBuffer;
    if (!ctx || !master || !noiseBuf) return;
    try {
      const now = ctx.currentTime;
      if (ctx.state !== 'running' || this._muted) {
        this.nextBeat = 0;
        return;
      }
      if (this.nextBeat < now) this.nextBeat = now + LEAD;
      while (this.nextBeat < now + HEARTBEAT_LOOKAHEAD) {
        const k = this.heartbeatIntensity;
        const v: Voice = { ctx, out: master, t: this.nextBeat, pitch: 1, noise: noiseBuf };
        const vol = 0.45 + 0.5 * k;
        // "Lub" then a softer, slightly higher "dub".
        tone(v, { type: 'sine', f0: 64, f1: 40, dur: 0.17, vol, attack: 0.008, filter: { type: 'lowpass', f0: 240 } });
        tone(v, { type: 'sine', f0: 58, f1: 38, at: 0.24, dur: 0.15, vol: vol * 0.72, attack: 0.008, filter: { type: 'lowpass', f0: 240 } });
        this.nextBeat += heartbeatPeriod(k);
      }
    } catch {
      // Ignore scheduling failures; the next tick retries.
    }
  }
}

function makeNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const len = Math.max(1, Math.floor(ctx.sampleRate * NOISE_SECONDS));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  // Deterministic LCG white noise (cheap; quality is irrelevant for filtered bursts).
  let s = 0x2545f491;
  for (let i = 0; i < len; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    data[i] = (s / 4294967296) * 2 - 1;
  }
  return buf;
}
