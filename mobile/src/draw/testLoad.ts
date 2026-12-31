// The drawing test of the AR check screen: a crowded match that plays itself on top of the camera, with the real match graphics. It shows
// whether guns and effects are there, and how fast the phone draws them. Drones stand in for people.

import { buildDroneBody, createDroneBody, type AnyWeaponId, type HudRenderState, type RenderTarget } from '../logic';
import type { Painter } from './GameCanvas';
import { NativeMatchFx } from './NativeMatchFx';
import type { SkiaModule } from './skia';

/** Names in several scripts, because players type them: the phone's own fonts have to fill in what one font lacks. */
export const TEST_NAMES = ['Asha', 'आशा', 'Zoë', '小林', 'Иван', 'سارة', 'Max 🔥', 'The longest name'] as const;
const COLORS = ['#8FD3CA', '#E2C48F', '#E5867A', '#9FD39A', '#B9A3E0', '#8FB6E0', '#E0A3C8', '#C9D0D4'];
const WEAPONS: readonly AnyWeaponId[] = ['blaster', 'rifle', 'rail', 'nova'];
/** Each weapon: shots, then a reload. */
const TURN_MS = 3200;
const RELOAD_AT = 2000;
const RELOAD_MS = 1000;
const SHOT_MS: Record<AnyWeaponId, number> = { blaster: 330, rifle: 110, rail: 900, nova: 600 };

export function createTestLoad(skia: SkiaModule): Painter {
  const fx = new NativeMatchFx();
  const detach = fx.attach(skia);
  const targets = TEST_NAMES.map(
    (name, i): RenderTarget => ({
      trackId: i + 1,
      body: createDroneBody(),
      alpha: 1,
      aimed: false,
      drone: { warp: 1, bank: 0, damage: 0 },
      label: { playerId: `test-${i}`, name, color: COLORS[i], relation: 'enemy', health: 100, maxHealth: 100, alive: true, protected: i === 5, shield: i === 2 ? { frac: 0.6, timeFrac: 0.5 } : null, confidence: 1, respawnInMs: null },
    }),
  );
  const hud: HudRenderState = { crosshair: 'idle', weapon: 'blaster', zoom: 1, reloading: null, switching: null, lowHealth: 0, dead: false, protected: false, showSkeleton: false, showWeapon: true };

  let size = '';
  let start = NaN;
  let nextShot = 0;
  let shots = 0;

  const play = (now: number): void => {
    if (Number.isNaN(start)) start = nextShot = now;
    const turn = Math.floor((now - start) / TURN_MS);
    const into = (now - start) % TURN_MS;
    const weapon = WEAPONS[turn % WEAPONS.length];
    if (weapon !== hud.weapon) fx.switchWeapon(weapon);
    hud.weapon = weapon;
    hud.reloading = into >= RELOAD_AT && into < RELOAD_AT + RELOAD_MS ? (into - RELOAD_AT) / RELOAD_MS : null;
    if (now < nextShot || into >= RELOAD_AT || into < 400) return;
    nextShot = now + SHOT_MS[weapon];
    const i = shots++ % targets.length;
    const { body, label, trackId } = targets[i];
    if (!label) return;
    const hit = { trackId, anchor: { u: 0, v: 0 }, zone: 'torso' as const };
    const killed = shots % 12 === 0;
    label.health = killed ? 100 : Math.max(10, label.health - 15);
    fx.fire(weapon, body.origin, hit, COLORS[0]);
    fx.confirmHit(hit, 15, killed, label.shield ? 10 : 0);
    if (label.shield) fx.shieldHit(trackId, hit.anchor, 10, false);
  };

  return {
    paint(canvas, w, h, now) {
      fx.beginFrame(canvas);
      try {
        if (size !== `${w}x${h}`) {
          size = `${w}x${h}`;

          fx.resize(w, h, 2);
          fx.prepare(COLORS[0], COLORS[1]);
        }
        const t = now / 1000;
        for (let i = 0; i < targets.length; i++) {
          // Two rows of four, each on its own small circle.
          const x = ((i % 4) + 0.5) * (w / 4) + 14 * Math.cos(t * 1.3 + i);
          const y = (i < 4 ? 0.3 : 0.65) * h + 14 * Math.sin(t * 1.3 + i);
          buildDroneBody(x, y, 0.16 * h, 0.1 * Math.sin(t + i), targets[i].body);
        }
        play(now);
        fx.render(now, targets, hud);
      } finally {
        fx.endFrame();
      }
    },
    dispose() {
      detach();
      fx.release();
    },
  };
}
