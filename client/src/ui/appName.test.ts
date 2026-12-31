// The game is called Light Ops (ADR-0045). What a player reads must not use the old name; what a phone has stored must keep it.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VISION_RUNTIME_KEY } from '../ar/visionAssets';
import { SIGNATURE_STORAGE_KEY } from '../game/signatureStore';
import { RELAUNCH_STORAGE_KEY, SESSION_STORAGE_KEY, STARTED_STORAGE_KEY } from '../state/roomSession';
import { SETTINGS_STORAGE_KEY } from '../state/settings';

const root = new URL('../../../', import.meta.url).pathname;
const read = (path: string): string => readFileSync(join(root, path), 'utf8');

/** Text files below `dir`, without tests and downloaded files. */
function files(dir: string): string[] {
  return readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
    .map((f) => join(dir, f))
    .filter((f) => /\.(ts|tsx|css|html|js|txt|webmanifest)$/.test(f) && !/\.test\.ts$|mediapipe/.test(f));
}

describe('the name Light Ops', () => {
  it('has replaced the old one in everything a player can read', () => {
    const shown = [...files('client'), ...files('server'), ...files('shared'), ...files('mobile/src')];
    expect(shown.length).toBeGreaterThan(100);
    // Module names of the native app keep the old name: NeonTagStorage, NeonTagVision, NeonTagCameraPreview.
    expect(shown.filter((f) => /NeonTag(?!Edges|Storage|Vision|Haptics|Motion|Sound|CameraPreview)/.test(read(f)))).toEqual([]);
  });

  it('is on the home screen icon of every platform', () => {
    expect(JSON.parse(read('client/public/manifest.webmanifest'))).toMatchObject({ name: 'Light Ops', short_name: 'Light Ops' });
    expect(read('client/index.html')).toContain('name="apple-mobile-web-app-title" content="Light Ops"');
    expect(read('mobile/android/app/src/main/res/values/strings.xml')).toContain('<string name="app_name">Light Ops</string>');
    const plist = read('mobile/ios/NeonTag/Info.plist');
    expect(plist).toMatch(/CFBundleDisplayName<\/key>\s*<string>Light Ops</);
    // PRODUCT_NAME is the Xcode name, which stays NeonTag.
    expect(plist).toMatch(/CFBundleName<\/key>\s*<string>Light Ops</);
    expect(plist).not.toMatch(/NeonTag|\$\(PRODUCT_NAME\)/);
    expect(read('mobile/ios/NeonTag/LaunchScreen.storyboard')).toContain('text="Light Ops"');
  });
});

describe('names that installed apps depend on', () => {
  it('keeps settings, outfit scan and room rejoin', () => {
    expect([SETTINGS_STORAGE_KEY, SIGNATURE_STORAGE_KEY, SESSION_STORAGE_KEY, STARTED_STORAGE_KEY, RELAUNCH_STORAGE_KEY, VISION_RUNTIME_KEY]).toEqual([
      'neontag.settings', 'neontag.signature', 'neontag.session', 'neontag.started', 'neontag.session.last', 'neontag.visionRuntime',
    ]);
  });

  it('stays the same installed web app, with the same caches', () => {
    expect(JSON.parse(read('client/public/manifest.webmanifest'))).toMatchObject({ id: '/', start_url: '/', scope: '/' });
    const sw = read('client/public/sw.js');
    for (const part of ['`neontag-shell-${VERSION}`', '`neontag-models-${MODEL_VERSION}`', "startsWith('neontag-')"]) expect(sw).toContain(part);
  });
});
