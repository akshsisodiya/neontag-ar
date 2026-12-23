import { describe, expect, it } from 'vitest';
import { isHandheld, landscapeLockPlan, needsRotatePrompt, rotateHint, type DeviceTraits, type LockEnv } from './orientation';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ANDROID_TABLET = 'Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAC = IPAD_DESKTOP;

const traits = (userAgent: string, over: Partial<DeviceTraits> = {}): DeviceTraits => ({
  userAgent,
  maxTouchPoints: 0,
  coarsePointer: false,
  canHover: true,
  ...over,
});

describe('isHandheld', () => {
  it('phones and tablets are handheld', () => {
    expect(isHandheld(traits(IPHONE, { maxTouchPoints: 5, coarsePointer: true, canHover: false }))).toBe(true);
    expect(isHandheld(traits(ANDROID, { maxTouchPoints: 5, coarsePointer: true, canHover: false }))).toBe(true);
    expect(isHandheld(traits(ANDROID_TABLET, { maxTouchPoints: 10, coarsePointer: true, canHover: false }))).toBe(true);
    // iPadOS asks for desktop sites and reports itself as a Mac with touch points.
    expect(isHandheld(traits(IPAD_DESKTOP, { maxTouchPoints: 5 }))).toBe(true);
  });

  it('an unknown touch-only device (finger, no hover) is handheld', () => {
    expect(isHandheld(traits(DESKTOP, { maxTouchPoints: 5, coarsePointer: true, canHover: false }))).toBe(true);
  });

  it('desktops and laptops are not, even with a touch screen or a narrow window', () => {
    expect(isHandheld(traits(DESKTOP))).toBe(false);
    expect(isHandheld(traits(MAC))).toBe(false);
    // Touch-screen laptop: the primary pointer is the trackpad (fine, hovers).
    expect(isHandheld(traits(DESKTOP, { maxTouchPoints: 10, coarsePointer: false, canHover: true }))).toBe(false);
    // Coarse pointer without any touch points (an odd emulation): not a phone.
    expect(isHandheld(traits(DESKTOP, { coarsePointer: true, canHover: false }))).toBe(false);
  });
});

describe('needsRotatePrompt', () => {
  const phone = { handheld: true, screenType: null };

  it('a phone showing a portrait viewport gets the prompt', () => {
    expect(needsRotatePrompt({ ...phone, width: 390, height: 844 })).toBe(true);
    expect(needsRotatePrompt({ ...phone, width: 390, height: 844, screenType: 'portrait-primary' })).toBe(true);
    // iOS with Portrait Orientation Lock: the screen stays portrait however the phone is held.
    expect(needsRotatePrompt({ ...phone, width: 320, height: 568, screenType: 'portrait-primary' })).toBe(true);
  });

  it('landscape (and square) viewports show the app', () => {
    expect(needsRotatePrompt({ ...phone, width: 844, height: 390 })).toBe(false);
    expect(needsRotatePrompt({ ...phone, width: 568, height: 320, screenType: 'landscape-secondary' })).toBe(false);
    expect(needsRotatePrompt({ ...phone, width: 600, height: 600 })).toBe(false);
    // The soft keyboard in landscape squeezes the height: still landscape.
    expect(needsRotatePrompt({ ...phone, width: 844, height: 150 })).toBe(false);
  });

  it('never on desktop, whatever the window shape', () => {
    expect(needsRotatePrompt({ width: 390, height: 844, handheld: false, screenType: 'landscape-primary' })).toBe(false);
    expect(needsRotatePrompt({ width: 390, height: 844, handheld: false, screenType: null })).toBe(false);
  });

  it('a portrait window on a landscape screen (split screen, Slide Over) is shown as it is', () => {
    expect(needsRotatePrompt({ ...phone, width: 320, height: 700, screenType: 'landscape-primary' })).toBe(false);
  });

  it('turned upright while typing: the keyboard shortens the viewport, the screen type still says portrait', () => {
    // 360×640 phone, keyboard open in portrait: 360×350 viewport.
    expect(needsRotatePrompt({ ...phone, width: 360, height: 350, screenType: 'portrait-primary', editingFrom: 'landscape-primary' })).toBe(true);
    // Still landscape while typing (shorter viewport): no prompt.
    expect(needsRotatePrompt({ ...phone, width: 640, height: 150, screenType: 'landscape-primary', editingFrom: 'landscape-primary' })).toBe(false);
    // Typing started on a portrait screen (the app in a landscape-shaped split-screen half): the viewport rule.
    expect(needsRotatePrompt({ ...phone, width: 360, height: 200, screenType: 'portrait-primary', editingFrom: 'portrait-primary' })).toBe(false);
    // Not editing: unchanged rule.
    expect(needsRotatePrompt({ ...phone, width: 360, height: 350, screenType: 'portrait-primary', editingFrom: null })).toBe(false);
    // Never on desktop.
    expect(needsRotatePrompt({ ...phone, handheld: false, width: 360, height: 350, screenType: 'portrait-primary', editingFrom: 'landscape-primary' })).toBe(false);
  });

  it('the outfit scan may be used upright: no prompt, also when turned while a field had focus', () => {
    expect(needsRotatePrompt({ ...phone, width: 390, height: 844, uprightAllowed: true })).toBe(false);
    expect(needsRotatePrompt({ ...phone, width: 390, height: 844, uprightAllowed: false })).toBe(true);
    expect(needsRotatePrompt({ ...phone, width: 360, height: 350, screenType: 'portrait-primary', editingFrom: 'landscape-primary', uprightAllowed: true })).toBe(false);
  });

  it('no size yet (hidden / not laid out) is not portrait', () => {
    expect(needsRotatePrompt({ ...phone, width: 0, height: 0 })).toBe(false);
    expect(needsRotatePrompt({ ...phone, width: 0, height: 800 })).toBe(false);
  });
});

describe('landscapeLockPlan / rotateHint', () => {
  const androidTab: LockEnv = { handheld: true, ios: false, hasLockApi: true, installed: false, fullscreenEnabled: true, inFullscreen: false };

  it('Android tab: fullscreen first, then lock (Chrome locks only in fullscreen)', () => {
    expect(landscapeLockPlan(androidTab)).toBe('fullscreen-lock');
    expect(rotateHint(androidTab)).toBe('lock');
  });

  it('already fullscreen, or the installed app: lock only', () => {
    expect(landscapeLockPlan({ ...androidTab, inFullscreen: true })).toBe('lock');
    expect(landscapeLockPlan({ ...androidTab, installed: true, fullscreenEnabled: false })).toBe('lock');
  });

  it('no fullscreen in a tab (e.g. an in-app browser): nothing, the prompt only', () => {
    expect(landscapeLockPlan({ ...androidTab, fullscreenEnabled: false })).toBe('none');
    expect(rotateHint({ ...androidTab, fullscreenEnabled: false })).toBe('plain');
  });

  it('iOS has no orientation lock: nothing, with the Control Center hint', () => {
    const ios: LockEnv = { ...androidTab, ios: true, hasLockApi: true };
    expect(landscapeLockPlan(ios)).toBe('none');
    expect(rotateHint(ios)).toBe('ios');
    expect(rotateHint({ ...ios, installed: true })).toBe('ios');
  });

  it('desktop and browsers without the lock API: nothing', () => {
    expect(landscapeLockPlan({ ...androidTab, handheld: false })).toBe('none');
    expect(landscapeLockPlan({ ...androidTab, hasLockApi: false })).toBe('none');
    expect(rotateHint({ ...androidTab, hasLockApi: false })).toBe('plain');
  });
});
