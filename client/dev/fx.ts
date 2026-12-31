// Dev harness for the effects engine (client/dev/fx.html — dev only, not shipped).
//
// Draws a fixture photo as the "camera" (object-fit: cover), builds BodyShapes for the people in it
// from the fixture's MediaPipe landmarks (a small local converter following SPEC §5.6 + §5.7), and
// lets you trigger every effect from on-screen buttons or from window.__fx (Playwright).
//
// Time is virtual: the rAF loop advances it in real time unless paused; __fx.pause() +
// __fx.advance(ms) render exact moments for deterministic screenshots. The whole photo + bodies
// sway slowly (one affine applied to both) to prove effects stay attached to moving people.
//
// Query params: ?scene=solo|duo  ?ui=0 (hide panel)  ?demo=1 (auto-play)  ?sway=0  ?seed=N  ?paused=1

// The bundled fonts the app shell loads before a match (canvas text uses the same family names).
import '@fontsource-variable/inter';
import '@fontsource-variable/inter-tight';
import { BONUS_WEAPON_IDS, PLAYER_COLORS, SPAWN_PROTECTION_MS, WEAPONS, WEAPON_IDS, WEAPON_SWITCH_MS } from '../../shared/constants';
import type { AnyWeaponId, HitZone } from '../../shared/constants';
import { weaponDef } from '../../shared/rules';
import { Haptics } from '../src/audio/Haptics';
import { Sfx } from '../src/audio/Sfx';
import { FxEngine } from '../src/fx/FxEngine';
import { browserCanvas, gfx } from '../src/fx/gfxFiles';
import type {
  BodyAnchor,
  BodyShapes,
  Capsule,
  CrosshairState,
  HudRenderState,
  Landmark,
  LocalHitInfo,
  RenderTarget,
  TargetLabel,
  Vec2,
} from '../src/types';
import { LM } from '../src/types';

// ---------------------------------------------------------------------------
// Scene setup
// ---------------------------------------------------------------------------

type LabelMode = 'enemy' | 'ally' | 'unidentified' | 'dummy';
type SceneId = 'solo' | 'duo';

interface PersonDef {
  name: string;
  color: string;
  mode: LabelMode;
}

const SCENES: Record<SceneId, { image: string; landmarks: string; people: PersonDef[] }> = {
  solo: {
    image: './assets/solo_portrait.png',
    landmarks: './assets/solo_portrait.landmarks.json',
    people: [{ name: 'Bob', color: PLAYER_COLORS[1], mode: 'enemy' }],
  },
  duo: {
    image: './assets/duo_landscape.png',
    landmarks: './assets/duo_landscape.landmarks.json',
    people: [
      { name: 'Bob', color: PLAYER_COLORS[1], mode: 'enemy' },
      { name: 'Alex', color: PLAYER_COLORS[3], mode: 'ally' },
    ],
  },
};

interface LandmarkFile {
  width: number;
  height: number;
  poses: Landmark[][];
}

const ME_COLOR = PLAYER_COLORS[0];
const THIRD_PARTY_COLOR = PLAYER_COLORS[3];
const DUMMY_COLOR = '#E2C48F';
const RESPAWN_MS = 5000;
const FRAME_MS = 1000 / 60;

interface Person {
  trackId: number;
  landmarks: Landmark[];
  body: BodyShapes | null;
  name: string;
  color: string;
  mode: LabelMode;
  health: number;
  maxHealth: number;
  alive: boolean;
  respawnAt: number | null;
  protectedUntil: number | null;
  confidence: number;
}

interface Me {
  color: string;
  weapon: AnyWeaponId;
  health: number;
  alive: boolean;
  respawnAt: number | null;
  protectedUntil: number | null;
  zoom: number;
  reloadStart: number;
  reloadMs: number;
  switchStart: number;
  lowHealthOverride: number | null;
}

const params = new URLSearchParams(location.search);
const sceneId: SceneId = params.get('scene') === 'duo' ? 'duo' : 'solo';
const scene = SCENES[sceneId];

const bg = document.getElementById('bg') as HTMLImageElement;
const canvas = document.getElementById('fx') as HTMLCanvasElement;
const panel = document.getElementById('panel') as HTMLDivElement;
const toggle = document.getElementById('toggle') as HTMLButtonElement;
const statsEl = document.getElementById('stats') as HTMLDivElement;

const seedParam = Number(params.get('seed'));
const engine = new FxEngine(canvas, { createCanvas: browserCanvas, gfx, seed: Number.isFinite(seedParam) && seedParam > 0 ? seedParam : 0x51f0a7 });
const sfx = new Sfx();
const haptics = new Haptics();

let videoW = 720;
let videoH = 1280;
let screenW = 0;
let screenH = 0;
let vt = 0; // virtual time (ms)
/** ?paused=1 starts frozen at t = 0 (deterministic screenshots via __fx.advance). */
let paused = params.get('paused') === '1';
let sway = params.get('sway') !== '0';
let latencyMs = 70;
let crosshairOverride: CrosshairState | null = null;
let aimedOverride: boolean | null = null;
let showSkeleton = false;
let showWeapon = true;
const people: Person[] = [];
const me: Me = {
  color: ME_COLOR,
  weapon: 'blaster',
  health: 100,
  alive: true,
  respawnAt: null,
  protectedUntil: null,
  zoom: 1,
  reloadStart: -Infinity,
  reloadMs: 0,
  switchStart: -Infinity,
  lowHealthOverride: null,
};
const scheduled: Array<{ at: number; fn: () => void }> = [];
const targets: RenderTarget[] = [];
const hud: HudRenderState = {
  crosshair: 'idle',
  weapon: 'blaster',
  zoom: 1,
  reloading: null,
  switching: null,
  lowHealth: 0,
  dead: false,
  protected: false,
  showSkeleton: false,
  showWeapon: true,
};

function schedule(delayMs: number, fn: () => void): void {
  scheduled.push({ at: vt + delayMs, fn });
}

function runScheduled(): void {
  // Run due callbacks in time order; callbacks may schedule more.
  scheduled.sort((a, b) => a.at - b.at);
  while (scheduled.length > 0 && scheduled[0].at <= vt) {
    const job = scheduled.shift();
    job?.fn();
  }
}

// ---------------------------------------------------------------------------
// Camera mapping (SPEC §5.6) + sway / zoom affine
// ---------------------------------------------------------------------------

/** 2D affine [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f (CSS matrix order). */
type Affine = [number, number, number, number, number, number];

function mul(m: Affine, n: Affine): Affine {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function apply(m: Affine, x: number, y: number): Vec2 {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

/** Rotation + scale about a pivot, then a translation. */
function aboutPivot(px: number, py: number, angle: number, scale: number, dx: number, dy: number): Affine {
  const c = Math.cos(angle) * scale;
  const s = Math.sin(angle) * scale;
  return [c, s, -s, c, px + dx - (c * px - s * py), py + dy - (s * px + c * py)];
}

/** Current "camera" transform: scope zoom about the screen centre after a slow sway. */
function currentAffine(): Affine {
  const t = vt / 1000;
  const k = sway ? 1 : 0;
  // Hand-held drift: a small roll plus translation about the screen centre. The 1.1 zoom keeps
  // the photo covering the viewport at the extremes of the motion (no black edges).
  const swayM = aboutPivot(
    screenW / 2,
    screenH / 2,
    k * 0.02 * Math.sin((t * 2 * Math.PI) / 5.2),
    1 + 0.1 * k,
    k * 8 * Math.sin((t * 2 * Math.PI) / 7.3),
    k * 4 * Math.sin((t * 2 * Math.PI) / 3.9),
  );
  const zoomM = aboutPivot(screenW / 2, screenH / 2, 0, me.zoom, 0, 0);
  return mul(zoomM, swayM);
}

/** object-fit: cover mapping of normalized video coords to (un-swayed) screen px. */
function coverToScreen(p: { x: number; y: number }): Vec2 {
  const s0 = Math.max(screenW / videoW, screenH / videoH);
  const ox = (screenW - videoW * s0) / 2;
  const oy = (screenH - videoH * s0) / 2;
  return { x: ox + p.x * videoW * s0, y: oy + p.y * videoH * s0 };
}

// ---------------------------------------------------------------------------
// Landmarks -> BodyShapes (harness-local converter following SPEC §5.7)
// ---------------------------------------------------------------------------

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function mid(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function along(p: Vec2, d: Vec2, k: number): Vec2 {
  return { x: p.x + d.x * k, y: p.y + d.y * k };
}

function buildBody(lms: readonly Landmark[], m: Affine): BodyShapes | null {
  const vis = (i: number): number => lms[i]?.v ?? 0;
  if (vis(LM.LEFT_SHOULDER) < 0.2 || vis(LM.RIGHT_SHOULDER) < 0.2) return null;
  const scr = (i: number): Vec2 => {
    const c = coverToScreen(lms[i]);
    return apply(m, c.x, c.y);
  };
  const rel = (i: number): Vec2 | null => (vis(i) >= 0.3 ? scr(i) : null);
  const LS = scr(LM.LEFT_SHOULDER);
  const RS = scr(LM.RIGHT_SHOULDER);
  const origin = mid(LS, RS);
  const LH = rel(LM.LEFT_HIP);
  const RH = rel(LM.RIGHT_HIP);
  const hipMid = LH && RH ? mid(LH, RH) : null;
  const LE = rel(LM.LEFT_EAR);
  const RE = rel(LM.RIGHT_EAR);
  const nose = rel(LM.NOSE);

  let scale = dist(LS, RS);
  if (hipMid) scale = Math.max(scale, 0.45 * dist(origin, hipMid));
  if (LE && RE) scale = Math.max(scale, 1.5 * dist(LE, RE));
  scale = Math.max(scale, 10);

  let down: Vec2 = { x: 0, y: 1 };
  if (hipMid && dist(hipMid, origin) > 1e-3) {
    const d = dist(hipMid, origin);
    down = { x: (hipMid.x - origin.x) / d, y: (hipMid.y - origin.y) / d };
  } else if (nose && dist(origin, nose) > 1e-3) {
    const d = dist(origin, nose);
    down = { x: (origin.x - nose.x) / d, y: (origin.y - nose.y) / d };
  }
  const right: Vec2 = { x: down.y, y: -down.x };

  let headC: Vec2;
  let headR: number;
  if (LE && RE) {
    headC = mid(LE, RE);
    headR = Math.min(0.5 * scale, Math.max(0.26 * scale, 0.6 * dist(LE, RE)));
  } else {
    headC = nose ?? along(origin, down, -0.75 * scale);
    headR = 0.36 * scale;
  }
  const headTop = along(headC, down, -headR * 1.35);

  // Torso quad in screen order along +u: left shoulder, right shoulder, right hip, left hip.
  const lh = LH && RH ? LH : along(LS, down, 1.45 * scale);
  const rh = LH && RH ? RH : along(RS, down, 1.45 * scale);
  const u = (p: Vec2): number => (p.x - origin.x) * right.x + (p.y - origin.y) * right.y;
  const [sL, sR] = u(LS) <= u(RS) ? [LS, RS] : [RS, LS];
  const [hL, hR] = u(lh) <= u(rh) ? [lh, rh] : [rh, lh];
  const quad = [sL, sR, hR, hL];
  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;
  const torso = quad.map((p) => {
    const d = Math.hypot(p.x - cx, p.y - cy) || 1;
    return { x: p.x + ((p.x - cx) / d) * 0.08 * scale, y: p.y + ((p.y - cy) / d) * 0.08 * scale };
  });

  const limbs: Capsule[] = [{ a: origin, b: headC, r: 0.2 * scale, zone: 'torso' }];
  const seg = (i: number, j: number, r: number): void => {
    const a = rel(i);
    const b = rel(j);
    if (a && b) limbs.push({ a, b, r: r * scale, zone: 'limb' });
  };
  seg(LM.LEFT_SHOULDER, LM.LEFT_ELBOW, 0.14);
  seg(LM.LEFT_ELBOW, LM.LEFT_WRIST, 0.12);
  seg(LM.RIGHT_SHOULDER, LM.RIGHT_ELBOW, 0.14);
  seg(LM.RIGHT_ELBOW, LM.RIGHT_WRIST, 0.12);
  seg(LM.LEFT_HIP, LM.LEFT_KNEE, 0.19);
  seg(LM.LEFT_KNEE, LM.LEFT_ANKLE, 0.14);
  seg(LM.RIGHT_HIP, LM.RIGHT_KNEE, 0.19);
  seg(LM.RIGHT_KNEE, LM.RIGHT_ANKLE, 0.14);

  const hands: Vec2[] = [];
  const lw = rel(LM.LEFT_WRIST);
  const rw = rel(LM.RIGHT_WRIST);
  if (lw) hands.push(lw);
  if (rw) hands.push(rw);
  if (hands.length === 0) hands.push(along(origin, down, 0.9 * scale));

  let minX = headC.x - headR;
  let maxX = headC.x + headR;
  let minY = headC.y - headR;
  let maxY = headC.y + headR;
  for (const p of torso) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  for (const c of limbs) {
    minX = Math.min(minX, c.a.x - c.r, c.b.x - c.r);
    maxX = Math.max(maxX, c.a.x + c.r, c.b.x + c.r);
    minY = Math.min(minY, c.a.y - c.r, c.b.y - c.r);
    maxY = Math.max(maxY, c.a.y + c.r, c.b.y + c.r);
  }
  return {
    head: { c: headC, r: headR },
    torso,
    limbs,
    scale,
    origin,
    right,
    down,
    headTop,
    bounds: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
    hands,
  };
}

function toAnchor(body: BodyShapes, p: Vec2): BodyAnchor {
  const dx = p.x - body.origin.x;
  const dy = p.y - body.origin.y;
  return {
    u: (dx * body.right.x + dy * body.right.y) / body.scale,
    v: (dx * body.down.x + dy * body.down.y) / body.scale,
  };
}

function fromAnchor(body: BodyShapes, a: BodyAnchor): Vec2 {
  return {
    x: body.origin.x + (body.right.x * a.u + body.down.x * a.v) * body.scale,
    y: body.origin.y + (body.right.y * a.u + body.down.y * a.v) * body.scale,
  };
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const l2 = abx * abx + aby * aby;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / l2)) : 0;
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t));
}

function inPolygon(p: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Whether a screen point is on the body (crosshair aim check for the harness). */
function onBody(body: BodyShapes, p: Vec2): boolean {
  if (dist(p, body.head.c) <= body.head.r) return true;
  if (inPolygon(p, body.torso)) return true;
  return body.limbs.some((c) => segDist(p, c.a, c.b) <= c.r);
}

/** Anchor for a hit zone on the current body (deterministic points for screenshots). */
function zoneAnchor(body: BodyShapes, zone: HitZone): BodyAnchor {
  if (zone === 'head') return toAnchor(body, { x: body.head.c.x + body.right.x * body.head.r * 0.2, y: body.head.c.y + body.down.y * body.head.r * 0.1 });
  if (zone === 'limb') {
    const arm = body.limbs.find((c) => c.zone === 'limb');
    if (arm) return toAnchor(body, mid(arm.a, arm.b));
    return { u: 0.75, v: 0.6 };
  }
  return { u: 0.06, v: 0.55 };
}

// ---------------------------------------------------------------------------
// Game-ish simulation (stands in for GameController + server)
// ---------------------------------------------------------------------------

function isProtected(p: { protectedUntil: number | null }): boolean {
  return p.protectedUntil !== null && p.protectedUntil > vt;
}

function labelFor(p: Person, index: number): TargetLabel | null {
  if (p.mode === 'unidentified') return null;
  const dummy = p.mode === 'dummy';
  return {
    playerId: dummy ? `dummy-${p.trackId}` : `player-${index}`,
    name: dummy ? `DUMMY ${index + 1}` : p.name,
    color: dummy ? DUMMY_COLOR : p.color,
    health: p.health,
    maxHealth: p.maxHealth,
    alive: p.alive,
    protected: isProtected(p) && p.alive,
    respawnInMs: !p.alive && p.respawnAt !== null ? Math.max(0, p.respawnAt - vt) : null,
    relation: dummy ? 'dummy' : p.mode === 'ally' ? 'ally' : 'enemy',
    confidence: p.confidence,
  };
}

function primary(): Person | undefined {
  return people[0];
}

function setWeaponNow(w: AnyWeaponId): void {
  if (me.weapon === w) return;
  me.weapon = w;
  me.zoom = 1;
}

function fire(zone: HitZone | 'miss' = 'torso', weapon: AnyWeaponId = me.weapon, who: Person | undefined = primary()): void {
  if (!me.alive) return;
  setWeaponNow(weapon);
  const body = who?.body ?? null;
  let hit: LocalHitInfo | null = null;
  let aim: Vec2 = { x: screenW / 2, y: screenH / 2 };
  if (who && body) {
    if (zone === 'miss') {
      aim = fromAnchor(body, { u: 1.9, v: 0.3 });
    } else {
      // Like the real game, hit where the crosshair is when it is over the requested zone;
      // otherwise use a fixed point of that zone (lets the panel hit any zone without aiming).
      const centre = { x: screenW / 2, y: screenH / 2 };
      const atCrosshair = zone === 'torso' ? inPolygon(centre, body.torso) : zone === 'head' && dist(centre, body.head.c) <= body.head.r;
      const anchor = atCrosshair ? toAnchor(body, centre) : zoneAnchor(body, zone);
      aim = fromAnchor(body, anchor);
      // Only enemies / dummies can be hit (allies and unidentified people are misses: SPEC §7.3).
      if (who.mode === 'enemy' || who.mode === 'dummy') hit = { trackId: who.trackId, anchor, zone };
    }
  }
  engine.fire(weapon, aim, hit, me.color);
  sfx.play(`shot_${weapon}`);
  haptics.pulse('shot');
  if (hit && who) {
    const h = hit;
    schedule(latencyMs, () => resolveShot(who, h, weapon));
  }
}

function resolveShot(p: Person, hit: LocalHitInfo, weapon: AnyWeaponId): void {
  if (!p.alive || isProtected(p)) {
    engine.blocked(p.trackId, hit.anchor);
    sfx.play('blocked');
    return;
  }
  const dmg = weaponDef(weapon).damage[hit.zone];
  p.health = Math.max(0, p.health - dmg);
  const killed = p.health === 0;
  if (killed) {
    p.alive = false;
    p.respawnAt = vt + RESPAWN_MS;
  }
  engine.confirmHit(hit, dmg, killed);
  sfx.play(killed ? 'kill' : hit.zone === 'head' ? 'headshot' : 'hit');
  haptics.pulse(killed ? 'kill' : 'hit');
}

function kill(): void {
  const p = primary();
  if (!p) return;
  if (!p.alive) respawnPerson(p);
  p.protectedUntil = null;
  p.health = Math.min(p.health, WEAPONS.rail.damage.head);
  fire('head', 'rail', p);
}

function blockedShot(): void {
  const p = primary();
  if (!p) return;
  if (p.alive) p.protectedUntil = Math.max(p.protectedUntil ?? 0, vt + SPAWN_PROTECTION_MS);
  fire('torso', me.weapon, p);
}

function remoteFire(): void {
  const p = primary();
  if (!p || !p.alive) return;
  engine.remoteFire(p.trackId, p.color);
  sfx.play('remote_shot');
}

function getShot(amount = WEAPONS.blaster.damage.torso): void {
  const p = primary();
  remoteFire();
  schedule(90, () => damageTaken(amount, p?.color ?? PLAYER_COLORS[1]));
}

function remoteImpact(zone: HitZone = 'torso', killed = false): void {
  const p = primary();
  if (!p || !p.alive) return;
  const dmg = killed ? p.health : Math.min(p.health - 1, WEAPONS.rifle.damage[zone]);
  p.health = Math.max(0, p.health - Math.max(0, dmg));
  if (killed) {
    p.alive = false;
    p.respawnAt = vt + RESPAWN_MS;
  }
  engine.remoteImpact(p.trackId, null, zone, THIRD_PARTY_COLOR, killed);
  sfx.play('remote_shot', { volume: 0.7 });
}

function damageTaken(amount: number, color: string): void {
  if (!me.alive || isProtected(me)) return;
  me.health = Math.max(0, me.health - amount);
  engine.damageTaken(amount, color);
  sfx.play('hurt');
  haptics.pulse('hurt');
  if (me.health === 0) death();
}

function death(): void {
  if (!me.alive) return;
  me.alive = false;
  me.health = 0;
  me.zoom = 1;
  me.respawnAt = vt + RESPAWN_MS;
  engine.death();
  sfx.play('death');
  haptics.pulse('death');
}

function respawnMe(): void {
  me.alive = true;
  me.health = 100;
  me.respawnAt = null;
  me.protectedUntil = vt + SPAWN_PROTECTION_MS;
  engine.respawn();
  sfx.play('respawn');
}

function respawnPerson(p: Person): void {
  p.alive = true;
  p.health = p.maxHealth;
  p.respawnAt = null;
  p.protectedUntil = vt + SPAWN_PROTECTION_MS;
}

function reload(): void {
  if (!me.alive) return;
  me.reloadStart = vt;
  me.reloadMs = weaponDef(me.weapon).reloadMs;
  engine.reload(me.weapon, me.reloadMs);
  sfx.play('reload');
}

function switchWeapon(w?: AnyWeaponId): void {
  const next = w ?? WEAPON_IDS[((WEAPON_IDS as readonly AnyWeaponId[]).indexOf(me.weapon) + 1) % WEAPON_IDS.length];
  if (next === me.weapon) return;
  me.weapon = next;
  me.zoom = 1;
  me.reloadStart = -Infinity;
  me.switchStart = vt;
  engine.switchWeapon(next);
  sfx.play('switch');
}

function scope(on?: boolean): void {
  const want = on ?? me.zoom <= 1;
  me.zoom = want && me.alive ? weaponDef(me.weapon).zoom : 1;
}

// ---------------------------------------------------------------------------
// Frame update + render
// ---------------------------------------------------------------------------

function updateWorld(): void {
  runScheduled();
  if (!me.alive && me.respawnAt !== null && vt >= me.respawnAt) respawnMe();
  for (const p of people) if (!p.alive && p.respawnAt !== null && vt >= p.respawnAt) respawnPerson(p);

  const m = currentAffine();
  bg.style.transform = `matrix(${m.join(',')})`;
  targets.length = 0;
  const centre = { x: screenW / 2, y: screenH / 2 };
  let aimedIndex = -1;
  for (let i = 0; i < people.length; i++) {
    const p = people[i];
    p.body = buildBody(p.landmarks, m);
    if (p.body && aimedIndex < 0 && onBody(p.body, centre)) aimedIndex = i;
  }
  for (let i = 0; i < people.length; i++) {
    const p = people[i];
    if (!p.body) continue;
    const aimed = aimedOverride !== null ? aimedOverride && i === 0 : i === aimedIndex;
    targets.push({ trackId: p.trackId, body: p.body, alpha: 1, label: labelFor(p, i), aimed });
  }

  const aimedTarget = targets.find((t) => t.aimed);
  let cross: CrosshairState = 'idle';
  if (aimedTarget) {
    const l = aimedTarget.label;
    if (!l) cross = 'unknown';
    else if (l.relation === 'ally') cross = 'ally';
    else cross = l.alive && !l.protected ? 'enemy' : 'blocked';
  }
  hud.crosshair = crosshairOverride ?? cross;
  hud.weapon = me.weapon;
  hud.zoom = me.zoom;
  const rp = (vt - me.reloadStart) / me.reloadMs;
  hud.reloading = rp >= 0 && rp < 1 ? rp : null;
  const sp = (vt - me.switchStart) / WEAPON_SWITCH_MS;
  hud.switching = sp >= 0 && sp < 1 ? sp : null;
  const autoLow = me.alive ? Math.max(0, Math.min(1, (0.4 - me.health / 100) / 0.3)) : 0;
  hud.lowHealth = me.lowHealthOverride ?? autoLow;
  hud.dead = !me.alive;
  hud.protected = isProtected(me) && me.alive;
  hud.showSkeleton = showSkeleton;
  hud.showWeapon = showWeapon;
  sfx.setHeartbeat(hud.lowHealth);
}

let renderMs = 0;
function renderFrame(): void {
  updateWorld();
  const t0 = performance.now();
  engine.render(vt, targets, hud);
  renderMs = renderMs * 0.9 + (performance.now() - t0) * 0.1;
}

/** Advances virtual time by `ms` in ≤ 1-frame steps (particles integrate exactly as in real time). */
function advance(ms: number): void {
  const end = vt + Math.max(0, ms);
  while (vt < end - 1e-6) {
    vt = Math.min(end, vt + FRAME_MS);
    renderFrame();
  }
}

let lastReal = performance.now();
let fps = 60;
let lastStats = 0;
function loop(real: number): void {
  const dtReal = Math.min(100, Math.max(0, real - lastReal));
  lastReal = real;
  if (!paused) {
    vt += dtReal;
    fps = fps * 0.95 + (dtReal > 0 ? 1000 / dtReal : 60) * 0.05;
    renderFrame();
    runDemo();
  }
  if (real - lastStats > 250) {
    lastStats = real;
    const p = primary();
    statsEl.textContent =
      `${fps.toFixed(0)} fps  render ${renderMs.toFixed(2)} ms  particles ${engine.particleCount}  fx ${engine.effectCount}\n` +
      `me ${me.alive ? me.health : 'dead'} hp  ${me.weapon}  target ${p ? (p.alive ? `${p.health} hp` : 'down') : '-'}${paused ? '  [paused]' : ''}`;
  }
  requestAnimationFrame(loop);
}

function resize(): void {
  screenW = window.innerWidth;
  screenH = window.innerHeight;
  engine.resize(screenW, screenH, Math.min(2, window.devicePixelRatio || 1));
  if (paused) renderFrame();
}

// ---------------------------------------------------------------------------
// Auto-play demo
// ---------------------------------------------------------------------------

const DEMO: Array<[number, () => void]> = [
  [600, () => fire('torso', 'blaster')],
  [450, () => fire('torso', 'blaster')],
  [450, () => fire('head', 'blaster')],
  [700, () => switchWeapon('rifle')],
  [500, () => fire('torso', 'rifle')],
  [120, () => fire('limb', 'rifle')],
  [120, () => fire('torso', 'rifle')],
  [120, () => fire('miss', 'rifle')],
  [500, () => reload()],
  [1900, () => getShot(20)],
  [900, () => switchWeapon('rail')],
  [700, () => scope(true)],
  [900, () => scope(false)],
  [300, () => kill()],
  [5600, () => blockedShot()],
  [1500, () => remoteImpact('torso', false)],
  [900, () => switchWeapon('blaster')],
  [600, () => getShot(34)],
  [400, () => getShot(34)],
  [500, () => getShot(34)],
  [6500, () => undefined],
];
let demoOn = params.get('demo') === '1';
let demoIndex = 0;
let demoNext = 0;

function runDemo(): void {
  if (!demoOn) return;
  if (demoNext === 0) demoNext = vt + DEMO[0][0];
  while (vt >= demoNext) {
    DEMO[demoIndex][1]();
    demoIndex = (demoIndex + 1) % DEMO.length;
    demoNext += DEMO[demoIndex][0];
  }
}

// ---------------------------------------------------------------------------
// Performance measurement
// ---------------------------------------------------------------------------

interface MeasureResult {
  frames: number;
  msPerFrame: number;
  maxMs: number;
  avgParticles: number;
  maxParticles: number;
  flushed: boolean;
}

/** What measure() plays: everything at once, or one part of it. */
type MeasureCase = 'heavy' | 'rest' | 'fire' | 'kill' | 'shield' | 'reload';

/**
 * Renders `frames` frames back-to-back and reports the render() cost. 'heavy': rifle hits every 6 frames and a kill
 * every 25 frames; 'fire' / 'kill': only these; 'shield': the local player and everybody else protected; 'reload':
 * always reloading; 'rest': nothing happens. With flush=true every frame is forced to rasterise (getImageData) so
 * GPU/raster time is included too.
 */
function measure(frames = 300, flush = false, what: MeasureCase = 'heavy'): MeasureResult {
  const wasPaused = paused;
  paused = true;
  const p = primary();
  const ctx = canvas.getContext('2d');
  let total = 0;
  let maxMs = 0;
  let sumParticles = 0;
  let maxParticles = 0;
  for (let i = 0; i < frames; i++) {
    vt += FRAME_MS;
    const until = what === 'shield' ? vt + 1000 : null;
    me.protectedUntil = until;
    if (what === 'reload' && vt - me.reloadStart >= me.reloadMs) reload();
    if (p) {
      if (!p.alive) respawnPerson(p);
      for (const q of people) q.protectedUntil = until;
      if ((what === 'heavy' || what === 'fire') && i % 6 === 0) {
        p.health = 100;
        fire(i % 12 === 0 ? 'head' : 'torso', 'rifle', p);
      }
      if ((what === 'heavy' || what === 'kill') && i % 25 === 0) {
        p.health = 100;
        engine.remoteImpact(p.trackId, null, 'torso', THIRD_PARTY_COLOR, true);
      }
    }
    updateWorld();
    const t0 = performance.now();
    engine.render(vt, targets, hud);
    if (flush && ctx) ctx.getImageData(0, 0, 1, 1);
    const dt = performance.now() - t0;
    total += dt;
    maxMs = Math.max(maxMs, dt);
    sumParticles += engine.particleCount;
    maxParticles = Math.max(maxParticles, engine.particleCount);
  }
  paused = wasPaused;
  return { frames, msPerFrame: total / frames, maxMs, avgParticles: sumParticles / frames, maxParticles, flushed: flush };
}

// ---------------------------------------------------------------------------
// UI panel
// ---------------------------------------------------------------------------

function button(row: HTMLElement, text: string, fn: (b: HTMLButtonElement) => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.addEventListener('click', () => fn(b));
  row.appendChild(b);
  return b;
}

function row(title: string): HTMLDivElement {
  const r = document.createElement('div');
  r.className = 'row';
  const s = document.createElement('span');
  s.textContent = title;
  r.appendChild(s);
  panel.appendChild(r);
  return r;
}

function select<T extends string>(r: HTMLElement, options: readonly T[], value: T, fn: (v: T) => void): HTMLSelectElement {
  const s = document.createElement('select');
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o;
    opt.textContent = o;
    s.appendChild(opt);
  }
  s.value = value;
  s.addEventListener('change', () => fn(s.value as T));
  r.appendChild(s);
  return s;
}

function buildPanel(): void {
  const weapons = row('Weapon');
  for (const w of [...WEAPON_IDS, ...BONUS_WEAPON_IDS]) button(weapons, weaponDef(w).name, () => switchWeapon(w));
  button(weapons, 'Reload', () => reload());
  button(weapons, 'Scope', () => scope());

  const shoot = row('Shoot');
  button(shoot, 'Head', () => fire('head'));
  button(shoot, 'Torso', () => fire('torso'));
  button(shoot, 'Limb', () => fire('limb'));
  button(shoot, 'Miss', () => fire('miss'));
  button(shoot, 'Kill', () => kill());
  button(shoot, 'Blocked', () => blockedShot());

  const opp = row('Others');
  button(opp, 'Their shot', () => remoteFire());
  button(opp, 'Hit me', () => getShot());
  button(opp, '3rd-party hit', () => remoteImpact('torso', false));
  button(opp, '3rd-party kill', () => remoteImpact('head', true));

  const self = row('Me');
  button(self, 'Die', () => death());
  button(self, 'Respawn', () => respawnMe());
  button(self, 'Low HP', (b) => {
    me.lowHealthOverride = me.lowHealthOverride === null ? 0.85 : null;
    b.classList.toggle('on', me.lowHealthOverride !== null);
  });
  button(self, 'Shield', () => {
    me.protectedUntil = isProtected(me) ? null : vt + 60_000;
  });

  const lab = row('Target');
  select(lab, ['enemy', 'ally', 'unidentified', 'dummy'] as const, primary()?.mode ?? 'enemy', (v) => {
    const p = primary();
    if (p) p.mode = v;
  });
  button(lab, 'Shield', () => {
    const p = primary();
    if (p) p.protectedUntil = isProtected(p) ? null : vt + 60_000;
  });
  button(lab, 'Low conf', (b) => {
    const p = primary();
    if (!p) return;
    p.confidence = p.confidence > 0.5 ? 0.3 : 0.95;
    b.classList.toggle('on', p.confidence < 0.5);
  });
  button(lab, 'Heal', () => {
    const p = primary();
    if (p) respawnPerson(p);
  });

  const view = row('View');
  select(view, ['auto', 'idle', 'enemy', 'ally', 'unknown', 'blocked'] as const, 'auto', (v) => {
    crosshairOverride = v === 'auto' ? null : v;
  });
  button(view, 'Sway', (b) => {
    sway = !sway;
    b.classList.toggle('on', sway);
  }).classList.toggle('on', sway);
  button(view, 'Skeleton', (b) => {
    showSkeleton = !showSkeleton;
    b.classList.toggle('on', showSkeleton);
  });
  button(view, 'Gun', (b) => {
    showWeapon = !showWeapon;
    b.classList.toggle('on', showWeapon);
  }).classList.add('on');
  button(view, 'Demo', (b) => {
    demoOn = !demoOn;
    demoNext = 0;
    b.classList.toggle('on', demoOn);
  }).classList.toggle('on', demoOn);
  button(view, 'Pause', (b) => {
    paused = !paused;
    b.classList.toggle('on', paused);
  });
  button(view, 'Measure', () => {
    const r = measure(300, true);
    statsEl.textContent = `300 frames: ${r.msPerFrame.toFixed(2)} ms/frame (max ${r.maxMs.toFixed(1)}), ~${r.avgParticles.toFixed(0)} particles`;
    lastStats = performance.now() + 4000;
  });

  toggle.addEventListener('click', () => {
    panel.classList.toggle('hidden');
    toggle.textContent = panel.classList.contains('hidden') ? 'FX ▸' : 'FX ▾';
  });
  if (params.get('ui') === '0') {
    panel.classList.add('hidden');
    toggle.textContent = 'FX ▸';
  }
}

// Audio needs a user gesture (iOS); unlock on the first touch / click anywhere.
window.addEventListener(
  'pointerdown',
  () => {
    void sfx.unlock();
  },
  { passive: true },
);

// ---------------------------------------------------------------------------
// Test / automation API
// ---------------------------------------------------------------------------

export interface FxHarnessApi {
  engine: FxEngine;
  ready: boolean;
  pause(): void;
  resume(): void;
  advance(ms: number): void;
  time(): number;
  fire(zone?: HitZone | 'miss', weapon?: AnyWeaponId): void;
  kill(): void;
  blocked(): void;
  remoteFire(): void;
  getShot(amount?: number): void;
  remoteImpact(zone?: HitZone, killed?: boolean): void;
  damageTaken(amount?: number): void;
  death(): void;
  respawn(): void;
  reload(): void;
  switchWeapon(w?: AnyWeaponId): void;
  scope(on?: boolean): void;
  setLowHealth(v: number | null): void;
  setSelfProtected(on: boolean): void;
  setLabel(mode: LabelMode, index?: number): void;
  setTarget(patch: Partial<Pick<Person, 'health' | 'alive' | 'confidence' | 'name'>> & { protected?: boolean; respawnInMs?: number }, index?: number): void;
  setCrosshair(state: CrosshairState | 'auto'): void;
  setAimed(on: boolean | null): void;
  setSway(on: boolean): void;
  setSkeleton(on: boolean): void;
  setWeaponVisible(on: boolean): void;
  setLatency(ms: number): void;
  ui(show: boolean): void;
  measure(frames?: number, flush?: boolean, what?: MeasureCase): MeasureResult;
  state(): { vt: number; particles: number; effects: number; me: Me; people: Array<Omit<Person, 'landmarks' | 'body'>>; hud: HudRenderState };
  bodies(): Array<BodyShapes | null>;
}

const api: FxHarnessApi = {
  engine,
  ready: false,
  pause: () => {
    paused = true;
  },
  resume: () => {
    paused = false;
  },
  advance,
  time: () => vt,
  fire: (zone = 'torso', weapon) => fire(zone, weapon ?? me.weapon),
  kill,
  blocked: blockedShot,
  remoteFire,
  getShot: (amount) => getShot(amount),
  remoteImpact: (zone = 'torso', killed = false) => remoteImpact(zone, killed),
  damageTaken: (amount = 20) => damageTaken(amount, PLAYER_COLORS[1]),
  death,
  respawn: respawnMe,
  reload,
  switchWeapon,
  scope,
  setLowHealth: (v) => {
    me.lowHealthOverride = v;
  },
  setSelfProtected: (on) => {
    me.protectedUntil = on ? vt + 600_000 : null;
  },
  setLabel: (mode, index = 0) => {
    const p = people[index];
    if (p) p.mode = mode;
  },
  setTarget: (patch, index = 0) => {
    const p = people[index];
    if (!p) return;
    if (patch.health !== undefined) p.health = patch.health;
    if (patch.alive !== undefined) {
      p.alive = patch.alive;
      if (!patch.alive) {
        p.health = 0;
        p.respawnAt = vt + (patch.respawnInMs ?? RESPAWN_MS);
      } else p.respawnAt = null;
    }
    if (patch.confidence !== undefined) p.confidence = patch.confidence;
    if (patch.name !== undefined) p.name = patch.name;
    if (patch.protected !== undefined) p.protectedUntil = patch.protected ? vt + 600_000 : null;
  },
  setCrosshair: (state) => {
    crosshairOverride = state === 'auto' ? null : state;
  },
  setAimed: (on) => {
    aimedOverride = on;
  },
  setSway: (on) => {
    sway = on;
  },
  setSkeleton: (on) => {
    showSkeleton = on;
  },
  setWeaponVisible: (on) => {
    showWeapon = on;
  },
  setLatency: (ms) => {
    latencyMs = Math.max(0, ms);
  },
  ui: (show) => {
    document.body.classList.toggle('clean', !show);
  },
  measure,
  state: () => ({
    vt,
    particles: engine.particleCount,
    effects: engine.effectCount,
    me: { ...me },
    people: people.map(({ landmarks: _l, body: _b, ...rest }) => rest),
    hud: { ...hud },
  }),
  bodies: () => people.map((p) => p.body),
};

declare global {
  interface Window {
    __fx?: FxHarnessApi;
  }
}

async function init(): Promise<void> {
  bg.src = scene.image;
  const res = await fetch(scene.landmarks);
  if (!res.ok) throw new Error(`Cannot load ${scene.landmarks}: ${res.status}`);
  const data = (await res.json()) as LandmarkFile;
  videoW = data.width;
  videoH = data.height;
  data.poses.forEach((lms, i) => {
    const def = scene.people[i] ?? { name: `Player ${i + 1}`, color: PLAYER_COLORS[(i + 1) % PLAYER_COLORS.length], mode: 'enemy' as const };
    people.push({
      trackId: i + 1,
      landmarks: lms,
      body: null,
      name: def.name,
      color: def.color,
      mode: def.mode,
      health: 100,
      maxHealth: 100,
      alive: true,
      respawnAt: null,
      protectedUntil: null,
      confidence: 0.95,
    });
  });
  await bg.decode().catch(() => undefined);
  buildPanel();
  resize();
  window.addEventListener('resize', resize);
  renderFrame();
  api.ready = true;
  requestAnimationFrame((t) => {
    lastReal = t;
    requestAnimationFrame(loop);
  });
}

window.__fx = api;
init().catch((err: unknown) => {
  statsEl.textContent = `FX harness failed to start: ${err instanceof Error ? err.message : String(err)}`;
});
