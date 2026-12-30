// The pictures of the lobby on a pretended library: what stays in memory, and what happens after errors. How they look is checked with the
// pictures of preview/.

jest.mock('../src/draw/skiaPackage', () => jest.requireActual('./helpers/fakeSkia'));

import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { LobbyPictures } from '../src/draw/lobbyPictures';
import { SkiaGraphics } from '../src/draw/skiaCanvas';
import { StillCanvas } from '../src/draw/StillCanvas';
import { loadSkia } from '../src/draw/skia';
import { figureFor, type Figure } from '../src/logic';
import { Skia, fake } from './helpers/fakeSkia';

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
let pictures: LobbyPictures;
/** As the screen does it: asks once per frame until the picture is there. */
async function get(f: Figure, owner?: object): Promise<void> {
  for (let i = 0; i < 20; i++) {
    pictures.nextFrame();
    if (pictures.figure(f, 300, false, owner) !== undefined) return;
    await settle();
  }
  throw new Error(`${f.picture} does not come`);
}
const images = (): number => [...fake.alive].filter((n) => n.constructor.name === 'Image').length;

beforeEach(() => {
  fake.reset();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  pictures = new LobbyPictures(loadSkia());
});
afterEach(async () => {
  jest.useRealTimers();
  pictures.dispose();
  await settle();
  expect(fake.alive.size).toBe(0);
  jest.restoreAllMocks();
});

it('keeps the painted figure and frees the file it was made from', async () => {
  await get(figureFor(0, false, 'idle', null));
  expect(images()).toBe(1);
  await get(figureFor(3, true, 'idle', '#aa3322'));
  // The second figure and the grey top, which others use too.
  expect(images()).toBe(3);
});

it('never frees a figure that is on the stage; the phone wants memory: the rest goes', async () => {
  const stage = {};
  const mine = figureFor(1, true, 'idle', '#aa3322');
  pictures.hold(stage);
  await get(mine, stage);
  await get(figureFor(2, true, 'idle', '#aa3322'));
  pictures.trim();
  expect(images()).toBe(1);
  pictures.nextFrame();
  expect(pictures.figure(mine, 300)).toBeTruthy();
  // It is gone from the stage for two frames.
  pictures.hold(stage);
  pictures.hold(stage);
  pictures.trim();
  expect(images()).toBe(0);
});

it('a stage that cannot be drawn tries again, and then does without pictures', async () => {
  jest.useFakeTimers();
  const plain: boolean[] = [];
  const paint = jest.fn(() => {
    plain.push(pictures.plain);
    if (!pictures.plain) throw new Error('lost the picture');
    return false;
  });
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    tree = renderer.create(<StillCanvas pictures={pictures} paint={paint} testID="still" />);
  });
  const view = tree?.root.findAll((n) => n.props.testID === 'still' && n.props.onLayout)[0];
  await act(async () => {
    (view?.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { x: 0, y: 0, width: 800, height: 360 } } });
    jest.advanceTimersByTime(100);
  });
  expect(plain).toEqual([false]);
  await act(async () => jest.advanceTimersByTime(20_000));
  expect(plain[plain.length - 1]).toBe(true);
  expect(plain.length).toBeLessThan(8);
  expect(pictures.figure(figureFor(0, false, 'idle', null), 300)).toBeNull();
  await act(async () => tree?.unmount());
});

it('a picture that is freed in the middle of a frame is drawn before it goes', async () => {
  const g = new SkiaGraphics(loadSkia());
  const data = await Skia.Data.fromURI(require.resolve('../../client/src/assets/gfx/fx.ring.webp'));
  const picture = g.decode(data as never);
  data.dispose();
  const canvas = g.createCanvas(100, 100);
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  ctx.drawImage(picture as never, 0, 0, 10, 10);
  ctx.drawImage(picture as never, 20, 0, 10, 10);
  picture.close();
  expect(() => ctx.fillRect(0, 0, 5, 5)).not.toThrow();
  g.dispose();
});
