import type { KeyValueStorage, LocalSettings } from '../logic';

const ALLOWED_KEY = 'neontag.motionAllowed';

/**
 * The player's answer about sharing movement, kept on this phone. The refusal is the web app's setting; the yes needs a place of its
 * own, because without one "never asked" and "allowed" would look the same. A refusal always wins.
 */
export class MotionAnswer {
  constructor(
    private readonly deps: {
      readonly settings: Readonly<LocalSettings>;
      saveSettings(patch: Partial<LocalSettings>): void;
      readonly storage: KeyValueStorage;
    },
  ) {
    this.allowed = deps.storage.getItem(ALLOWED_KEY) === '1';
  }

  private allowed: boolean;

  get value(): 'unknown' | 'granted' | 'denied' {
    if (this.deps.settings.motionRefused) return 'denied';
    return this.allowed ? 'granted' : 'unknown';
  }

  save(shared: boolean): void {
    this.allowed = shared;
    if (shared) this.deps.storage.setItem(ALLOWED_KEY, '1');
    else this.deps.storage.removeItem(ALLOWED_KEY);
    this.deps.saveSettings({ motionRefused: !shared });
  }
}
