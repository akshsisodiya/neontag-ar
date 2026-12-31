// People, labels and HUD states for the tests of the match graphics.

import { uprightPose } from '../../../client/src/ar/test-helpers';
import { Viewport, buildBody, type BodyShapes, type HudRenderState, type RenderTarget, type TargetLabel } from '../../src/logic';

export const W = 844;
export const H = 390;

export function body(cx = 0.5, size = 1): BodyShapes {
  const viewport = new Viewport();
  viewport.configure({ screenW: W, screenH: H, videoW: 1280, videoH: 720, zoom: 1, mirror: false });
  const b = buildBody(uprightPose({ cx, shoulderY: 0.35, shoulderW: 0.12 * size, torsoH: 0.25 * size, thighH: 0.2 * size }), viewport);
  if (!b) throw new Error('no body');
  return b;
}

export const label = (part: Partial<TargetLabel> = {}): TargetLabel => ({
  playerId: 'p1',
  name: 'Anna',
  color: '#ff8800',
  relation: 'enemy',
  health: 80,
  maxHealth: 100,
  alive: true,
  protected: false,
  confidence: 0.9,
  respawnInMs: null,
  ...part,
});

export const target = (part: Partial<RenderTarget> = {}): RenderTarget => ({ trackId: 1, body: body(), alpha: 1, label: label(), aimed: false, ...part });

export const hudState = (part: Partial<HudRenderState> = {}): HudRenderState => ({
  crosshair: 'idle',
  weapon: 'rifle',
  zoom: 1,
  reloading: null,
  switching: null,
  lowHealth: 0,
  dead: false,
  protected: false,
  showSkeleton: false,
  showWeapon: true,
  leftHanded: false,
  ...part,
});
