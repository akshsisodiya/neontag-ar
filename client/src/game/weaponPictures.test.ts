import { readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BONUS_WEAPON_IDS, WEAPON_IDS } from '../../../shared/constants';
import type { AnyWeaponId } from '../../../shared/constants';
import { WEAPON_PICTURES, weaponPictureUrl } from './weaponPictures';

const DIR = fileURLToPath(new URL('../assets/hud/', import.meta.url));

describe('weapon pictures', () => {
  it('belong to a weapon and stay small', () => {
    const known: string[] = [...WEAPON_IDS, ...BONUS_WEAPON_IDS];
    const files = readdirSync(DIR).filter((f) => f.endsWith('.webp'));
    expect(files.length).toBe(WEAPON_PICTURES.size);
    for (const f of files) {
      expect(known).toContain(f.replace('.webp', ''));
      expect(statSync(DIR + f).size, f).toBeLessThan(12_000);
    }
  });

  it('gives a URL for a rendered weapon and null for one without a picture', () => {
    expect(weaponPictureUrl('blaster')).toMatch(/\S/);
    expect(weaponPictureUrl('nothing' as AnyWeaponId)).toBeNull();
  });
});
