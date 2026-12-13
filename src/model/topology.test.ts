import { describe, expect, it } from 'vitest';
import { emptyProject, rectWalls, wall } from './factory';
import { levelTopology, wallSolids } from './topology';
import { signedArea } from './geometry';

describe('room detection', () => {
  it('finds one room in a closed rectangle with net area inset by half the walls', () => {
    const p = emptyProject();
    const L = p.levels[0].id;
    p.walls = rectWalls(L, 0, 0, 10, 8, 0.3);
    const t = levelTopology(p, L);
    expect(t.rooms).toHaveLength(1);
    expect(t.rooms[0].area).toBeCloseTo(80, 6);
    expect(t.rooms[0].netArea).toBeCloseTo(9.7 * 7.7, 6);
    expect(t.exterior.size).toBe(4);
  });

  it('splits rooms at a T-junction partition and ignores a dangling stub', () => {
    const p = emptyProject();
    const L = p.levels[0].id;
    p.walls = [...rectWalls(L, 0, 0, 10, 8, 0.3), wall(L, [4, 0], [4, 8], 0.1), wall(L, [7, 4], [8.5, 4], 0.1)];
    const t = levelTopology(p, L);
    const areas = t.rooms.map((r) => r.area).sort((a, b) => a - b);
    expect(areas).toHaveLength(2);
    expect(areas[0]).toBeCloseTo(32, 6);
    expect(areas[1]).toBeCloseTo(48, 6);
    // The partition is interior on both sides.
    const part = p.walls[4];
    expect(t.exterior.has(part.id)).toBe(false);
  });

  it('handles crossing walls that are not split at the crossing', () => {
    const p = emptyProject();
    const L = p.levels[0].id;
    p.walls = [...rectWalls(L, 0, 0, 10, 10, 0.2), wall(L, [5, 0], [5, 10]), wall(L, [0, 5], [10, 5])];
    expect(levelTopology(p, L).rooms).toHaveLength(4);
  });

  it('points exterior normals outward', () => {
    const p = emptyProject();
    const L = p.levels[0].id;
    p.walls = rectWalls(L, 0, 0, 10, 8, 0.3);
    const t = levelTopology(p, L);
    const south = p.walls[0]; // (0,0)->(10,0)
    const n = t.exterior.get(south.id)!;
    expect(n[1]).toBeCloseTo(-1);
  });

  it('merges wall solids into one clean ring with a hole', () => {
    const p = emptyProject();
    const L = p.levels[0].id;
    p.walls = rectWalls(L, 0, 0, 10, 8, 0.3);
    const solids = wallSolids(p, L, false);
    expect(solids).toHaveLength(1);
    expect(solids[0]).toHaveLength(2);
    const outer = Math.abs(signedArea(solids[0][0]));
    const hole = Math.abs(signedArea(solids[0][1]));
    expect(outer).toBeCloseTo(10.3 * 8.3, 6);
    expect(hole).toBeCloseTo(9.7 * 7.7, 6);
  });
});
