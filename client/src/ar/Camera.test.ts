// Camera element lifecycle (ADR-0030, #49): every stream gets a fresh <video>; an element that had a stream never
// gets a second one. Node has no DOM: a minimal fake element + getUserMedia.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Camera } from './Camera';

interface FakeParent {
  children: FakeVideo[];
}

class FakeVideo {
  static created = 0;
  readonly id = ++FakeVideo.created;
  readonly attrs = new Map<string, string>();
  readonly style = { cssText: '', transform: '', objectFit: '' };
  className = '';
  playsInline = false;
  muted = false;
  autoplay = false;
  disablePictureInPicture = false;
  readyState = 2;
  videoWidth = 720;
  videoHeight = 1280;
  parent: FakeParent | null = null;
  /** Every stream this element was ever given (null assignments excluded). */
  readonly streams: unknown[] = [];
  private src: unknown = null;

  get srcObject(): unknown {
    return this.src;
  }
  set srcObject(s: unknown) {
    if (s !== null) this.streams.push(s);
    this.src = s;
  }
  get isConnected(): boolean {
    return this.parent !== null;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  play(): Promise<void> {
    return Promise.resolve();
  }
  pause(): void {}
  replaceWith(other: FakeVideo): void {
    const p = this.parent;
    if (!p) return;
    p.children[p.children.indexOf(this)] = other;
    other.parent = p;
    this.parent = null;
  }
}

function fakeStream(): MediaStream {
  const track = { stop: vi.fn(), addEventListener: vi.fn(), getSettings: () => ({ facingMode: 'environment' }) };
  return { getVideoTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream;
}

describe('Camera element lifecycle', () => {
  let made: FakeVideo[];
  let camera: Camera;

  beforeEach(() => {
    made = [];
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => fakeStream()) } });
    camera = new Camera(undefined, () => {
      const v = new FakeVideo();
      made.push(v);
      return v as unknown as HTMLVideoElement;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('the first stream uses the initial element, prepared for inline playback', async () => {
    const first = camera.video;
    await camera.start('environment');
    expect(camera.video).toBe(first);
    expect(camera.active).toBe(true);
    const v = first as unknown as FakeVideo;
    expect(v.streams).toHaveLength(1);
    expect(v.attrs.has('playsinline')).toBe(true);
    expect(v.muted && v.playsInline && v.autoplay).toBe(true);
  });

  it('every later start gets a fresh element; no element ever gets a second stream', async () => {
    await camera.start('environment');
    camera.stop();
    await camera.start('environment');
    await camera.start('user'); // switch without stop
    camera.stop();
    await camera.start('environment');
    expect(made).toHaveLength(4);
    expect(new Set(made.map((v) => v.id)).size).toBe(4);
    for (const v of made) expect(v.streams).toHaveLength(1);
    expect(camera.video).toBe(made[3] as unknown as HTMLVideoElement);
    expect(camera.videoWidth).toBe(720);
  });

  it('the fresh element takes the old one’s DOM place, class and inline style', async () => {
    const stage: FakeParent = { children: [] };
    const first = camera.video as unknown as FakeVideo;
    stage.children.push(first);
    first.parent = stage;
    await camera.start('environment');
    first.className = 'nt-game__video';
    first.style.cssText = 'transform: scale(2);';
    camera.stop();
    await camera.start('environment');
    const second = camera.video as unknown as FakeVideo;
    expect(second).not.toBe(first);
    expect(stage.children).toEqual([second]);
    expect(first.isConnected).toBe(false);
    expect(second.className).toBe('nt-game__video');
    expect(second.style.cssText).toContain('scale(2)');
  });

  it('an element that never got a stream (start failed) is kept', async () => {
    const gum = vi.fn().mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' })).mockImplementation(async () => fakeStream());
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: gum } });
    const first = camera.video;
    await expect(camera.start('environment')).rejects.toMatchObject({ code: 'denied' });
    await camera.start('environment');
    expect(camera.video).toBe(first);
    expect(made).toHaveLength(1);
  });
});
