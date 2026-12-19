import { describe, expect, it } from 'vitest';
import { IOS_PROMPT_MAX_AUTO, IOS_PROMPT_RESHOW_MS, iosInstallGuide, iosVersion, parseIosPromptRecord, shouldAutoShowIosPrompt } from './install';

const SAFARI_17 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15';
const CHROME_IOS_17 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1';
const CHROME_IOS_16_1 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/108.0.5359.112 Mobile/15E148 Safari/604.1';
const EDGE_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 EdgiOS/112.0.1722.49 Mobile/15E148 Safari/605.1.15';
const FIREFOX_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/120.0 Mobile/15E148 Safari/605.1.15';
const INSTAGRAM = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 309.0.0.40.113 (iPhone14,5; iOS 17_1; en_US; en; scale=3.00; 1170x2532; 534961953)';
const FACEBOOK = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/440.0.0.33.116;FBBV/541297540;FBDV/iPhone14,5;FBMD/iPhone;FBSN/iOS;FBSV/17.1;FBSS/3;FBCR/;FBID/phone;FBLC/en_US;FBOP/80]';
const GOOGLE_APP = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/290.0.582030016 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

describe('iosVersion', () => {
  it('reads the iOS version from iPhone and iPad desktop user agents', () => {
    expect(iosVersion(SAFARI_17)).toEqual({ major: 17, minor: 2 });
    expect(iosVersion(IPAD_DESKTOP)).toEqual({ major: 17, minor: 1 });
    expect(iosVersion('nothing')).toBeNull();
  });
});

describe('iosInstallGuide', () => {
  it('Safari (iPhone and iPad) adds through Share', () => {
    expect(iosInstallGuide(SAFARI_17, 5)).toEqual({ method: 'safari', browser: 'Safari' });
    expect(iosInstallGuide(IPAD_DESKTOP, 5)).toEqual({ method: 'safari', browser: 'Safari' });
  });

  it('Chrome / Edge / Firefox on iOS 16.4+ add through their share menu, older ones must open Safari', () => {
    expect(iosInstallGuide(CHROME_IOS_17, 5)).toEqual({ method: 'share-menu', browser: 'Chrome' });
    expect(iosInstallGuide(EDGE_IOS, 5)).toEqual({ method: 'share-menu', browser: 'Edge' });
    expect(iosInstallGuide(FIREFOX_IOS, 5)).toEqual({ method: 'share-menu', browser: 'Firefox' });
    expect(iosInstallGuide(CHROME_IOS_16_1, 5)).toEqual({ method: 'open-in-safari', browser: 'Chrome' });
  });

  it('a third-party browser without a readable iOS version (iPad desktop mode) is assumed current', () => {
    const chromeIpadDesktop = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Safari/604.1';
    expect(iosInstallGuide(chromeIpadDesktop, 5)).toEqual({ method: 'share-menu', browser: 'Chrome' });
  });

  it('in-app browsers must open the page in Safari', () => {
    for (const ua of [INSTAGRAM, FACEBOOK, GOOGLE_APP]) expect(iosInstallGuide(ua, 5)?.method).toBe('open-in-safari');
  });

  it('is null off iOS', () => {
    expect(iosInstallGuide(ANDROID, 5)).toBeNull();
    expect(iosInstallGuide(IPAD_DESKTOP, 0)).toBeNull(); // a real Mac
  });
});

describe('iOS install sheet re-show', () => {
  const now = 1_800_000_000_000;
  it('shows when never dismissed, again after a few days, never after too many dismissals', () => {
    expect(shouldAutoShowIosPrompt({ dismissedAt: null, count: 0 }, now)).toBe(true);
    expect(shouldAutoShowIosPrompt({ dismissedAt: now - 1000, count: 1 }, now)).toBe(false);
    expect(shouldAutoShowIosPrompt({ dismissedAt: now - IOS_PROMPT_RESHOW_MS, count: 1 }, now)).toBe(true);
    expect(shouldAutoShowIosPrompt({ dismissedAt: now - 10 * IOS_PROMPT_RESHOW_MS, count: IOS_PROMPT_MAX_AUTO }, now)).toBe(false);
  });

  it('parses the stored record, migrates the old flag and survives garbage', () => {
    expect(parseIosPromptRecord('{"dismissedAt":5,"count":2}', false, now)).toEqual({ dismissedAt: 5, count: 2 });
    expect(parseIosPromptRecord(null, true, now)).toEqual({ dismissedAt: now, count: 1 });
    expect(parseIosPromptRecord(null, false, now)).toEqual({ dismissedAt: null, count: 0 });
    expect(parseIosPromptRecord('{oops', false, now)).toEqual({ dismissedAt: null, count: 0 });
    expect(parseIosPromptRecord('{"dismissedAt":"x","count":-3}', false, now)).toEqual({ dismissedAt: null, count: 0 });
  });
});
