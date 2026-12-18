// Fixed-capacity particle system stored as a structure of typed arrays (no per-particle objects,
// no allocation while running). Integration is pure and unit-tested; drawing is batched by
// colour so hundreds of particles cost only a handful of canvas draw calls.

import type { ColorTable } from './color';
import type { SpriteCache } from './sprites';

/** Hard cap on live particles (SPEC: keep effects cheap on phones). */
export const MAX_PARTICLES = 600;

/** Particle kinds. */
export const PK_SPARK = 0; // fast streak, white-hot core, additive
export const PK_EMBER = 1; // soft glowing dot, additive, flickers
export const PK_PIXEL = 2; // square "de-rez" voxel, solid colour + glow
export const PK_SMOKE = 3; // soft dark puff, normal blending
export const PARTICLE_KINDS = 4;

export class ParticleSystem {
  readonly capacity: number;
  /** Number of live particles; live particles occupy indices [0, count). */
  count = 0;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  /** Seconds lived so far. */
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
   * (more relevant) effects always appear.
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
    this.age[i] = 0;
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

/** Opacity of a particle over its life: quick fade-in, ease-out at the end. */
export function particleAlpha(t: number): number {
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

/**
 * Draws all particles. Expects the context transform to be set to CSS px; leaves
 * globalCompositeOperation / globalAlpha restored to 'source-over' / 1.
 */
export function drawParticles(
  ctx: CanvasRenderingContext2D,
  ps: ParticleSystem,
  colors: ColorTable,
  sprites: SpriteCache,
  timeSec: number,
): void {
  if (ps.count === 0) return;

  // --- Smoke (normal blending, under the glowing stuff) ---------------------------------
  ctx.globalCompositeOperation = 'source-over';
  for (let i = 0; i < ps.count; i++) {
    if (ps.kind[i] !== PK_SMOKE) continue;
    const t = ps.t(i);
    const a = particleAlpha(t) * 0.55;
    if (a <= 0.01) continue;
    const s = ps.size[i] * (0.6 + 1.1 * t);
    ctx.globalAlpha = a;
    ctx.drawImage(sprites.smoke(), ps.x[i] - s, ps.y[i] - s, s * 2, s * 2);
  }
  ctx.globalAlpha = 1;

  // --- Pixels: solid squares batched per colour/alpha bucket ----------------------------
  const nPix = collectColors(ps, PK_PIXEL);
  if (nPix > 0) {
    for (let c = 0; c < nPix; c++) {
      const entry = colors.byId(usedList[c]);
      for (let b = 0; b < BUCKETS; b++) {
        let any = false;
        ctx.beginPath();
        for (let i = 0; i < ps.count; i++) {
          if (ps.kind[i] !== PK_PIXEL || ps.color[i] !== entry.id) continue;
          const t = ps.t(i);
          // Pixels flicker while they dissolve.
          const flick = 0.65 + 0.35 * Math.sin(timeSec * 40 + ps.seed[i] * 50);
          const a = particleAlpha(t) * flick;
          if (bucketOf(a) !== b || a < 0.02) continue;
          const s = ps.size[i] * (1 - 0.5 * t);
          ctx.rect(ps.x[i] - s * 0.5, ps.y[i] - s * 0.5, s, s);
          any = true;
        }
        if (any) {
          ctx.fillStyle = entry.hotRgba(bucketAlpha(b));
          ctx.fill();
        }
      }
    }
  }

  // --- Additive glows: embers + pixel halos ---------------------------------------------
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < ps.count; i++) {
    const k = ps.kind[i];
    if (k !== PK_EMBER && k !== PK_PIXEL) continue;
    const t = ps.t(i);
    let a = particleAlpha(t);
    if (k === PK_EMBER) a *= 0.7 + 0.3 * Math.sin(timeSec * 25 + ps.seed[i] * 40);
    else a *= 0.45;
    if (a <= 0.02) continue;
    const s = ps.size[i] * (k === PK_PIXEL ? 2.6 : 2.2) * (k === PK_EMBER ? 1 - 0.4 * t : 1);
    ctx.globalAlpha = a;
    ctx.drawImage(sprites.glow(colors.byId(ps.color[i])), ps.x[i] - s, ps.y[i] - s, s * 2, s * 2);
  }
  ctx.globalAlpha = 1;

  // --- Sparks: velocity-aligned streaks, coloured glow pass + white-hot core pass --------
  const nSpark = collectColors(ps, PK_SPARK);
  if (nSpark > 0) {
    ctx.lineCap = 'round';
    for (let pass = 0; pass < 2; pass++) {
      for (let c = 0; c < nSpark; c++) {
        const entry = colors.byId(usedList[c]);
        for (let b = 0; b < BUCKETS; b++) {
          let any = false;
          ctx.beginPath();
          for (let i = 0; i < ps.count; i++) {
            if (ps.kind[i] !== PK_SPARK || ps.color[i] !== entry.id) continue;
            const t = ps.t(i);
            const a = particleAlpha(t);
            if (bucketOf(a) !== b || a < 0.02) continue;
            // Streak length proportional to speed (motion blur), capped.
            const vx = ps.vx[i];
            const vy = ps.vy[i];
            const sp = Math.hypot(vx, vy);
            const len = Math.min(sp * 0.028, 26) + 1;
            const inv = sp > 1e-3 ? len / sp : 0;
            ctx.moveTo(ps.x[i], ps.y[i]);
            ctx.lineTo(ps.x[i] - vx * inv, ps.y[i] - vy * inv);
            any = true;
          }
          if (!any) continue;
          const a = bucketAlpha(b);
          if (pass === 0) {
            ctx.strokeStyle = entry.rgba(a * 0.75);
            ctx.lineWidth = 3.2;
          } else {
            ctx.strokeStyle = entry.hotRgba(a);
            ctx.lineWidth = 1.3;
          }
          ctx.stroke();
        }
      }
    }
  }
  ctx.globalCompositeOperation = 'source-over';
}
