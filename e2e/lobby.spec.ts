// The squad stage of the lobby (ADR-0056) with a full room: one real browser, the other players are plain sockets. Characters, thumbs up,
// scan, offline, teams, one player's sheet, removing somebody, the character picker, the invite sheet and the motion question.
import { expect, test } from '@playwright/test';
import { WebSocket } from 'ws';
import { DESCRIPTOR_LENGTH, PROTOCOL_VERSION } from '../shared/constants';
import type { ClientMessage, ServerMessage } from '../shared/protocol';
import { BASE_URL, LANDSCAPE, SMALL_LANDSCAPE, checkLobby, closePlayers, closeSheet, createRoom, expectNoErrors, launchPlayer, screenshot, waitRoute, type Player } from './helpers';

interface Bot {
  id: string;
  send(m: ClientMessage): void;
  /** Hears `left`. */
  gone: Promise<string>;
  drop(): void;
}

function bot(name: string, code: string): Promise<Bot> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${BASE_URL.replace('http', 'ws')}/ws`);
    let left: (reason: string) => void = () => undefined;
    const gone = new Promise<string>((r) => (left = r));
    const send = (m: ClientMessage): void => ws.send(JSON.stringify(m));
    ws.on('error', reject);
    ws.on('open', () => send({ t: 'join', v: PROTOCOL_VERSION, code, name }));
    ws.on('message', (data) => {
      const m = JSON.parse(String(data)) as ServerMessage;
      if (m.t === 'welcome') resolve({ id: m.playerId, send, gone, drop: () => ws.terminate() });
      if (m.t === 'left') left(m.reason);
      if (m.t === 'error') reject(new Error(m.message));
    });
  });
}

const signature = Array.from({ length: DESCRIPTOR_LENGTH }, (_, i) => (i % 7) / 7);
const OTHERS = [
  { name: 'Bob', top: '#a63d30', ready: true },
  { name: 'Chris', top: '#3f6f5b', ready: true, tap: true },
  { name: 'Dana', top: null, ready: false },
  { name: 'Eli', top: '#555555', ready: false },
  { name: 'Farah', top: '#d9d4cb', ready: true },
  { name: 'Gita', top: '#2c4560', ready: false },
  { name: 'Maximilian Weber', top: null, ready: true, tap: true },
] as const;

test('lobby stage: a full room, characters, teams, one player, invite; the motion question before Start', async () => {
  let host: Player | undefined;
  const bots: Bot[] = [];
  try {
    host = await launchPlayer('host', 'empty_room', LANDSCAPE, { reducedMotion: 'reduce' });
    const h = host.page;
    // A phone that asks before it shares its movement (iPhone), and then delivers.
    await h.addInitScript(() => {
      const w = window as unknown as { __asked: number };
      w.__asked = 0;
      const ask = async (): Promise<string> => {
        w.__asked++;
        return 'granted';
      };
      for (const type of [window.DeviceMotionEvent, window.DeviceOrientationEvent]) Object.defineProperty(type, 'requestPermission', { value: ask, configurable: true });
    });
    const code = await createRoom(host, 'Alice');

    // ---- Alone: the QR code stands beside you, Start waits ------------------------------------------------------------
    await expect(h.getByTestId('lobby-qr')).toBeVisible();
    await expect(h.getByTestId('lobby-start')).toContainText('Waiting for 1 more player');
    await expect(h.getByRole('button', { name: 'Alice, you, host, scan needed. Change your character' })).toBeVisible();
    await expect(h.getByRole('button', { name: 'Free place. Invite a player' })).toHaveCount(2);

    // ---- Everybody comes --------------------------------------------------------------------------------------------
    for (const o of OTHERS) {
      const b = await bot(o.name, code);
      if (o.top) b.send({ t: 'signature', signature, swatch: o.top });
      b.send({ t: 'ready', ready: o.ready, motion: !('tap' in o) });
      bots.push(b);
      if (bots.length === 3) {
        await expect(h.getByTestId('lobby-count')).toHaveText('4/8');
        await h.waitForTimeout(500);
        await checkLobby(h, LANDSCAPE);
        await screenshot(h, 'lobby-stage-4.png');
      }
    }
    bots[3].drop();
    const player = (i: number) => h.getByTestId('lobby-player').nth(i);
    await expect(h.getByTestId('lobby-player')).toHaveCount(8);
    await expect(h.getByTestId('lobby-qr')).toBeHidden(); // now in the invite sheet
    await expect(h.getByTestId('lobby-start')).toContainText('4 of 7 ready · 3 need a scan');
    await expect(player(4)).toContainText('Offline');
    await expect(player(2)).toContainText('Ready');
    await expect(player(2)).toContainText('Confirm by tap');
    await expect(h.getByRole('button', { name: 'Dana, not ready, scan needed. Details' })).toBeVisible();
    // Everybody has another character, grey without a scan, and the right one gets its top in the scanned colour.
    const pictures = await h.locator('.lob-player .lob-fig__pose.is-on img').evaluateAll((all) => all.map((i) => (i as HTMLImageElement).src.replace(/^.*\/(lobby-\w+-\w+)-.*$/, '$1')));
    expect(pictures).toEqual(['lobby-grey-idle', 'lobby-1-ready', 'lobby-2-ready', 'lobby-grey-idle', 'lobby-4-idle', 'lobby-5-ready', 'lobby-6-idle', 'lobby-grey-ready']);
    expect(await player(1).locator('.lob-fig').evaluate((el) => (el as HTMLElement).style.getPropertyValue('--top'))).toBe('#a63d30');
    // The keyboard goes through the players in join order.
    await player(1).locator('button').focus();
    await h.keyboard.press('Tab');
    await expect(player(2).locator('button')).toBeFocused();
    await player(2).locator('button').blur();

    for (const [size, suffix] of [[LANDSCAPE, ''], [SMALL_LANDSCAPE, '-568x320']] as const) {
      await h.setViewportSize(size);
      await h.waitForTimeout(500);
      await checkLobby(h, size);
      await screenshot(h, `lobby-stage-8${suffix}.png`);
    }
    await h.setViewportSize(LANDSCAPE);

    // ---- Own character ----------------------------------------------------------------------------------------------
    await player(0).locator('button').click();
    await h.getByRole('radio', { name: 'Afro' }).click();
    await expect(h.getByRole('radio', { name: 'Afro' })).toHaveAttribute('aria-checked', 'true');
    await h.keyboard.press('ArrowRight');
    await expect(h.getByRole('radio', { name: 'Top knot, beard' })).toBeFocused();
    await expect(h.getByRole('radio', { name: 'Top knot, beard' })).toHaveAttribute('aria-checked', 'true');
    await h.waitForTimeout(400);
    await screenshot(h, 'lobby-character.png');
    await closeSheet(h);
    expect(await h.evaluate(() => (JSON.parse(localStorage.getItem('neontag.settings') ?? '{}') as { look?: number }).look)).toBe(9);

    // ---- One player: what the words mean, and remove ------------------------------------------------------------------
    await player(7).locator('button').click();
    const sheet = h.getByTestId('lobby-player-sheet');
    await expect(sheet).toContainText('Scan needed.');
    await expect(sheet).toContainText('Confirm by tap.');
    await h.getByRole('button', { name: 'Remove Maximilian Weber from the room' }).click();
    await h.getByRole('button', { name: 'Tap again to remove Maximilian Weber from the room' }).click();
    expect(await bots[6].gone).toBe('kicked');
    await expect(h.getByTestId('lobby-count')).toHaveText('7/8');
    await expect(sheet).toHaveCount(0);

    // ---- Invite: large QR code, code, link --------------------------------------------------------------------------------
    await h.getByTestId('lobby-invite').click();
    await expect(h.getByTestId('lobby-invite-sheet').getByRole('img', { name: `QR code to join room ${code}` })).toBeVisible();
    await expect(h.getByTestId('lobby-invite-code')).toContainText(code);
    await h.waitForTimeout(400);
    await screenshot(h, 'lobby-invite.png');
    await closeSheet(h);

    // ---- Teams: two groups ------------------------------------------------------------------------------------------------
    await h.getByTestId('lobby-settings-edit').click();
    await h.getByTestId('lobby-setting-mode').getByRole('radio', { name: 'Teams' }).click();
    await closeSheet(h);
    const team = h.getByTestId('lobby-team');
    await expect(team).toBeVisible();
    await team.getByRole('button', { name: 'Blue' }).click();
    await expect(team.getByRole('button', { name: 'Blue' })).toHaveAttribute('aria-pressed', 'true');
    await expect(h.getByRole('button', { name: /^Alice, you, host, Blue team/ })).toBeVisible();
    for (const [size, suffix] of [[SMALL_LANDSCAPE, '-568x320'], [LANDSCAPE, '']] as const) {
      await h.setViewportSize(size);
      await h.waitForTimeout(500);
      await checkLobby(h, size);
      await screenshot(h, `lobby-stage-teams${suffix}.png`);
    }

    // ---- Start explains motion access before the phone asks ---------------------------------------------------------------
    await expect(h.getByTestId('lobby-motion')).toContainText('Not asked yet');
    await h.getByTestId('lobby-start').click();
    await expect(h.getByTestId('lobby-motion-question')).toContainText('never stored');
    expect(await h.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(0);
    await h.getByTestId('lobby-motion-yes').click();
    await waitRoute(h, 'game');
    expect(await h.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBeGreaterThan(0);
    expectNoErrors([host]);
  } finally {
    for (const b of bots) b.drop();
    await closePlayers([host]);
  }
});
