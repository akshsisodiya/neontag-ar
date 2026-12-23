// Fixed-capacity particle system stored as a structure of typed arrays (no per-particle objects,
// no allocation while running). Integration is pure and unit-tested; drawing is batched by
// colour so hundreds of particles cost only a handful of canvas draw calls. Graphite (#57, #66): every kind is drawn
// matte with normal blending (tapered sparks with a hot head, small dots, shaded shards, vapour; no additive glow).

import type { ColorTable } from './color';
import type { SpriteCache } from './sprites';
import { drawSheet } from './sprites';

/** Hard cap on live particles (SPEC: keep effects cheap on phones). */
export const MAX_PARTICLES = 600;

/** Particle kinds. */
export const PK_SPARK = 0; // fast thin streak
export const PK_EMBER = 1; // small slow dot
export const PK_PIXEL = 2; // tumbling "de-rez" shard
export const PK_SMOKE = 3; // thin grey vapour wisp
export const PARTICLE_KINDS = 4;

export class ParticleSystem {
  readonly capacity: number;
  /** Number of live particles; live particles occupy indices [0, count). */
  count = 0;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  /** Seconds lived so far (negative: waiting to appear). */
  readonly age: Float32Array;
  /** Total lifetime in seconds. */
  readonly life: Float32Array;
  /** Size in CSS px (meaning depends on kind). */
  readonly size: Float32Array;
  /** Exponential velocity drag in 1/s. */
  readonly drag: Float32Array;
  /** Downward acceleration in px/s^2 (negative = floats up). */
  readonly gravity: Float32Array;
  /** Per-particle random value in [0,1) for flicker/variation. */
  readonly seed: Float32Array;
  readonly kind: Uint8Array;
  readonly color: Uint8Array;
  /** Slot overwritten next when the system is full (oldest-ish particle is stolen). */
  private victim = 0;

  constructor(capacity = MAX_PARTICLES) {
    this.capacity = Math.max(1, Math.floor(capacity));
    const n = this.capacity;
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.age = new Float32Array(n);
    this.life = new Float32Array(n);
    this.size = new Float32Array(n);
    this.drag = new Float32Array(n);
    this.gravity = new Float32Array(n);
    this.seed = new Float32Array(n);
    this.kind = new Uint8Array(n);
    this.color = new Uint8Array(n);
  }

  /**
   * Adds a particle and returns its index. When full, an existing particle is recycled so new
   * (more relevant) effects always appear. `delay` (seconds): the particle waits, unseen and still.
   */
  spawn(
    kind: number,
    colorId: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
    life: number,
    size: number,
    drag: number,
    gravity: number,
    seed: number,
    delay = 0,
  ): number {
    let i: number;
    if (this.count < this.capacity) {
      i = this.count++;
    } else {
      i = this.victim;
      this.victim = (this.victim + 1) % this.capacity;
    }
    this.kind[i] = kind;
    this.color[i] = colorId;
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.age[i] = delay > 0 ? -delay : 0;
    this.life[i] = life > 0 ? life : 0.001;
    this.size[i] = size;
    this.drag[i] = drag;
    this.gravity[i] = gravity;
    this.seed[i] = seed;
    return i;
  }

  /** Advances every particle by dt seconds and removes the dead ones (swap-remove, O(n)). */
  update(dt: number): void {
    if (!(dt > 0)) return;
    let i = 0;
    while (i < this.count) {
      const age = this.age[i] + dt;
      if (age >= this.life[i]) {
        this.removeAt(i);
        continue;
      }
      this.age[i] = age;
      if (age < 0) {
        i++;
        continue;
      }
      const k = Math.exp(-this.drag[i] * dt);
      const vx = this.vx[i] * k;
      const vy = this.vy[i] * k + this.gravity[i] * dt;
      this.vx[i] = vx;
      this.vy[i] = vy;
      this.x[i] += vx * dt;
      this.y[i] += vy * dt;
      i++;
    }
  }

  /** Normalised age 0..1 of particle i. */
  t(i: number): number {
    const t = this.age[i] / this.life[i];
    return t < 1 ? t : 1;
  }

  clear(): void {
    this.count = 0;
    this.victim = 0;
  }

  private removeAt(i: number): void {
    const last = --this.count;
    if (i !== last) {
      this.x[i] = this.x[last];
      this.y[i] = this.y[last];
      this.vx[i] = this.vx[last];
      this.vy[i] = this.vy[last];
      this.age[i] = this.age[last];
      this.life[i] = this.life[last];
      this.size[i] = this.size[last];
      this.drag[i] = this.drag[last];
      this.gravity[i] = this.gravity[last];
      this.seed[i] = this.seed[last];
      this.kind[i] = this.kind[last];
      this.color[i] = this.color[last];
    }
    if (this.victim >= this.count) this.victim = 0;
  }
}

/** Number of alpha buckets used to batch strokes/fills of particles with similar opacity. */
const BUCKETS = 4;
/** Scratch list of colour ids present among the particles of one kind (reused every frame). */
const usedColors = new Uint8Array(256);
const usedList = new Uint8Array(256);

function collectColors(ps: ParticleSystem, kind: number): number {
  let n = 0;
  for (let i = 0; i < ps.count; i++) {
    if (ps.kind[i] !== kind) continue;
    const c = ps.color[i];
    if (usedColors[c] === 0) {
      usedColors[c] = 1;
      usedList[n++] = c;
    }
  }
  for (let j = 0; j < n; j++) usedColors[usedList[j]] = 0;
  return n;
}

/** Opacity of a particle over its life: quick fade-in, ease-out at the end (0 while it waits, t < 0). */
export function particleAlpha(t: number): number {
  if (t < 0) return 0;
  const fadeIn = t < 0.06 ? t / 0.06 : 1;
  const u = 1 - t;
  return fadeIn * u * (0.5 + 0.5 * u);
}

function bucketOf(alpha: number): number {
  const b = Math.floor(alpha * BUCKETS);
  return b >= BUCKETS ? BUCKETS - 1 : b < 0 ? 0 : b;
}

/** Representative alpha for a bucket (its upper edge, so faint particles are not lost). */
function bucketAlpha(b: number): number {
  return (b + 1) / BUCKETS;
}

/** Adds a spark: a sliver along its velocity (motion blur, capped), widest just behind the head. */
function sparkPath(ctx: CanvasRenderingContext2D, ps: ParticleSystem, i: number, t: number, length: number, width: number): void {
  const vx = ps.vx[i];
  const vy = ps.vy[i];
  const sp = Math.hypot(vx, vy);
  if (sp < 1e-3) return;
  const ux = vx / sp;
  const uy = vy / sp;
  const len = (Math.min(sp * 0.032, 18) + 2) * length;
  const hw = ps.size[i] * width * (1 - 0.45 * t);
  const x = ps.x[i];
  const y = ps.y[i];
  const bx = x - ux * hw * 1.6;
  const by = y - uy * hw * 1.6;
  ctx.moveTo(x, y);
  ctx.lineTo(bx - uy * hw, by + ux * hw);
  ctx.lineTo(x - ux * len, y - uy * len);
  ctx.lineTo(bx + uy * hw, by - ux * hw);
  ctx.closePath();
}

/** Hot heads of young sparks: one batch for all colours. */
function drawSparkCores(ctx: CanvasRenderingContext2D, ps: ParticleSystem): void {
  let any = false;
  ctx.beginPath();
  for (let i = 0; i < ps.count; i++) {
    if (ps.kind[i] !== PK_SPARK) continue;
    const t = ps.t(i);
    if (t < 0 || t > 0.55) continue;
    sparkPath(ctx, ps, i, t, 0.55, 0.5);
    any = true;
  }
  if (!any) return;
  ctx.fillStyle = 'rgba(250,251,247,0.92)';
  ctx.fill();
}

/** Turns of each shard shape in the sheet (chunk, plate, sliver). */
const SHARD_TURNS = 4;

/** De-rez shards: graphite splinters with a coloured cut edge that tumble and shrink. False when the sheet is not loaded. */
function drawShards(ctx: CanvasRenderingContext2D, ps: ParticleSystem, colors: ColorTable, sprites: SpriteCache): boolean {
  for (let i = 0; i < ps.count; i++) {
    if (ps.kind[i] !== PK_PIXEL) continue;
    const t = ps.t(i);
    const a = t < 0 ? 0 : t < 0.55 ? 1 : 1 - (t - 0.55) / 0.45;
    if (a < 0.02) continue;
    const sheet = sprites.sheet('shard', colors.byId(ps.color[i]));
    if (!sheet) return false;
    ctx.globalAlpha = a;
    const seed = ps.seed[i];
    const age = ps.age[i];
    // Shape and first turn from different digits of the seed; the picture turns in its plane all the time.
    const shapes = sheet.count / SHARD_TURNS;
    const shape = Math.floor(seed * shapes) % shapes;
    const turn = Math.floor(seed * 97 + age * (5 + 6 * seed)) % SHARD_TURNS;
    const spin = (Math.floor(seed * 31) % 2 ? 1 : -1) * (1.5 + 5 * seed);
    drawSheet(ctx, sheet, shape * SHARD_TURNS + turn, ps.x[i], ps.y[i], ps.size[i] * 1.35 * (1 - 0.55 * t * t), seed * 50 + age * spin);
  }
  ctx.globalAlpha = 1;
  return true;
}

/** Batches particles of one kind into a single path per colour and alpha bucket and fills it. */
function drawBatched(ctx: CanvasRenderingContext2D, ps: ParticleSystem, colors: ColorTable, kind: number): void {
  const n = collectColors(ps, kind);
  for (let c = 0; c < n; c++) {
    const entry = colors.byId(usedList[c]);
    for (let b = 0; b < BUCKETS; b++) {
      let any = false;
      ctx.beginPath();
      for (let i = 0; i < ps.count; i++) {
        if (ps.kind[i] !== kind || ps.color[i] !== entry.id) continue;
        const t = ps.t(i);
        const a = particleAlpha(t);
        if (bucketOf(a) !== b || a < 0.02) continue;
        if (kind === PK_SPARK) {
          sparkPath(ctx, ps, i, t, 1, 1);
        } else {
          const sz = kind === PK_PIXEL ? ps.size[i] * (1 - 0.5 * t) : ps.size[i] * 0.6 * (1 - 0.4 * t);
          ctx.rect(ps.x[i] - sz * 0.5, ps.y[i] - sz * 0.5, sz, sz);
        }
        any = true;
      }
      if (!any) continue;
      const a = bucketAlpha(b);
      ctx.fillStyle = entry.rgba(a * (kind === PK_EMBER ? 0.75 : 0.95));
      ctx.fill();
    }
  }
}

/**
 * Draws all particles. Expects the context transform to be set to CSS px; leaves
 * globalCompositeOperation / globalAlpha restored to 'source-over' / 1.
 */
export function drawParticles(ctx: CanvasRenderingContext2D, ps: ParticleSystem, colors: ColorTable, sprites: SpriteCache): void {
  if (ps.count === 0) return;
  ctx.globalCompositeOperation = 'source-over';

  // Smoke first (under the rest).
  const wisps = sprites.sheet('smoke', null);
  for (let i = 0; i < ps.count; i++) {
    if (ps.kind[i] !== PK_SMOKE) continue;
    const t = ps.t(i);
    const a = particleAlpha(t);
    if (a <= 0.01) continue;
    const s = ps.size[i] * (0.6 + 1.1 * t);
    if (wisps) {
      const seed = ps.seed[i];
      ctx.globalAlpha = Math.min(1, t * 8) * (1 - t) * 0.95;
      drawSheet(ctx, wisps, Math.floor(seed * wisps.count), ps.x[i], ps.y[i], s * 3, seed * 40 + (seed - 0.5) * t * 1.6, false);
    } else {
      ctx.globalAlpha = a * 0.5;
      ctx.drawImage(sprites.smoke(), ps.x[i] - s, ps.y[i] - s, s * 2, s * 2);
    }
  }
  ctx.globalAlpha = 1;

  if (!drawShards(ctx, ps, colors, sprites)) drawBatched(ctx, ps, colors, PK_PIXEL);
  drawBatched(ctx, ps, colors, PK_EMBER);
  drawBatched(ctx, ps, colors, PK_SPARK);
  drawSparkCores(ctx, ps);
}
