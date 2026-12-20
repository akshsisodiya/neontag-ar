// Practice drones (ADR-0031, issue #50): virtual targets for practice in an EMPTY room (the fake camera shows a room
// with nobody in it). Chromium has no motion sensors, so the iOS permission API and the orientation stream are
// simulated in the page (a stubbed DeviceOrientationEvent.requestPermission plus synthetic `deviceorientation`
// events); real Safari behaviour still needs a check on a device.
//
//  1. no sensor events (desktop / headless)  → drones move on screen; hit, destroyed, respawn with a new track id
//  2. iOS-style permission granted            → asked inside the Practice tap; drones stay put in the room as the
//                                               phone turns, scale with the scope, follow a flip to the other
//                                               landscape orientation (the app is landscape-only, ADR-0033)
//  3. iOS-style permission denied             → fallback + the "motion blocked" chip; drones still hittable
//  4. first ask fails, the chip asks again    → motion starts without the drones jumping
//  5. a person in view                        → people stay dummies next to the drones
import { expect, test, type Page } from '@playwright/test';
import {
  LANDSCAPE,
  closePlayers,
  debug,
  expectNoErrors,
  launchPlayer,
  openHome,
  pressFire,
  screenshot,
  waitForDebug,
  waitRoute,
  type GameDebugState,
  type Player,
} from './helpers';

type PermissionMode = 'none' | 'granted' | 'denied' | 'throw-then-grant';

interface FakeSensorWindow {
  __permCalls: number;
  __permActive: boolean[];
  __oriOn: boolean;
  __fakeOri: { alpha: number; beta: number; gamma: number };
  __angle: number;
}

/**
 * Installs the simulated sensor before the app loads. 'none' leaves the browser alone (Chromium: requestPermission
 * answers 'prompt', no usable events). Otherwise requestPermission is stubbed (recording whether the call happened
 * inside a user gesture) and, once granted, a 60 Hz stream of `deviceorientation` events reads window.__fakeOri.
 */
async function installSensor(page: Page, mode: PermissionMode, touch = false): Promise<void> {
  await page.addInitScript(([m, phone]: readonly [PermissionMode, boolean]) => {
    const w = window as unknown as FakeSensorWindow;
    // Bonus targets have their own spec (practice-bonus.spec.ts): none here, they would share the screen.
    const hook = window as unknown as { __neontag?: Record<string, unknown> };
    hook.__neontag = { ...(hook.__neontag ?? {}), practiceOptions: { bonus: false } };
    // A phone has touch (desktop Chromium answers 'denied' for want of sensors: the game says nothing there).
    if (phone) Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { configurable: true, get: () => 5 });
    w.__permCalls = 0;
    w.__permActive = [];
    w.__oriOn = false;
    // Held sideways (landscape-primary: screen angle 90), upright, looking "north".
    w.__fakeOri = { alpha: 90, beta: 0, gamma: -90 };
    w.__angle = 90;
    // Screen orientation angle under test control (rotation check).
    Object.defineProperty(ScreenOrientation.prototype, 'angle', { configurable: true, get: () => w.__angle });
    if (m === 'none') return;
    const ctor = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
    ctor.requestPermission = () => {
      w.__permCalls++;
      w.__permActive.push(navigator.userActivation ? navigator.userActivation.isActive : true);
      if (m === 'denied') return Promise.resolve('denied');
      if (m === 'throw-then-grant' && w.__permCalls === 1) {
        return Promise.reject(new DOMException('Requesting device orientation access requires a user gesture.', 'NotAllowedError'));
      }
      w.__oriOn = true;
      return Promise.resolve('granted');
    };
    setInterval(() => {
      if (w.__oriOn) window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { ...w.__fakeOri, absolute: false }));
    }, 16);
  }, [mode, touch] as const);
}

/** Device angles; the defaults are an upright phone in landscape-primary (α 90 = heading 0, α 100 = 10° left). */
async function setOrientation(page: Page, alpha: number, beta = 0, gamma = -90): Promise<void> {
  await page.evaluate(([a, b, g]) => {
    (window as unknown as FakeSensorWindow).__fakeOri = { alpha: a, beta: b, gamma: g };
  }, [alpha, beta, gamma] as const);
}

async function startPractice(page: Page, player: Player): Promise<void> {
  await openHome(player, 'Solo');
  await expect(page.getByTestId('home-practice')).toContainText('drones');
  await page.getByTestId('home-practice').click();
  await waitRoute(page, 'game');
}

const drone = (s: GameDebugState, playerId: string) => s.drones.find((d) => d.playerId === playerId)!;
const aimedDrone = (s: GameDebugState) => s.targets.find((t) => t.aimed && /^DRONE \d+$/.test(t.name));

/**
 * `playerId` is under the crosshair and no other drone is near the screen centre, so the next shot (pressed a few
 * hundred ms later) cannot hit a drone patrolling past in front of it.
 */
function clearShot(s: GameDebugState, playerId: string): boolean {
  if (!s.targets.some((t) => t.playerId === playerId && t.aimed && t.alive)) return false;
  const cx = s.screen.w / 2;
  const cy = s.screen.h / 2;
  return s.drones.every((d) => d.playerId === playerId || !d.onScreen || Math.hypot(d.x - cx, d.y - cy) > d.size * 1.4);
}

/** Presses FIRE (semi-automatic pistol: one press per shot) until `playerId` is destroyed. Returns the presses. */
async function shootDown(page: Page, playerId: string, maxPresses = 8): Promise<number> {
  const kills0 = (await debug(page))?.practice?.kills ?? 0;
  let presses = 0;
  for (;;) {
    const s = await waitForDebug(
      page,
      (st) => (st.practice?.kills ?? 0) > kills0 || clearShot(st, playerId),
      `${playerId} is under the crosshair`,
      30_000,
    );
    if ((s.practice?.kills ?? 0) > kills0) return presses;
    expect(presses, `too many presses without destroying ${playerId}`).toBeLessThan(maxPresses);
    await pressFire(page);
    presses++;
    await page.waitForTimeout(330); // Volt Pistol fire interval is 280 ms
  }
}

test('practice drones: empty room, no motion sensors → moving on-screen targets that can be destroyed and respawn', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('drones', 'empty_room', LANDSCAPE);
    const page = player.page;
    await installSensor(page, 'none');
    await startPractice(page, player);

    // Drones appear right away (no person in the room), drone 1 straight ahead.
    const ready = await waitForDebug(
      page,
      (s) => s.practiceMotion === 'fallback' && s.overlay === null && !!aimedDrone(s),
      'drone 1 is under the crosshair (fallback mode)',
      90_000,
    );
    expect(ready.tracks).toHaveLength(0); // nobody in the room
    const target = aimedDrone(ready)!;
    expect(target).toMatchObject({ playerId: 'drone-1', name: 'DRONE 1', relation: 'dummy', health: 60, maxHealth: 60, alive: true });
    expect(ready.targets.filter((t) => /^DRONE/.test(t.name)).length).toBeGreaterThanOrEqual(2);
    await expect(page.getByTestId('hud-motion')).toBeHidden(); // nothing to enable on this browser
    await expect(page.getByTestId('hud-recenter')).toBeHidden();

    // The other drones patrol: their screen positions change.
    const p0 = drone(ready, 'drone-2');
    await page.waitForTimeout(1500);
    const later = (await debug(page))!;
    expect(Math.hypot(drone(later, 'drone-2').x - p0.x, drone(later, 'drone-2').y - p0.y)).toBeGreaterThan(3);

    // One pistol shot at the core (a critical hit): 60 -> 26.
    await waitForDebug(page, (s) => clearShot(s, 'drone-1'), 'a clear shot at drone 1', 30_000);
    await pressFire(page);
    const hit = await waitForDebug(page, (s) => s.targets.some((t) => t.playerId === 'drone-1' && t.health < 60), 'drone 1 loses health', 10_000);
    expect(hit.targets.find((t) => t.playerId === 'drone-1')!.health).toBe(26);
    expect(hit.practice).toMatchObject({ shots: 1, hits: 1, headshots: 1 });
    await page.waitForTimeout(330);
    await screenshot(page, 'practice-drones.png');

    // Destroy it: it leaves the targets, then respawns (3 s) somewhere else with a new life and track id.
    await shootDown(page, 'drone-1');
    const dead = await waitForDebug(page, (s) => (s.practice?.kills ?? 0) === 1, 'drone 1 is destroyed');
    expect(drone(dead, 'drone-1').state).toBe('destroyed');
    expect(dead.targets.some((t) => t.playerId === 'drone-1')).toBe(false);
    const respawned = await waitForDebug(
      page,
      (s) => drone(s, 'drone-1').life === 1 && drone(s, 'drone-1').state !== 'destroyed',
      'drone 1 respawns',
      6_000,
    );
    const d1 = drone(respawned, 'drone-1');
    expect(d1.trackId).not.toBe(target.trackId);
    const t1 = await waitForDebug(page, (s) => s.targets.some((t) => t.playerId === 'drone-1'), 'the respawned drone is on screen', 10_000);
    expect(t1.targets.find((t) => t.playerId === 'drone-1')).toMatchObject({ health: 60, alive: true });
    // The kill feed names it.
    await expect(page.getByTestId('hud-killfeed')).toContainText('DRONE 1');
    expect(respawned.renderErrors).toBe(0);

    await page.getByTestId('hud-exit').click();
    await waitRoute(page, 'home');
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});

test('practice drones: iOS-style permission granted in the Practice tap → drones stay put in the room', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('drones-ios', 'empty_room', LANDSCAPE);
    const page = player.page;
    await installSensor(page, 'granted');
    await startPractice(page, player);

    const perm = await page.evaluate(() => {
      const w = window as unknown as FakeSensorWindow;
      return { calls: w.__permCalls, active: w.__permActive };
    });
    expect(perm).toEqual({ calls: 1, active: [true] }); // asked once, inside the user gesture

    const s0 = await waitForDebug(
      page,
      (s) => s.practiceMotion === 'motion' && s.overlay === null && drone(s, 'drone-1').onScreen && drone(s, 'drone-1').state === 'alive',
      'world-locked drone 1 on screen',
      90_000,
    );
    await expect(page.getByTestId('hud-recenter')).toBeVisible();
    expect(s0.heading.az).toBeCloseTo(0, 0);
    const cx = s0.screen.w / 2;
    const x0 = drone(s0, 'drone-1').x;
    expect(Math.abs(x0 - cx)).toBeLessThan(15);

    // Turn the phone 10° to the left: the drone stays in the room, so it moves right by f·tan(10°).
    await setOrientation(page, 100);
    await page.waitForTimeout(400);
    const s1 = (await debug(page))!;
    expect(s1.heading.az).toBeCloseTo(-10, 0);
    const expected = s1.focal * Math.tan((10 * Math.PI) / 180);
    const moved = drone(s1, 'drone-1').x - x0;
    expect(moved).toBeGreaterThan(expected * 0.85);
    expect(moved).toBeLessThan(expected * 1.15);

    // Scope (pistol ×1.5): the offset from the centre grows by the zoom.
    const off1 = drone(s1, 'drone-1').x - cx;
    await page.getByTestId('hud-scope').click();
    await waitForDebug(page, (s) => s.zoom > 1.4, 'scoped');
    await page.waitForTimeout(200);
    const s2 = (await debug(page))!;
    const off2 = drone(s2, 'drone-1').x - cx;
    expect(off2 / off1).toBeGreaterThan(1.5 * 0.85);
    expect(off2 / off1).toBeLessThan(1.5 * 1.15);
    expect(s2.focal / s1.focal).toBeCloseTo(1.5, 1);
    await page.getByTestId('hud-scope').click();
    await waitForDebug(page, (s) => s.zoom === 1, 'unscoped');

    // Turn far away (behind): drone 1 leaves the view and an edge pointer shows where it is.
    await setOrientation(page, 270);
    await waitForDebug(page, (s) => !drone(s, 'drone-1').onScreen && drone(s, 'drone-1').pointer, 'drone 1 behind → pointer', 5_000);

    // Recenter brings the group in front again.
    await page.getByTestId('hud-recenter').click();
    await waitForDebug(page, (s) => s.drones.some((d) => d.onScreen), 'drones back in view after recenter', 5_000);

    // Face the group again and destroy a drone with the sensor running.
    await setOrientation(page, 90);
    await waitForDebug(page, (s) => Math.abs(s.heading.az) < 0.5, 'heading back to 0', 5_000);
    await page.getByTestId('hud-recenter').click();
    await waitForDebug(page, (s) => !!aimedDrone(s), 'a drone under the crosshair', 10_000);
    const aimed = aimedDrone((await debug(page))!);
    if (aimed) await shootDown(page, aimed.playerId);
    await waitForDebug(page, (s) => (s.practice?.kills ?? 0) >= 1, 'a drone destroyed');

    // Turn the phone over to the other landscape (screen angle 270; upright = α 270, β 0, γ 90): same heading.
    await page.evaluate(() => {
      (window as unknown as FakeSensorWindow).__angle = 270;
      window.dispatchEvent(new Event('orientationchange'));
    });
    await setOrientation(page, 270, 0, 90);
    await page.waitForTimeout(500);
    const l0 = await waitForDebug(page, (s) => s.screen.w > s.screen.h && s.practiceMotion === 'motion' && Math.abs(s.heading.az) < 1, 'landscape-secondary');
    expect(l0.heading.az).toBeCloseTo(0, 0);
    expect(l0.heading.el).toBeCloseTo(0, 0);
    // Turning left moves the drones right, as in the first landscape.
    const before = l0.drones.filter((d) => d.onScreen).map((d) => [d.playerId, d.x] as const);
    expect(before.length).toBeGreaterThan(0);
    await setOrientation(page, 280, 0, 90);
    await page.waitForTimeout(400);
    const l1 = (await debug(page))!;
    expect(l1.heading.az).toBeCloseTo(-10, 0);
    for (const [id, x] of before) {
      const d = drone(l1, id);
      if (d.onScreen) expect(d.x - x).toBeGreaterThan(l1.focal * Math.tan((10 * Math.PI) / 180) * 0.7);
    }

    // A portrait moment and back (an iPhone with the rotation lock off, or an Android tab without the lock: the
    // rotate prompt covers it on a phone): the viewport resizes twice, and the drones keep their place in the room —
    // no recenter needed.
    const setScreen = async (angle: number, size: { width: number; height: number }, ori: readonly [number, number, number]): Promise<void> => {
      await page.evaluate((a) => {
        (window as unknown as FakeSensorWindow).__angle = a;
      }, angle);
      await setOrientation(page, ...ori);
      await page.setViewportSize(size);
      await page.evaluate(() => window.dispatchEvent(new Event('orientationchange')));
    };
    await setOrientation(page, 270, 0, 90);
    const r0 = await waitForDebug(page, (s) => Math.abs(s.heading.az) < 0.5 && s.drones.some((d) => d.onScreen), 'facing the drones before the round trip', 5_000);
    const placed = r0.drones.filter((d) => d.state === 'alive').map((d) => [d.playerId, d.az, d.life] as const);
    await setScreen(0, { width: LANDSCAPE.height, height: LANDSCAPE.width }, [0, 90, 0]);
    await waitForDebug(page, (s) => s.screen.h > s.screen.w, 'portrait for a moment', 5_000);
    await page.waitForTimeout(600);
    await setScreen(90, LANDSCAPE, [90, 0, -90]);
    await waitForDebug(
      page,
      (s) => s.screen.w === LANDSCAPE.width && s.screen.h === LANDSCAPE.height && Math.abs(s.heading.az) < 0.5 && s.drones.some((d) => d.onScreen),
      'sideways again, drones in view',
      5_000,
    );
    await page.waitForTimeout(400); // a few rendered frames at the new size
    const r1 = (await debug(page))!;
    expect(r1.heading.az).toBeCloseTo(0, 0);
    let compared = 0;
    for (const [id, az, life] of placed) {
      const d = drone(r1, id);
      if (d.life !== life || d.state !== 'alive') continue; // shot down / respawned meanwhile
      // Same place in the room (only its slow patrol moved it), not re-placed around the new view.
      expect(Math.abs(d.az - az), `${id} azimuth after the round trip`).toBeLessThan(12);
      // Drawn where that room direction is on the resized screen (level camera: x = w/2 + f·tan(Δaz)).
      if (d.onScreen) {
        const expected = r1.screen.w / 2 + r1.focal * Math.tan(((d.az - r1.heading.az) * Math.PI) / 180);
        expect(Math.abs(d.x - expected), `${id} drawn at its room direction`).toBeLessThan(8);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(0);
    expect(l1.renderErrors).toBe(0);
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});

test('practice drones: iOS-style permission denied → on-screen drones and the "motion blocked" chip', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('drones-denied', 'empty_room', LANDSCAPE);
    const page = player.page;
    await installSensor(page, 'denied', true);
    await startPractice(page, player);
    await waitForDebug(page, (s) => s.practiceMotion === 'denied' && s.overlay === null && clearShot(s, 'drone-1'), 'denied, drone 1 aimed', 90_000);
    await expect(page.getByTestId('hud-motion')).toBeVisible();
    await expect(page.getByTestId('hud-motion')).toContainText('MOTION BLOCKED');
    await expect(page.getByTestId('hud-recenter')).toBeHidden();
    await pressFire(page);
    await waitForDebug(page, (s) => s.targets.some((t) => t.playerId === 'drone-1' && t.health < 60), 'drone 1 is hit', 10_000);
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});

test('practice drones: the first permission request fails, the in-game chip asks again and motion starts', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('drones-chip', 'empty_room', LANDSCAPE);
    const page = player.page;
    await installSensor(page, 'throw-then-grant');
    await startPractice(page, player);
    await waitForDebug(page, (s) => s.overlay === null && drone(s, 'drone-1').onScreen && drone(s, 'drone-1').state === 'alive', 'drone 1 on screen', 90_000);
    const chip = page.getByTestId('hud-motion');
    await expect(chip).toBeVisible({ timeout: 10_000 });
    await expect(chip).toContainText('TAP TO ENABLE');
    const before = (await debug(page))!;
    expect(before.practiceMotion).not.toBe('motion');
    const x0 = drone(before, 'drone-1').x;
    const y0 = drone(before, 'drone-1').y;

    await chip.click();
    const after = await waitForDebug(page, (s) => s.practiceMotion === 'motion', 'motion after the chip tap', 10_000);
    const perm = await page.evaluate(() => (window as unknown as FakeSensorWindow).__permActive);
    expect(perm).toEqual([true, true]);
    // No jump when the drones switch to the room frame.
    expect(Math.hypot(drone(after, 'drone-1').x - x0, drone(after, 'drone-1').y - y0)).toBeLessThan(30);
    await expect(chip).toBeHidden();
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});

test('practice drones: a person in view is still a dummy next to the drones', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('drones-person', 'solo_landscape', LANDSCAPE);
    const page = player.page;
    await installSensor(page, 'none');
    await startPractice(page, player);
    const s = await waitForDebug(
      page,
      (st) => st.targets.some((t) => /^DUMMY \d+$/.test(t.name)) && st.targets.some((t) => /^DRONE \d+$/.test(t.name)),
      'a person dummy and drones together',
      90_000,
    );
    const dummy = s.targets.find((t) => /^DUMMY/.test(t.name))!;
    expect(dummy).toMatchObject({ relation: 'dummy', health: 100 });
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});
