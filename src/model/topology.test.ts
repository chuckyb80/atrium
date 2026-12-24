import { describe, expect, it } from 'vitest';
import { emptyProject, rectWalls, wall } from './factory';
import { footprint, inRoom, levelTopology, wallSolids } from './topology';
import { validate } from './validate';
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

  it('cuts a block of rooms that stands free inside a room out of it', () => {
    const p = emptyProject();
    const L = p.levels[0].id;
    // A 4 x 2 block, split in two, in the middle of a 12 x 8 room. The big room's name is pinned beside the block.
    p.walls = [...rectWalls(L, 0, 0, 12, 8, 0.2), ...rectWalls(L, 4, 3, 4, 2, 0.1), wall(L, [6, 3], [6, 5], 0.1)];
    p.rooms = [{ id: 'util', level: L, point: [5, 4], name: 'Utility' }, { id: 'great', level: L, point: [2, 2], name: 'Great room' }];
    const t = levelTopology(p, L), great = t.rooms.find((r) => r.name === 'Great room')!;
    expect(t.rooms).toHaveLength(3);
    expect(great.area).toBeCloseTo(12 * 8 - 4 * 2, 6);
    expect(great.netArea).toBeCloseTo(11.8 * 7.8 - 4.1 * 2.1, 6);
    expect(t.rooms.find((r) => r.name === 'Utility')!.netArea).toBeCloseTo(1.9 * 1.9, 6);
    // Only the four outside walls are outside, and the block adds no second footprint.
    expect(t.exterior.size).toBe(4);
    expect(footprint(p, L)).toHaveLength(1);
    expect(inRoom(great, [5, 4])).toBe(false);
    expect(inRoom(great, [2, 4])).toBe(true);
  });

  it('puts an unnamed room\'s label beside a block in its middle, and keeps a post outside in the footprint', () => {
    const p = emptyProject();
    const L = p.levels[0].id;
    p.walls = [...rectWalls(L, 0, 0, 12, 8, 0.2), ...rectWalls(L, 4, 3, 4, 2, 0.1), ...rectWalls(L, 15, 3, 1, 1, 0.1)];
    const t = levelTopology(p, L), big = t.rooms.find((r) => r.holes.length)!;
    expect(inRoom(big, big.label)).toBe(true);
    expect(footprint(p, L)).toHaveLength(2);
  });

  it('lets a door in a free-standing block reach its room', () => {
    const p = emptyProject();
    const L = p.levels[0].id;
    p.walls = [...rectWalls(L, 0, 0, 12, 8, 0.2), ...rectWalls(L, 4, 3, 4, 2, 0.1)];
    const door = (id: string, w: string, offset: number) => ({ id, wall: w, kind: 'door' as const, offset, width: 0.9, height: 2, sill: 0 });
    p.openings = [door('front', p.walls[0].id, 2), door('in', p.walls[4].id, 2)];
    expect(validate(p).map((i) => i.message)).toEqual([]);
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
