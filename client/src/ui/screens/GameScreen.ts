// Game screen (SPEC §3, §7.3): full-screen AR view with HUD. All gameplay logic lives in
// GameController; this file only adapts it to the app shell's Screen interface.

import { GameController } from '../../game/GameController';
import type { AppContext, Screen } from '../../types';
import '../game.css';

export function createGameScreen(ctx: AppContext, mode: 'online' | 'practice'): Screen {
  let controller: GameController | null = null;
  return {
    mount(root: HTMLElement): void {
      // A screen may be re-mounted by the router; never leave a previous controller running.
      controller?.unmount();
      controller = new GameController(ctx, mode);
      controller.mount(root);
    },
    unmount(): void {
      controller?.unmount();
      controller = null;
    },
    onBack(): void {
      controller?.handleBack();
    },
  };
}
