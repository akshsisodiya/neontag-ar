import { describe, expect, it } from 'vitest';
import { WEAPON_IDS, WEAPONS } from '../../../shared/constants';
import { gunReferenceSize, reloadDip, switchDrop, switchShowsNew } from './gun';
import { bevelRect, buildGunModel, extrude, faceNormal, modelBounds, ngon, placePoint, project, shadeModel } from './gunModel';

describe('weapon animation curves', () => {
  it('reload dips down, holds, and comes back up', () => {
    expect(reloadDip(0)).toBe(0);
    expect(reloadDip(0.5)).toBe(1);
    expect(reloadDip(1)).toBe(0);
    expect(reloadDip(0.11)).toBeGreaterThan(0);
    expect(reloadDip(0.11)).toBeLessThan(1);
    expect(reloadDip(0.9)).toBeGreaterThan(0);
    expect(reloadDip(-1)).toBe(0);
  });

  it('switch lowers the old gun then raises the new one', () => {
    expect(switchDrop(0)).toBe(0);
    // Fully lowered at the midpoint, where the weapons are swapped.
    expect(switchDrop(0.5)).toBe(1);
    expect(switchDrop(0.49)).toBeGreaterThan(0.9);
    expect(switchDrop(0.75)).toBeGreaterThan(0);
    expect(switchDrop(0.75)).toBeLessThan(1);
    expect(switchDrop(1)).toBeCloseTo(0, 9);
    expect(switchShowsNew(0.49)).toBe(false);
    expect(switchShowsNew(0.5)).toBe(true);
  });

  it('scales the gun with the screen, within limits', () => {
    expect(gunReferenceSize(390, 844)).toBeCloseTo(0.64 * 390, 9);
    // Landscape: smaller relative to the short side (less of the view covered), continuous at the square aspect.
    expect(gunReferenceSize(844, 390)).toBeCloseTo(0.5 * 390, 9);
    expect(gunReferenceSize(500, 500)).toBeCloseTo(0.64 * 500, 9);
    expect(gunReferenceSize(600, 400)).toBeCloseTo((0.64 - 0.14 * 0.5) * 400, 9);
    expect(gunReferenceSize(844, 390)).toBeLessThan(gunReferenceSize(390, 844));
    expect(gunReferenceSize(100, 100)).toBe(170);
    expect(gunReferenceSize(3000, 3000)).toBe(420);
  });
});

describe('procedural gun models', () => {
  it('builds three distinct weapons with emissive accent parts', () => {
    const lengths: number[] = [];
    for (const id of WEAPON_IDS) {
      const m = buildGunModel(id, WEAPONS[id].accent);
      expect(m.id).toBe(id);
      expect(m.parts.length).toBeGreaterThan(10);
      expect(m.parts.some((p) => p.emissive)).toBe(true);
      expect(m.parts.some((p) => !p.emissive)).toBe(true);
      lengths.push(m.muzzle.z);
      // The muzzle is the front-most point of the model.
      let maxZ = -Infinity;
      for (const p of m.parts) for (const v of p.verts) maxZ = Math.max(maxZ, v.z);
      expect(m.muzzle.z).toBeGreaterThanOrEqual(maxZ - 0.05);
    }
    // Distinct silhouettes: compact pistol < rifle < long rail lance.
    expect(lengths[0]).toBeLessThan(lengths[1]);
    expect(lengths[1]).toBeLessThan(lengths[2]);
  });

  it('projects to finite, visible faces in front of the camera', () => {
    for (const id of WEAPON_IDS) {
      const m = buildGunModel(id, WEAPONS[id].accent);
      const focal = m.focal * 250;
      const b = modelBounds(m, focal);
      expect(Number.isFinite(b.minX + b.maxX + b.minY + b.maxY)).toBe(true);
      expect(b.maxX - b.minX).toBeGreaterThan(50);
      const faces = shadeModel(m, focal, -b.minX, -b.minY);
      expect(faces.length).toBeGreaterThan(20);
      for (const f of faces) {
        for (const p of f.pts) {
          expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
        }
        expect(f.fill).toMatch(/^rgb\(\d+,\d+,\d+\)$/);
      }
      // The muzzle projects to the left of (towards the screen centre from) the grip.
      const v = { x: 0, y: 0, z: 0 };
      const muzzle = project(placePoint(m.muzzle, m.placement, v), focal, 0, 0, { x: 0, y: 0 });
      const grip = project(placePoint(m.grip, m.placement, v), focal, 0, 0, { x: 0, y: 0 });
      expect(muzzle.x).toBeLessThan(grip.x);
      expect(muzzle.y).toBeLessThan(grip.y);
    }
  });

  it('geometry builders produce closed convex extrusions', () => {
    const prof = bevelRect(0, 2, 0, 1, 0.2);
    expect(prof.length).toBe(8);
    const sq = bevelRect(0, 1, 0, 1, 0);
    expect(sq.length).toBe(4);
    const ex = extrude(sq, 'z', 0, 3);
    expect(ex.verts.length).toBe(8);
    expect(ex.faces.length).toBe(6);
    const hex = ngon(0, 0, 1, 6);
    expect(hex.length).toBe(6);
    for (const [x, y] of hex) expect(Math.hypot(x, y)).toBeCloseTo(1, 9);
    const n = faceNormal(
      [
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        { x: 1, y: 1, z: 0 },
      ],
      { x: 0, y: 0, z: 0 },
    );
    expect(n.x).toBe(0);
    expect(n.y).toBe(0);
    expect(Math.abs(n.z)).toBeGreaterThan(0);
  });
});
