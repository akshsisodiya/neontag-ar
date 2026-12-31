import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('../src/draw/skiaPackage', () => jest.requireActual('./helpers/fakeSkia'));

import { FrameStats } from '../src/draw/frameStats';
import { GameCanvas, type Painter } from '../src/draw/GameCanvas';
import * as skia from '../src/draw/skia';
import { matchGraphics, resetMatchGraphics } from '../src/draw/matchGraphics';
import { TEST_NAMES, createTestLoad } from '../src/draw/testLoad';
import { Skia, fake } from './helpers/fakeSkia';

describe('FrameStats', () => {
  it('gives rate, recording time and the longest gap since the last call', () => {
    const s = new FrameStats();
    expect(s.take()).toBeNull();
    s.add(0, 100);
    expect(s.take()).toBeNull();
    s.add(10, 1);
    s.add(40, 3);
    expect(s.take()).toEqual({ fps: 50, recordMs: 2, worstGapMs: 30 });
    // The gap over the call belongs to the next summary.
    s.add(60, 4);
    expect(s.take()).toEqual({ fps: 50, recordMs: 4, worstGapMs: 20 });
    expect(s.take()).toBeNull();
    // Switched off for a while and on again.
    s.reset();
    s.add(9000, 1);
    s.add(9020, 1);
    expect(s.take()).toEqual({ fps: 50, recordMs: 1, worstGapMs: 20 });
  });
});

describe('GameCanvas', () => {
  let tree: ReactTestRenderer;
  let frames: Array<() => void>;
  const frame = (): void => {
    const due = frames;
    frames = [];
    for (const f of due) f();
  };
  const show = async (props: Parameters<typeof GameCanvas.type>[0], w = 844, h = 390): Promise<void> => {
    await act(async () => {
      tree = renderer.create(<GameCanvas {...props} testID="canvas" />);
    });
    const onLayout = tree.root.findAll((n) => n.props.testID === 'canvas' && n.props.onLayout)[0].props.onLayout as (e: unknown) => void;
    onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: w, height: h } } });
  };

  beforeEach(() => {
    fake.reset();
    frames = [];
    const ids = new Map<number, () => void>();
    let next = 1;
    jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      const run = (): void => cb(0);
      ids.set(next, run);
      frames.push(run);
      return next++;
    });
    jest.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((id) => {
      frames = frames.filter((f) => f !== ids.get(id as number));
    });
  });
  afterEach(() => {
    resetMatchGraphics();
    jest.restoreAllMocks();
  });

  it('shows one new picture per frame without rendering React again, and frees everything', async () => {
    const stats = new FrameStats();
    await show({ createPainter: createTestLoad, stats });
    const before = tree.toJSON();
    for (let i = 0; i < 101; i++) frame();
    expect(fake.shown).toHaveLength(101);
    expect(new Set(fake.shown.map((s) => s.view)).size).toBe(1);
    expect(tree.toJSON()).toEqual(before);
    expect(stats.take()).not.toBeNull();

    await act(async () => tree.unmount());
    expect(frames).toHaveLength(0);
    resetMatchGraphics();
    expect(fake.alive.size).toBe(0);
  });

  it('draws the whole test: every name in its script, and the pictures of the gun', async () => {
    await show({ createPainter: createTestLoad });
    await act(async () => matchGraphics(skia.loadSkia()).load());
    // One picture sheet is prepared per frame.
    for (let i = 0; i < 40; i++) frame();
    const { commands } = fake.shown[fake.shown.length - 1];
    for (const name of TEST_NAMES) expect(commands.some((c) => c.startsWith('text ') && c.slice(5, 9) === name.toUpperCase().slice(0, 4))).toBe(true);
    expect(commands.filter((c) => c === 'atlas').length).toBeGreaterThan(3);
    await act(async () => tree.unmount());
  });

  it('waits for its size', async () => {
    await show({ createPainter: createTestLoad }, 0, 0);
    frame();
    expect(fake.shown).toHaveLength(0);
    expect(frames).toHaveLength(1);
    await act(async () => tree.unmount());
  });

  it('never takes touches', async () => {
    await show({ createPainter: createTestLoad });
    const root = tree.toJSON() as { props: { pointerEvents?: string }; children: Array<{ props: { pointerEvents?: string } }> };
    expect(root.props.pointerEvents).toBe('none');
    expect(root.children[0].props.pointerEvents).toBe('none');
    await act(async () => tree.unmount());
  });

  it('stops and reports once when a frame fails', async () => {
    const onError = jest.fn();
    const painter: Painter = {
      paint: () => {
        throw new Error('no');
      },
      dispose: jest.fn(),
    };
    const createPainter = (): Painter => painter;
    await show({ createPainter, onError });
    frame();
    frame();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(0);
    await act(async () => tree.unmount());
    expect(painter.dispose).toHaveBeenCalledTimes(1);
    expect(fake.alive.size).toBe(0);
  });

  it('frees what the test load had made when it fails half-way', async () => {
    const onError = jest.fn();
    let made = 0;
    const make = Skia.ParagraphBuilder.Make;
    jest.spyOn(Skia.ParagraphBuilder, 'Make').mockImplementation(() => {
      if (++made === 3) throw new Error('no text');
      return make();
    });
    await show({ createPainter: createTestLoad, onError });
    frame();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(made).toBe(3);
    resetMatchGraphics();
    await act(async () => tree.unmount());
    expect(fake.alive.size).toBe(0);
  });

  it('reports a library without its native part instead of crashing', async () => {
    const onError = jest.fn();
    const missing = new Error('Native RNSkia Module cannot be found!');
    jest.spyOn(skia, 'loadSkia').mockImplementation(() => {
      throw missing;
    });
    await show({ createPainter: createTestLoad, onError });
    expect(onError).toHaveBeenCalledWith(missing);
    expect(frames).toHaveLength(0);
    await act(async () => tree.unmount());
  });
});
