// The pictures that `npm run preview:shots` makes. A new scene: one more entry here.

import type { Phone, RoomOptions } from './phone';
import type { WeaponId } from '../src/logic';

export interface Scene {
  name: string;
  /** Pictures of the web app to compare with (docs/screenshots): name of the shot → file. '' is the shot without a name. */
  web?: Record<string, string>;
  /** Names in other scripts: phones have fonts for them, the page needs some of this computer (see shots.mjs). */
  scripts?: boolean;
  /** Default: all of SIZES in shots.mjs. */
  sizes?: string[];
  run(p: Phone): Promise<void>;
}

const lobby = (name: string, options: RoomOptions, web?: string): Scene => ({
  name: `lobby-${name}`,
  web: web ? { '': web } : undefined,
  async run(p) {
    await p.start({ motionRefused: false });
    await p.room(options);
    await p.shot();
  },
});

const MIXED: RoomOptions['others'] = [{}, { ready: false }, { scanned: false, ready: false }, { offline: true }, {}, { scanned: false }, {}];

/** Milliseconds after the shot. */
const FIRE_MOMENTS = [0, 17, 33, 50, 66, 100, 150, 250, 400];
/** How often SWITCH has to be pressed from the weapon of the start. */
const WEAPONS: Record<WeaponId, number> = { blaster: 0, rifle: 1, rail: 2 };

const fire = (weapon: WeaponId): Scene => ({
  name: `fire-${weapon}`,
  web: weapon === 'blaster' ? { '066': 'game-host-hit.png' } : undefined,
  async run(p) {
    await p.start();
    await p.match();
    for (let i = 0; i < WEAPONS[weapon]; i++) {
      p.tap('hud-switch');
      await p.wait(600);
    }
    await p.shot('before');
    p.fire();
    let at = 0;
    for (const t of FIRE_MOMENTS) {
      if (t > at) await p.wait(t - at);
      at = t;
      await p.shot(String(t).padStart(3, '0'));
    }
  },
});

/** Bob shoots until this phone's player is out. */
async function die(p: Phone): Promise<void> {
  for (let i = 0; i < 10; i++) {
    p.bots[0].shoot(p.id, 'rifle', 'head');
    await p.wait(170);
  }
}
/** Shoots with the rifle until Bob is out; ends right after the last hit. */
async function killBob(p: Phone): Promise<void> {
  p.tap('hud-switch');
  await p.wait(600);
  p.finger('hud-fire', true);
  for (let i = 0; i < 200 && p.bots[0].room?.players.find((q) => q.id === p.bots[0].id)?.alive !== false; i++) await p.wait(17);
  p.finger('hud-fire', false);
}

export const SCENES: Scene[] = [
  {
    name: 'home',
    web: { '': 'home.png' },
    async run(p) {
      await p.start({ name: '' });
      await p.shot('empty');
      await p.type('home-name', 'Alice');
      await p.shot();
      await p.type('home-code', 'Y5W');
      await p.shot('code');
      await p.press('home-howto');
      p.scrollToEnd();
      await p.shot('howto');
    },
  },
  {
    name: 'settings',
    async run(p) {
      await p.start();
      await p.press('home-settings');
      await p.shot();
      p.scrollToEnd();
      await p.shot('end');
      await p.press('settings-advanced');
      await p.press('settings-report');
      p.scrollToEnd();
      await p.shot('advanced');
    },
  },
  lobby('host-1', { players: 1 }),
  lobby('host-2', { players: 2, scanned: false, others: [{}] }, 'lobby-host.png'),
  lobby('host-4', { players: 4, others: MIXED }, 'lobby-stage-4.png'),
  lobby('host-8', { players: 8, others: MIXED }, 'lobby-stage-8.png'),
  lobby('host-teams-8', { players: 8, settings: { mode: 'teams' }, others: MIXED }, 'lobby-stage-teams.png'),
  lobby('host-teams-2', { players: 2, settings: { mode: 'teams' }, scanned: false }),
  lobby('guest-2', { players: 2, host: false, scanned: false }, 'lobby-guest.png'),
  lobby('guest-4', { players: 4, host: false, settings: { place: 'private' }, others: MIXED }),
  lobby('guest-8', { players: 8, host: false, others: MIXED }),
  lobby('host-3', { players: 3, others: [{}, { scanned: false }] }),
  lobby('five', { players: 5, scanned: false, settings: { place: 'public' }, others: [{ scanned: false }, { scanned: false, name: 'Maximilian' }, { scanned: false, ready: false }, { scanned: false }] }),
  lobby('six', { players: 6, others: MIXED }),
  // The longest names, with every word that a label can have.
  lobby('long-names', {
    players: 8,
    others: ['Maximilian Weber', 'Wolfgang-Amadeus', 'WWWWWWWWWWWWWWWW', 'Anna-Lena Müller', 'Christopher Mill', 'iiiiiiiiiiiiiiii', 'Bartholomew King'].map((name, i) => ({ name, scanned: i % 2 === 1, ready: i !== 3, offline: i === 5 })),
  }),
  {
    // Slow storage: the lobby waits and then comes as one picture.
    name: 'lobby-slow',
    sizes: ['844x390'],
    async run(p) {
      const { fetch } = window;
      let arrive = (): void => undefined;
      const later = new Promise<void>((go) => {
        arrive = go;
      });
      window.fetch = async (...args) => {
        if (/lobby-/.test(String(args[0]))) await later;
        return fetch(...args);
      };
      await p.start();
      void p.room({ players: 4, others: MIXED });
      await p.wait(1500);
      await p.shot('waiting');
      await p.wait(5500);
      await p.shot('overdue');
      arrive();
      await p.shot('arrived');
      for (const t of ['100', '200', '700']) {
        await p.wait(t === '700' ? 500 : 100);
        await p.shot(t);
      }
    },
  },
  {
    // The match waits for the first pictures of the gun and the shots.
    name: 'match-slow',
    sizes: ['844x390'],
    async run(p) {
      const { fetch } = window;
      window.fetch = (...args) => (/\/gfx\//.test(String(args[0])) ? new Promise(() => undefined) : fetch(...args));
      await p.start();
      await p.room({ settings: { place: 'private' } });
      p.startMatch();
      await p.wait(600);
      await p.shot('waiting');
      await p.wait(6000);
      await p.shot('late');
    },
  },
  {
    name: 'lobby-notch',
    async run(p) {
      p.device.insets = { top: 0, bottom: 21, left: 47, right: 47 };
      await p.start();
      await p.room({ players: 8, others: MIXED });
      await p.shot('8');
      await p.press('lobby-settings-edit');
      await p.shot('settings');
    },
  },
  {
    name: 'lobby-sheets',
    web: { invite: 'lobby-invite.png', look: 'lobby-character.png' },
    async run(p) {
      await p.start({ motionRefused: false });
      await p.room({ players: 6, others: MIXED, settings: { place: 'public' } });
      const sheet = async (button: string, id: string, name: string): Promise<void> => {
        await p.press(button);
        await p.shot(name);
        await p.press(`${id}-close`);
      };
      await sheet('lobby-invite', 'lobby-invite-sheet', 'invite');
      await sheet('lobby-motion', 'lobby-motion-sheet', 'motion');
      await sheet('lobby-settings-edit', 'lobby-settings', 'settings');
      const players = document.querySelectorAll<HTMLElement>('[data-testid="lobby-player"]');
      players[0].click();
      await p.wait(500);
      await p.shot('look');
      await p.press('lobby-look-sheet-close');
      for (const [i, name] of [[1, 'player'], [3, 'unscanned']] as const) {
        document.querySelectorAll<HTMLElement>('[data-testid="lobby-player"]')[i].click();
        await p.wait(400);
        await p.shot(name);
        await p.press('lobby-player-sheet-close');
      }
    },
  },
  {
    name: 'lobby-rules',
    async run(p) {
      await p.start();
      await p.room({ players: 3, host: false, settings: { place: 'public' } });
      await p.press('lobby-ready');
      await p.press('dialog-ok');
      await p.wait(700);
      await p.shot('ready');
      await p.press('lobby-settings-edit');
      await p.shot();
    },
  },
  {
    name: 'dialog',
    async run(p) {
      await p.start();
      await p.room({ settings: { place: 'public' } });
      p.startMatch();
      await p.wait(200);
      await p.shot();
    },
  },
  {
    name: 'scan',
    web: { result: 'scan-upright-result.png' },
    async run(p) {
      p.device.photo = 'empty_room';
      await p.start();
      await p.press('home-scan', 600);
      await p.shot('nobody');
      p.device.photo = 'solo_landscape';
      await p.wait(350);
      await p.shot('front');
      await p.wait(600);
      await p.shot('turn');
      for (const side of ['side', 'back', 'other_side'] as const) {
        p.device.turned = side;
        await p.wait(350);
        await p.shot(side);
        await p.wait(500);
      }
      await p.shot('result');
    },
  },
  {
    name: 'scan-early',
    async run(p) {
      p.device.insets = { top: 0, bottom: 21, left: 47, right: 47 };
      await p.start();
      await p.press('home-scan', 900);
      await p.shot('offer');
      p.device.photo = 'duo_landscape';
      await p.wait(600);
      await p.shot('two');
      await p.press('scan-finish');
      await p.shot();
      await p.press('scan-save');
      await p.shot('home');
    },
  },
  {
    // Upright: only the layout. The app itself is locked to landscape.
    name: 'scan-upright',
    sizes: ['390x844', '320x568'],
    async run(p) {
      p.device.photo = 'empty_room';
      await p.start();
      await p.press('home-scan', 600);
      await p.shot('nobody');
      p.device.photo = 'solo_landscape';
      await p.wait(900);
      await p.shot('turn');
      await p.press('scan-finish');
      await p.shot('result');
    },
  },
  lobby('look-alike', { players: 4, others: [{ outfit: 1 }, { outfit: 5 }, { outfit: 5 }] }),
  lobby('look-alike-8', { players: 8, older: true, others: [{ name: 'Wolfgang-Amadeus', outfit: 2 }, { name: 'Maximilian Weber', outfit: 2 }, {}, {}, {}, {}, {}] }),
  lobby('look-alike-teams', { players: 6, settings: { mode: 'teams' }, others: [{ outfit: 1 }, {}, {}, { outfit: 1 }, {}] }),
  {
    name: 'look-alike-player',
    async run(p) {
      await p.start();
      await p.room({ players: 3, others: [{ outfit: 1 }, {}] });
      document.querySelectorAll<HTMLElement>('[data-testid="lobby-player"]')[1].click();
      await p.wait(400);
      await p.shot();
    },
  },
  {
    name: 'archeck',
    async run(p) {
      p.device.photo = 'duo_landscape';
      await p.start();
      await p.press('home-settings');
      await p.press('settings-advanced');
      await p.press('settings-archeck', 1500);
      await p.shot();
    },
  },
  {
    name: 'countdown',
    web: { '3': 'public-countdown-568x320.png' },
    async run(p) {
      await p.start();
      await p.room({ settings: { place: 'private' } });
      p.startMatch();
      await p.wait(600);
      await p.shot('3');
      await p.wait(2650);
      await p.shot('go');
    },
  },
  {
    name: 'aim',
    web: { '': 'game-host-aim.png' },
    async run(p) {
      await p.start();
      await p.match();
      await p.shot();
    },
  },
  {
    name: 'aim-teams',
    async run(p) {
      p.device.photo = 'duo_landscape';
      await p.start();
      await p.match({ players: 4, settings: { mode: 'teams', durationSec: 600 } });
      await p.shot();
    },
  },
  {
    name: 'aim-names',
    scripts: true,
    async run(p) {
      p.device.photo = 'duo_landscape';
      await p.start();
      await p.match({ players: 3, scanned: false, others: [{ name: 'Wolfgang-Amadeus' }, { name: '小林 सारा', outfit: 1 }] });
      await p.shot();
    },
  },
  {
    name: 'aim-left-handed',
    async run(p) {
      await p.start({ leftHanded: true });
      await p.match();
      await p.shot();
    },
  },
  {
    name: 'aim-notch',
    sizes: ['844x390'],
    async run(p) {
      p.device.insets = { top: 0, bottom: 21, left: 47, right: 47 };
      await p.start();
      await p.match();
      await p.shot();
    },
  },
  {
    // Nobody has a scan: WHO?, the list of the others, and the name picked from it.
    name: 'who-list',
    async run(p) {
      await p.start({ motionRefused: true });
      await p.match({ players: 4, scanned: false, others: [{ scanned: false }, { scanned: false, name: 'Maximilian Weber' }, { scanned: false }] });
      await p.shot('button');
      p.tap('hud-who');
      await p.wait(500);
      await p.shot();
      p.tap('hud-who-close');
    },
  },
  {
    name: 'who-list-8',
    async run(p) {
      await p.start({ motionRefused: true });
      await p.match({ players: 8, scanned: false, others: MIXED.map(() => ({ scanned: false })) });
      p.tap('hud-who');
      await p.wait(500);
      await p.shot();
    },
  },
  {
    name: 'who-left-handed',
    async run(p) {
      await p.start({ motionRefused: true, leftHanded: true, testerReport: true });
      await p.match({ players: 5, scanned: false, others: MIXED.map(() => ({ scanned: false })) });
      await p.shot('button');
      p.tap('hud-who');
      await p.wait(500);
      await p.shot();
    },
  },
  {
    // One opponent without a scan: a guess, then no name, then named with one tap.
    name: 'guess',
    async run(p) {
      await p.start({ testerReport: true });
      await p.match({ others: [{ scanned: false }] });
      await p.shot();
      p.tap('hud-who');
      await p.wait(600);
      await p.shot('not');
    },
  },
  {
    name: 'hint',
    async run(p) {
      p.device.photo = 'empty_room';
      await p.start({ testerReport: true });
      await p.match();
      for (let i = 0; i < 6; i++) {
        p.fire();
        await p.wait(450);
      }
      await p.shot();
    },
  },
  {
    name: 'old-scan',
    async run(p) {
      await p.start();
      p.oldScan();
      await p.room({ scanned: false, others: [{}] });
      await p.shot();
      await p.press('dialog-cancel');
      await p.press('back');
      await p.shot('lobby');
    },
  },
  fire('blaster'),
  fire('rifle'),
  fire('rail'),
  {
    name: 'kill',
    web: { '': 'game-host-kill.png' },
    async run(p) {
      await p.start();
      await p.match();
      await killBob(p);
      await p.wait(60);
      await p.shot();
      await p.wait(240);
      await p.shot('300');
      await p.wait(700);
      await p.shot('1000');
    },
  },
  {
    name: 'hurt',
    web: { '': 'game-guest-hurt.png' },
    async run(p) {
      await p.start();
      await p.match();
      for (let i = 0; i < 4; i++) {
        p.bots[0].shoot(p.id, 'blaster');
        await p.wait(i < 3 ? 400 : 60);
      }
      await p.shot();
      await p.wait(1500);
      await p.shot('after');
    },
  },
  {
    name: 'dead',
    web: { '': 'game-guest-dead.png' },
    async run(p) {
      await p.start();
      await p.match();
      await die(p);
      await p.wait(400);
      await p.shot();
    },
  },
  {
    name: 'scope',
    async run(p) {
      await p.start();
      await p.match();
      p.tap('hud-switch');
      await p.wait(600);
      p.tap('hud-switch');
      await p.wait(600);
      p.tap('hud-scope');
      await p.wait(600);
      await p.shot();
      p.fire();
      await p.wait(50);
      await p.shot('fire');
    },
  },
  {
    name: 'reload',
    async run(p) {
      await p.start();
      await p.match();
      p.fire();
      await p.wait(500);
      p.tap('hud-reload');
      await p.wait(200);
      await p.shot('200');
      await p.wait(300);
      await p.shot();
      await p.wait(500);
      await p.shot('1000');
    },
  },
  {
    name: 'switch',
    async run(p) {
      await p.start();
      await p.match();
      p.tap('hud-switch');
      for (const t of [100, 200, 300]) {
        await p.wait(100);
        await p.shot(String(t));
      }
    },
  },
  {
    // Every weapon with a reload, shields, texts in several scripts.
    name: 'drawing-test',
    scripts: true,
    async run(p) {
      await p.start();
      await p.press('home-settings');
      await p.press('settings-advanced');
      await p.press('settings-archeck', 1500);
      await p.press('ar-drawing-toggle', 0);
      let at = 0;
      for (const t of [900, 2500, 4400, 7300, 10_450]) {
        await p.wait(t - at);
        at = t;
        await p.shot(String(t));
      }
    },
  },
  {
    // Files that are not in the app: plain marks, and the reason in the settings.
    name: 'no-pictures',
    async run(p) {
      const { fetch } = window;
      window.fetch = (...args) => (/blaster|fx\./.test(String(args[0])) ? Promise.reject(new Error('no such file')) : fetch(...args));
      await p.start();
      await p.press('home-settings', 9000);
      p.scrollToEnd();
      await p.shot('settings');
      await p.press('back', 500);
      await p.match();
      await p.shot();
      p.fire();
      await p.wait(50);
      await p.shot('fire');
    },
  },
  {
    name: 'menu',
    async run(p) {
      await p.start();
      await p.match();
      p.tap('hud-menu');
      await p.wait(400);
      await p.shot();
    },
  },
  {
    name: 'offline',
    async run(p) {
      await p.start();
      await p.match();
      p.net.drop();
      await p.wait(1500);
      await p.shot();
    },
  },
  {
    name: 'results',
    web: { '': 'results.png' },
    async run(p) {
      await p.start();
      await p.match({ players: 4 });
      await killBob(p);
      for (let i = 0; i < 3; i++) p.bots[1].shoot(p.id, 'blaster');
      await p.wait(500);
      p.net.sockets.forEach((s) => s.send(JSON.stringify({ t: 'end' })));
      await p.wait(4000);
      await p.shot();
      p.scrollToEnd();
      await p.shot('end');
    },
  },
  {
    name: 'results-teams',
    async run(p) {
      p.device.insets = { top: 0, bottom: 21, left: 47, right: 47 };
      await p.start();
      await p.match({ players: 8, host: false, settings: { mode: 'teams', bonuses: true } });
      for (const bot of p.bots) bot.shoot(p.id, 'rifle');
      await die(p);
      await p.wait(300);
      p.bots[0].send({ t: 'end' });
      await p.wait(4000);
      await p.shot();
      p.scrollToEnd();
      await p.shot('end');
    },
  },
  {
    name: 'results-last',
    async run(p) {
      await p.start();
      await p.match({ players: 3, settings: { killLimit: 5, durationSec: 120 } });
      await p.wait(118_000);
      await p.shot('after');
      await p.press('results-lobby');
      await p.shot('lobby');
      await p.press('lobby-results');
      await p.shot();
    },
  },
  {
    name: 'camera-off',
    async run(p) {
      p.vision.permission = 'denied';
      p.vision.answer = 'blocked';
      await p.start();
      await p.press('home-scan', 600);
      await p.shot('scan');
      await p.press('back');
      await p.press('home-practice', 600);
      await p.shot('practice');
      await p.press('back');
      await p.match();
      await p.shot('match');
    },
  },
  {
    name: 'leave',
    async run(p) {
      await p.start();
      await p.match();
      p.tap('hud-menu');
      await p.wait(400);
      await p.press('menu-leave');
      await p.shot();
    },
  },
  {
    name: 'practice',
    web: { '': 'practice-drones.png', bonus: 'practice-bonus-cache.png' },
    async run(p) {
      p.device.photo = 'empty_room';
      p.motion.steady = { x: 0.5, y: -0.5, z: 0.5, w: 0.5 };
      await p.start();
      await p.press('home-practice', 3500);
      await p.shot();
      p.fire();
      await p.wait(50);
      await p.shot('fire');
      await p.wait(4500);
      await p.shot('bonus');
      for (let i = 0; i < 4; i++) {
        p.fire();
        await p.wait(350);
      }
      await p.shot('drone-hit');
    },
  },
];
