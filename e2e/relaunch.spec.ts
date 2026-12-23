// Coming back to a room (#4, ADR-0039). A new page in the same browser context is a relaunched app: it shares
// localStorage but not sessionStorage.
import { expect, test, type Page } from '@playwright/test';
import { LANDSCAPE, closePlayers, createRoom, expectNoErrors, joinRoom, launchPlayer, lobbyNames, myPlayerId, route, waitRoute, type Player } from './helpers';

const connected = (page: Page): Promise<void> => page.locator('[data-testid=conn-status][data-state=open]').waitFor();

test('closing the app and opening it again keeps the player slot; a second window leaves a playing one alone', async () => {
  let host: Player | undefined;
  let guest: Player | undefined;
  try {
    host = await launchPlayer('host', 'solo_landscape', LANDSCAPE);
    guest = await launchPlayer('guest', 'solo_landscape', LANDSCAPE);
    const h = host.page;
    const code = await createRoom(host, 'Alice');
    await joinRoom(guest, 'Bob', code);
    const id = await myPlayerId(guest.page);
    const watch = (page: Page): void => void page.on('pageerror', (e) => guest!.errors.push(`pageerror: ${e.message}`));

    // ---- Relaunch: same slot, no second Bob -----------------------------------------------------------------------
    await guest.page.close();
    const offline = h.getByTestId('lobby-player').nth(1).getByText('Offline', { exact: true });
    await expect(offline).toBeVisible();
    const again = await guest.context.newPage();
    watch(again);
    await again.goto('/');
    await waitRoute(again, 'lobby');
    expect(await myPlayerId(again)).toBe(id);
    await expect.poll(() => lobbyNames(h)).toEqual(['Alice', 'Bob']);
    await expect(offline).toBeHidden();

    // ---- A reload is not mistaken for a second window ----------------------------------------------------------------
    await again.reload();
    await waitRoute(again, 'lobby');
    expect(await myPlayerId(again)).toBe(id);

    // ---- A second window while the first is in the room: starts at Home, takes nothing over ----------------------------
    const second = await guest.context.newPage();
    watch(second);
    await second.goto('/');
    await expect(second.getByText(`Room ${code} is still open in another window`)).toBeVisible();
    await connected(second);
    await expect(second.getByTestId('home-create')).toBeEnabled();
    expect(await route(second)).toBe('home');
    expect(await route(again)).toBe('lobby');
    // Reloading both at once (what an app update does) leaves the slot with the window that had it.
    for (let i = 0; i < 3; i++) {
      await Promise.all([second.reload(), again.reload()]);
      await waitRoute(again, 'lobby');
      expect(await route(second)).toBe('home');
    }
    // The same for a duplicated tab, which starts with a copy of sessionStorage.
    const copy = await again.evaluate(() => sessionStorage.getItem('neontag.session'));
    await second.evaluate((v) => sessionStorage.setItem('neontag.session', v!), copy);
    await second.reload();
    await expect(second.getByText(`Room ${code} is still open in another window`)).toBeVisible();
    expect(await route(again)).toBe('lobby');
    await second.close();

    // ---- Leaving is for good -------------------------------------------------------------------------------------------
    await again.getByTestId('lobby-leave').click();
    await waitRoute(again, 'home');
    await again.close();
    const fresh = await guest.context.newPage();
    watch(fresh);
    await fresh.goto('/');
    await connected(fresh);
    await expect(fresh.getByTestId('home-create')).toBeEnabled();
    expect(await route(fresh)).toBe('home');
    await expect.poll(() => lobbyNames(h)).toEqual(['Alice']);
    expectNoErrors([host, guest]);
  } finally {
    await closePlayers([host, guest]);
  }
});
