// Players whose outfits are so alike that the phones will mix them up (docs/design/recognition.md, 3c). The lobby says so before the match.

import type { PlayerState } from '../../../shared/protocol';
import { SeenClothes, toOldScale, type Clothes } from '../ar/clothes';
import { decodeOutfit } from '../ar/outfit';
import { scanData, scannedClothes } from '../ar/trackPlace';

/** Below this distance (newer description) one stranger in ten passes as the player. */
const ALIKE = 0.38;
/** The same share of strangers, where one of the two has only the histograms. */
const ALIKE_OLD = 0.5;

export interface LookAlikes {
  /** Player ids, in the order of the room. */
  a: string;
  b: string;
}

type Scanned = Pick<PlayerState, 'id' | 'signature' | 'outfit'>;

interface Known {
  signature: string;
  outfit: string | null;
  clothes: Clothes | null;
  seen: SeenClothes;
}

/**
 * Every pair of players who look alike, the most alike first. Players without a scan are left out. Call it as often as the room changes: only
 * new scans cost time (about as much as a few analysed pictures).
 */
export class LookAlikeFinder {
  private known = new Map<string, Known>();
  private key = '';
  private result: LookAlikes[] = [];

  find(players: readonly Scanned[]): readonly LookAlikes[] {
    const key = players.map((p) => `${p.id}|${p.signature?.join() ?? ''}|${p.outfit ?? ''}`).join('\n');
    if (key === this.key) return this.result;
    this.key = key;
    const next = new Map<string, Known>();
    for (const p of players) if (p.signature) next.set(p.id, this.know(p));
    this.known = next;
    const list = [...next];
    const pairs: Array<LookAlikes & { distance: number }> = [];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const [a, x] = list[i];
        const [b, y] = list[j];
        const distance = x.clothes?.distance(y.seen) ?? null;
        if (distance === null) continue;
        if (distance < (x.outfit && y.outfit ? toOldScale(ALIKE) : ALIKE_OLD)) pairs.push({ a, b, distance });
      }
    }
    this.result = pairs.sort((p, q) => p.distance - q.distance).map(({ a, b }) => ({ a, b }));
    return this.result;
  }

  private know(p: Scanned): Known {
    const { signature, outfit } = scanData({ playerId: p.id, signature: p.signature, outfit: p.outfit });
    const text = signature?.join() ?? '';
    const before = this.known.get(p.id);
    if (before && before.signature === text && before.outfit === outfit) return before;
    const seen = new SeenClothes();
    seen.set(signature, decodeOutfit(outfit));
    return { signature: text, outfit, clothes: scannedClothes({ signature, outfit }), seen };
  }
}

/** For a single look; screens keep a LookAlikeFinder. */
export function lookAlikes(players: readonly Scanned[]): readonly LookAlikes[] {
  return new LookAlikeFinder().find(players);
}
