import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SfxName } from '../types';
import { detuneToRatio, heartbeatPeriod, MAX_VOICES, Sfx, SFX_NAMES } from './Sfx';

// ---------------------------------------------------------------------------
// Strict fake WebAudio: rejects what real browsers reject (exponential ramps to <= 0, negative
// times, starting twice, stopping before starting), and records every error so failures inside
// Sfx's try/catch still fail the test.
// ---------------------------------------------------------------------------

class FakeParam {
  value: number;
  readonly events: Array<{ kind: string; value: number; time: number }> = [];
  constructor(
    private readonly ctx: FakeAudioContext,
    value: number,
  ) {
    this.value = value;
  }
  private time(t: number): void {
    if (!Number.isFinite(t) || t < 0) this.ctx.fail(`bad automation time ${t}`);
  }
  private finite(v: number): void {
    if (!Number.isFinite(v)) this.ctx.fail(`non-finite automation value ${v}`);
  }
  setValueAtTime(v: number, t: number): this {
    this.finite(v);
    this.time(t);
    this.events.push({ kind: 'set', value: v, time: t });
    this.value = v;
    return this;
  }
  linearRampToValueAtTime(v: number, t: number): this {
    this.finite(v);
    this.time(t);
    this.events.push({ kind: 'linear', value: v, time: t });
    return this;
  }
  exponentialRampToValueAtTime(v: number, t: number): this {
    this.finite(v);
    this.time(t);
    if (!(v > 0)) this.ctx.fail(`exponential ramp to non-positive value ${v}`);
    this.events.push({ kind: 'exp', value: v, time: t });
    return this;
  }
  setTargetAtTime(v: number, t: number): this {
    this.finite(v);
    this.time(t);
    this.events.push({ kind: 'target', value: v, time: t });
    return this;
  }
  cancelScheduledValues(t: number): this {
    this.time(t);
    return this;
  }
}

class FakeNode {
  readonly outputs: Array<FakeNode | FakeParam> = [];
  constructor(
    readonly ctx: FakeAudioContext,
    readonly kind: string,
  ) {
    ctx.nodes.push(this);
  }
  connect<T extends FakeNode | FakeParam>(dest: T): T {
    if (!dest) this.ctx.fail('connect to nothing');
    this.outputs.push(dest);
    return dest;
  }
  disconnect(): void {
    this.outputs.length = 0;
  }
}

class FakeScheduled extends FakeNode {
  started: number | null = null;
  stopped: number | null = null;
  start(t = 0, offset = 0): void {
    if (this.started !== null) this.ctx.fail(`${this.kind} started twice`);
    if (!Number.isFinite(t) || t < 0 || offset < 0) this.ctx.fail(`bad start(${t}, ${offset})`);
    this.started = t;
  }
  stop(t = 0): void {
    if (this.started === null) this.ctx.fail(`${this.kind} stopped before start`);
    if (!Number.isFinite(t) || t < 0) this.ctx.fail(`bad stop(${t})`);
    this.stopped = t;
  }
}

class FakeOscillator extends FakeScheduled {
  type: OscillatorType = 'sine';
  readonly frequency = new FakeParam(this.ctx, 440);
  readonly detune = new FakeParam(this.ctx, 0);
}

class FakeBufferSource extends FakeScheduled {
  buffer: FakeBuffer | null = null;
  readonly playbackRate = new FakeParam(this.ctx, 1);
  override start(t = 0, offset = 0): void {
    if (!this.buffer) this.ctx.fail('buffer source started without a buffer');
    else if (offset > this.buffer.duration) this.ctx.fail('offset past the end of the buffer');
    super.start(t, offset);
  }
}

class FakeGain extends FakeNode {
  readonly gain = new FakeParam(this.ctx, 1);
}

class FakeFilter extends FakeNode {
  type: BiquadFilterType = 'lowpass';
  readonly frequency = new FakeParam(this.ctx, 350);
  readonly Q = new FakeParam(this.ctx, 1);
  readonly gain = new FakeParam(this.ctx, 0);
}

class FakeCompressor extends FakeNode {
  readonly threshold = new FakeParam(this.ctx, -24);
  readonly knee = new FakeParam(this.ctx, 30);
  readonly ratio = new FakeParam(this.ctx, 12);
  readonly attack = new FakeParam(this.ctx, 0.003);
  readonly release = new FakeParam(this.ctx, 0.25);
}

class FakeBuffer {
  private readonly data: Float32Array;
  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.data = new Float32Array(length);
  }
  get duration(): number {
    return this.length / this.sampleRate;
  }
  getChannelData(): Float32Array {
    return this.data;
  }
}

class FakeAudioContext {
  state: AudioContextState = 'suspended';
  currentTime = 0;
  readonly sampleRate = 48000;
  readonly nodes: FakeNode[] = [];
  readonly errors: string[] = [];
  readonly destination: FakeNode;
  resumeCalls = 0;
  constructor() {
    this.destination = new FakeNode(this, 'destination');
  }
  fail(msg: string): never {
    this.errors.push(msg);
    throw new RangeError(msg);
  }
  createOscillator(): FakeOscillator {
    return new FakeOscillator(this, 'oscillator');
  }
  createGain(): FakeGain {
    return new FakeGain(this, 'gain');
  }
  createBiquadFilter(): FakeFilter {
    return new FakeFilter(this, 'filter');
  }
  createBufferSource(): FakeBufferSource {
    return new FakeBufferSource(this, 'bufferSource');
  }
  createDynamicsCompressor(): FakeCompressor {
    return new FakeCompressor(this, 'compressor');
  }
  createBuffer(channels: number, length: number, rate: number): FakeBuffer {
    if (length < 1) this.fail('empty buffer');
    return new FakeBuffer(channels, length, rate);
  }
  resume(): Promise<void> {
    this.resumeCalls++;
    this.state = 'running';
    return Promise.resolve();
  }
  suspendCalls = 0;
  suspend(): Promise<void> {
    this.suspendCalls++;
    this.state = 'suspended';
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }
}

function setup() {
  const fake = new FakeAudioContext();
  const factory = vi.fn(() => fake as unknown as AudioContext);
  const sfx = new Sfx({ createContext: factory });
  return { fake, factory, sfx };
}

/** True if `node` has a connection path to the destination. */
function reachesDestination(node: FakeNode, dest: FakeNode, seen = new Set<FakeNode>()): boolean {
  if (node === dest) return true;
  if (seen.has(node)) return false;
  seen.add(node);
  for (const o of node.outputs) if (o instanceof FakeNode && reachesDestination(o, dest, seen)) return true;
  return false;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Sfx without WebAudio (node / unsupported browsers)', () => {
  it('never throws and stays silent', async () => {
    const sfx = new Sfx();
    for (const name of SFX_NAMES) expect(() => sfx.play(name)).not.toThrow();
    await expect(sfx.unlock()).resolves.toBeUndefined();
    for (const name of SFX_NAMES) expect(() => sfx.play(name, { volume: 2, detune: -300 })).not.toThrow();
    expect(sfx.ready).toBe(false);
    sfx.setMuted(true);
    expect(sfx.muted).toBe(true);
    sfx.setMuted(false);
    expect(sfx.muted).toBe(false);
  });

  it('does not start heartbeat timers without an AudioContext', async () => {
    vi.useFakeTimers();
    const sfx = new Sfx();
    await sfx.unlock();
    sfx.setHeartbeat(1);
    expect(vi.getTimerCount()).toBe(0);
    sfx.setHeartbeat(0);
  });

  it('survives a throwing context factory', async () => {
    const sfx = new Sfx({
      createContext: () => {
        throw new Error('no audio');
      },
    });
    await sfx.unlock();
    expect(() => sfx.play('hit')).not.toThrow();
    expect(sfx.ready).toBe(false);
  });
});

describe('Sfx with a (fake) AudioContext', () => {
  it('creates the context lazily, only once, in unlock()', async () => {
    const { fake, factory, sfx } = setup();
    sfx.play('shot_blaster');
    expect(factory).not.toHaveBeenCalled();
    await sfx.unlock();
    await sfx.unlock();
    expect(factory).toHaveBeenCalledTimes(1);
    expect(fake.state).toBe('running');
    expect(fake.resumeCalls).toBe(1);
    expect(sfx.ready).toBe(true);
    // Master chain: gain -> compressor -> destination.
    const comp = fake.nodes.find((n) => n.kind === 'compressor');
    expect(comp?.outputs[0]).toBe(fake.destination);
    expect(fake.errors).toEqual([]);
  });

  it('synthesizes every sound with valid automation, all routed to the output', async () => {
    const { fake, sfx } = setup();
    await sfx.unlock();
    for (const name of SFX_NAMES) {
      fake.currentTime += 3;
      const before = fake.nodes.length;
      sfx.play(name);
      const created = fake.nodes.slice(before);
      expect(created.length, name).toBeGreaterThan(2);
      const sources = created.filter((n): n is FakeScheduled => n instanceof FakeScheduled);
      expect(sources.length, name).toBeGreaterThan(0);
      for (const s of sources) {
        expect(s.started, name).not.toBeNull();
        expect(s.stopped, name).not.toBeNull();
        expect(s.stopped as number).toBeGreaterThan(s.started as number);
        expect(s.started as number).toBeGreaterThanOrEqual(fake.currentTime);
        // Every source must be audible: a path to the destination (LFOs modulate a param instead).
        const modulatesParam = s.outputs.some((o) => o instanceof FakeNode && o.outputs.some((p) => p instanceof FakeParam));
        if (!modulatesParam) expect(reachesDestination(s, fake.destination), name).toBe(true);
      }
    }
    expect(fake.errors).toEqual([]);
  });

  it('applies volume and detune options', async () => {
    const { fake, sfx } = setup();
    await sfx.unlock();
    fake.currentTime = 1;
    const before = fake.nodes.length;
    sfx.play('countdown', { volume: 0.5, detune: 1200 });
    const created = fake.nodes.slice(before);
    const voiceGain = created[0] as FakeGain;
    expect(voiceGain.kind).toBe('gain');
    expect(voiceGain.gain.value).toBe(0.5);
    const freqs = created.filter((n): n is FakeOscillator => n instanceof FakeOscillator).map((o) => o.frequency.events[0].value);
    expect(freqs).toContain(1760);
    expect(detuneToRatio(-1200)).toBeCloseTo(0.5, 9);
    expect(detuneToRatio(Number.NaN)).toBe(1);
  });

  it('is silent while muted and ramps the master gain', async () => {
    const { fake, sfx } = setup();
    await sfx.unlock();
    sfx.setMuted(true);
    const before = fake.nodes.length;
    for (const name of SFX_NAMES) sfx.play(name);
    expect(fake.nodes.length).toBe(before);
    const master = fake.nodes.find((n) => n.kind === 'gain' && n.outputs[0]?.constructor === FakeCompressor) as FakeGain;
    expect(master.gain.events.at(-1)).toMatchObject({ kind: 'linear', value: 0 });
    sfx.setMuted(false);
    expect(master.gain.events.at(-1)?.value).toBeGreaterThan(0);
    fake.currentTime = 5;
    sfx.play('hit');
    expect(fake.nodes.length).toBeGreaterThan(before);
  });

  it('does not retrigger the same sound within a few ms and caps concurrent voices', async () => {
    const { fake, sfx } = setup();
    await sfx.unlock();
    fake.currentTime = 1;
    const n0 = fake.nodes.length;
    sfx.play('hit');
    const n1 = fake.nodes.length;
    sfx.play('hit');
    expect(fake.nodes.length).toBe(n1);
    expect(n1).toBeGreaterThan(n0);

    let accepted = 0;
    for (let i = 0; i < 80; i++) {
      fake.currentTime += 0.029;
      const before = fake.nodes.length;
      sfx.play('death');
      if (fake.nodes.length > before) accepted++;
    }
    expect(accepted).toBeGreaterThanOrEqual(MAX_VOICES - 1);
    expect(accepted).toBeLessThan(80);
    expect(fake.errors).toEqual([]);
  });

  it('skips sounds and tries to resume while the context is suspended', async () => {
    const { fake, sfx } = setup();
    await sfx.unlock();
    fake.state = 'suspended';
    const before = fake.nodes.length;
    sfx.play('kill');
    expect(fake.nodes.length).toBe(before);
    expect(fake.resumeCalls).toBe(2);
  });

  it('is silent in the background: suspends the context, stops the heartbeat, resumes on return', async () => {
    vi.useFakeTimers();
    const { fake, sfx } = setup();
    await sfx.unlock();
    sfx.setHeartbeat(0.5);
    expect(vi.getTimerCount()).toBe(1);
    sfx.setBackground(true);
    expect(fake.suspendCalls).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    const before = fake.nodes.length;
    fake.state = 'running'; // even if the browser kept it running, nothing may start
    sfx.play('hurt');
    sfx.play('death');
    expect(fake.nodes.length).toBe(before);
    fake.state = 'suspended';
    const resumes = fake.resumeCalls;
    sfx.setBackground(false);
    expect(fake.resumeCalls).toBe(resumes + 1);
    expect(vi.getTimerCount()).toBe(1);
    sfx.play('hurt');
    expect(fake.nodes.length).toBeGreaterThan(before);
    sfx.setHeartbeat(0);
    expect(fake.errors).toEqual([]);
  });

  it('runs a heartbeat loop that speeds up with intensity and stops at 0', async () => {
    vi.useFakeTimers();
    const { fake, sfx } = setup();
    sfx.setHeartbeat(0.5); // before unlock: remembered, no timer yet
    expect(vi.getTimerCount()).toBe(0);
    await sfx.unlock();
    expect(vi.getTimerCount()).toBe(1);
    const countOsc = (): number => fake.nodes.filter((n) => n instanceof FakeOscillator).length;
    const first = countOsc();
    expect(first).toBeGreaterThan(0); // first beat queued immediately
    for (let i = 0; i < 40; i++) {
      fake.currentTime += 0.05;
      vi.advanceTimersByTime(50);
    }
    // ~2 s at ~0.8 s per beat -> a few more beats, two thumps each.
    const beats = (countOsc() - first) / 2;
    expect(beats).toBeGreaterThanOrEqual(2);
    expect(beats).toBeLessThanOrEqual(4);
    sfx.setHeartbeat(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(heartbeatPeriod(1)).toBeLessThan(heartbeatPeriod(0.1));
    expect(fake.errors).toEqual([]);
  });

  it('every SfxName in the contract has a recipe', () => {
    const all: Record<SfxName, true> = {
      shot_blaster: true,
      shot_rifle: true,
      shot_rail: true,
      shot_nova: true,
      bonus_spawn: true,
      bonus_claim: true,
      bonus_fizzle: true,
      shield_up: true,
      shield_hit: true,
      shield_break: true,
      heal: true,
      reward_end: true,
      remote_shot: true,
      hit: true,
      headshot: true,
      kill: true,
      blocked: true,
      hurt: true,
      death: true,
      respawn: true,
      reload: true,
      empty: true,
      switch: true,
      countdown: true,
      go: true,
      victory: true,
      defeat: true,
      ui_tap: true,
      ui_join: true,
      scan_done: true,
    };
    expect([...SFX_NAMES].sort()).toEqual(Object.keys(all).sort());
  });
});
