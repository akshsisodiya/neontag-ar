// Draws the squad stage: ground, shadows, rings and characters. layoutStage() of the web app says where everything is; the numbers of the
// parts are those of client/src/ui/lobby/lobby.css. The words above the heads are React Native texts (Stage.tsx).

import { PixelRatio } from 'react-native';
import { GROUND_FONT, type Ctx, type Drawn, type LobbyPictures } from '../../draw/lobbyPictures';
import { FIGURE_ASPECT, FIGURE_GROUND, TEAM_COLORS, TEAM_NAMES, type StageFigure, type StageLayout, type StagePlayer } from '../../logic';
import { color } from '../../theme/tokens';
import { GLIDE_MS, glide } from './glide';

const DROP_MS = 420;
const HOP_MS = 460;
const RING_SCAN = '#e2b866';
/** Height of the hop as a part of the figure: [time, up]. */
const HOP: ReadonlyArray<readonly [number, number]> = [[0, 0], [0.35, 0.05], [0.7, 0], [0.84, 0.012], [1, 0]];

interface Place {
  x: number;
  y: number;
  size: number;
}
interface Actor {
  from: Place;
  to: Place;
  /** Start of the way to `to`, and of the drop-in and the hop; -Infinity = long ago. */
  movedAt: number;
  cameAt: number;
  hopAt: number;
  shown: string;
  /** Kept while the next picture loads. */
  image: Drawn | null | undefined;
}

export class StagePainter {
  private readonly actors = new Map<string, Actor>();
  private layout: StageLayout | null = null;
  private screen = '';
  private players = new Map<string, StagePlayer>();
  /** The arena is drawn, or it will not come. */
  arena = false;
  /** Players whose figure is drawn (or cannot be): only then their name, ring and mark make sense. */
  readonly drawn = new Set<string>();

  constructor(private readonly pictures: LobbyPictures, private readonly still: () => boolean) {}

  /** @param screen its size: when the phone turns, everybody is at the new place at once. */
  set(players: readonly StagePlayer[], layout: StageLayout, screen: string, now: number): void {
    const first = this.layout === null;
    const turned = this.screen !== screen;
    this.screen = screen;
    this.layout = layout;
    this.players = new Map(players.map((p) => [p.id, p]));
    for (const f of layout.figures) {
      const to = { x: f.x, y: f.y, size: f.size };
      const a = this.actors.get(f.id);
      if (!a) {
        // Who is there when the lobby opens just stands there; who comes in later drops in.
        this.actors.set(f.id, { from: to, to, movedAt: -Infinity, cameAt: first || this.still() ? -Infinity : now, hopAt: -Infinity, shown: '', image: undefined });
      } else if (a.to.x !== to.x || a.to.y !== to.y || a.to.size !== to.size) {
        a.from = turned || this.still() ? to : place(a, now);
        a.to = to;
        a.movedAt = now;
      }
    }
    for (const id of this.actors.keys()) {
      if (this.players.has(id)) continue;
      this.actors.delete(id);
      this.drawn.delete(id);
    }
  }

  dispose(): void {
    this.pictures.letGo(this);
  }

  readonly paint = (ctx: Ctx, w: number, h: number, now: number): boolean => {
    const { layout, pictures } = this;
    let again = false;
    pictures.hold(this);
    const arena = pictures.arena(w, h, PixelRatio.get());
    this.arena = arena !== undefined;
    if (arena) ctx.drawImage(arena, 0, 0, w, h);
    if (!layout) return false;
    this.ground(ctx, layout);

    // First the pictures: a player's shadow and ring do not come before the figure.
    for (const f of layout.figures) {
      const p = this.players.get(f.id);
      const a = this.actors.get(f.id);
      if (!p || !a) continue;
      const image = pictures.figure(f.figure, f.size * PixelRatio.get(), p.offline, this);
      if (image === undefined) continue;
      const key = f.figure.picture;
      if (a.shown !== key) {
        // Thumbs up comes with a small hop.
        if (a.shown !== '' && f.figure.pose === 'ready' && !a.shown.endsWith('ready') && !this.still()) a.hopAt = now;
        // Who came in later drops in when the picture is there.
        if (a.shown === '' && a.cameAt !== -Infinity) a.cameAt = now;
        a.shown = key;
      }
      a.image = image;
      this.drawn.add(f.id);
    }
    const places = layout.figures.map((f) => {
      const a = this.actors.get(f.id) as Actor;
      if (now - a.movedAt < GLIDE_MS) again = true;
      return place(a, now);
    });
    layout.figures.forEach((f, i) => {
      const p = this.players.get(f.id);
      const a = this.actors.get(f.id);
      if (p && a && a.image !== undefined) this.feet(ctx, f, p, places[i], Math.min(1, Math.max(0, (now - a.cameAt - 120) / 300)));
    });
    layout.figures.forEach((f, i) => {
      const p = this.players.get(f.id);
      const a = this.actors.get(f.id);
      if (p && a && this.body(ctx, f, a, places[i], now)) again = true;
    });
    return again;
  };

  private ground(ctx: Ctx, layout: StageLayout): void {
    for (const t of layout.teams) {
      ctx.globalAlpha = 0.2;
      const ink = TEAM_COLORS[t.team];
      ctx.drawImage(this.pictures.spot(`team${t.team}`, [[0, ink], [1, `${ink}00`]]), t.x - t.width / 2, t.y - t.height / 2, t.width, t.height);
    }
    ctx.globalAlpha = 1;
    for (const t of layout.teams) {
      if (!t.word) continue;
      ctx.save();
      ctx.translate(t.word.x, t.word.y);
      ctx.scale(1, layout.small ? 0.8 : 0.7);
      ctx.font = GROUND_FONT(layout.small ? 13.5 : 23);
      ctx.letterSpacing = layout.small ? '0.3px' : '1.4px';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = TEAM_COLORS[t.team];
      ctx.fillText(TEAM_NAMES[t.team].toUpperCase(), 0, 0);
      ctx.restore();
    }
    for (const f of layout.free) {
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(200, 216, 224, 0.42)';
      ctx.setLineDash([4.5, 3]);
      oval(ctx, f.x, f.y, 59, 21);
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(214, 226, 232, 0.8)';
      ctx.beginPath();
      ctx.moveTo(f.x - 3.5, f.y);
      ctx.lineTo(f.x + 3.5, f.y);
      ctx.moveTo(f.x, f.y - 3.5);
      ctx.lineTo(f.x, f.y + 3.5);
      ctx.stroke();
    }
  }

  /** A soft shadow, a dark one right under each sole, and the rings. */
  private feet(ctx: Ctx, f: StageFigure, p: StagePlayer, { x, y, size: b }: Place, alpha: number): void {
    const { pictures } = this;
    const spot = (image: Drawn, cx: number, cy: number, w: number, h: number): void => ctx.drawImage(image, cx - w / 2, cy - h / 2, w, h);
    ctx.globalAlpha = alpha;
    spot(pictures.spot('shade', [[0, 'rgba(2, 3, 4, 0.62)'], [0.4, 'rgba(2, 3, 4, 0.4)'], [0.74, 'rgba(2, 3, 4, 0.12)'], [1, 'rgba(2, 3, 4, 0)']]), x, y + b * 0.047, b * 0.86, b * 0.27);
    const cy = y - b * 0.0045;
    spot(pictures.spot('under', [[0, 'rgba(0, 0, 0, 0.72)'], [1, 'rgba(0, 0, 0, 0)']]), x, cy, b * 0.38, b * 0.095);
    const sole = pictures.spot('sole', [[0, 'rgba(0, 0, 0, 0.95)'], [0.6, 'rgba(0, 0, 0, 0.6)'], [1, 'rgba(0, 0, 0, 0)']]);
    for (const side of [-1, 1]) spot(sole, x + side * b * 0.0646, cy, b * 0.213, b * 0.0836);
    if (f.ring) {
      const line = Math.max(1.5, b * 0.009);
      ctx.globalAlpha = alpha * 0.82;
      ctx.lineWidth = line;
      ctx.strokeStyle = f.ring === 'team' ? TEAM_COLORS[p.team ?? 0] : f.ring === 'scan' ? RING_SCAN : color.accent;
      if (p.offline) ctx.setLineDash([line * 2.5, line * 2]);
      oval(ctx, x, y + b * 0.003, b * 0.4 - line, b * 0.134 - line);
      ctx.setLineDash([]);
      if (p.me) {
        ctx.globalAlpha = alpha * 0.5;
        ctx.lineWidth = 1;
        oval(ctx, x, y + b * 0.003, b * 0.48 - 1, b * 0.164 - 1);
      }
    }
    ctx.globalAlpha = 1;
  }

  /** True: it moves. */
  private body(ctx: Ctx, f: StageFigure, a: Actor, { x, y, size: b }: Place, now: number): boolean {
    const drop = (now - a.cameAt) / DROP_MS;
    const hop = (now - a.hopAt) / HOP_MS;
    let up = 0;
    if (drop < 1) up = 34 * (1 - overshoot(drop));
    if (hop < 1) up += b * hopHeight(hop);
    ctx.save();
    if (drop < 1) ctx.globalAlpha = Math.max(0, Math.min(1, 1.6 * drop));
    ctx.translate(x, y - up);
    if (f.mirrored) ctx.scale(-1, 1);
    ctx.rotate((f.figure.lean * Math.PI) / 180);
    if (a.image) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(a.image, -b * (FIGURE_ASPECT / 2), -b * FIGURE_GROUND, b * FIGURE_ASPECT, b);
    } else if (a.image === null) dummy(ctx, b, f.figure.topColor);
    ctx.restore();
    return drop < 1 || hop < 1;
  }
}

/** Somebody whose picture cannot be read. */
function dummy(ctx: Ctx, b: number, top: string): void {
  ctx.fillStyle = '#59646b';
  ctx.fillRect(-0.075 * b, -0.2 * b, 0.06 * b, 0.2 * b);
  ctx.fillRect(0.015 * b, -0.2 * b, 0.06 * b, 0.2 * b);
  ctx.fillStyle = top;
  ctx.beginPath();
  ctx.ellipse(0, -0.28 * b, 0.13 * b, 0.13 * b, 0, 0, 2 * Math.PI);
  ctx.fill();
  ctx.fillStyle = '#aab3b8';
  ctx.beginPath();
  ctx.ellipse(0, -0.56 * b, 0.19 * b, 0.215 * b, 0, 0, 2 * Math.PI);
  ctx.fill();
}

function oval(ctx: Ctx, x: number, y: number, w: number, h: number): void {
  ctx.beginPath();
  ctx.ellipse(x, y, w / 2, h / 2, 0, 0, 2 * Math.PI);
  ctx.closePath();
  ctx.stroke();
}

function place(a: Actor, now: number): Place {
  const t = (now - a.movedAt) / GLIDE_MS;
  if (!(t < 1)) return a.to;
  const k = glide(Math.max(0, t));
  const at = (key: keyof Place): number => a.from[key] + (a.to[key] - a.from[key]) * k;
  return { x: at('x'), y: at('y'), size: at('size') };
}

/** From 0 to 1, a little too far in between. */
function overshoot(t: number): number {
  const u = Math.max(0, t) - 1;
  return 1 + u * u * (2.2 * u + 1.2);
}

function hopHeight(t: number): number {
  for (let i = 1; i < HOP.length; i++) {
    const [t0, h0] = HOP[i - 1];
    const [t1, h1] = HOP[i];
    if (t > t1) continue;
    const k = Math.max(0, (t - t0) / (t1 - t0));
    return h0 + (h1 - h0) * (h1 > h0 ? 1 - (1 - k) * (1 - k) : k * k);
  }
  return 0;
}
