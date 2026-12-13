import { describe, expect, it } from 'vitest';
import { emptyProject, rectWalls, wall } from './factory';
import { addOpening, moveNode, moveWall } from './edit';
import { levelTopology } from './topology';

describe('editing keeps the model connected', () => {
  const setup = () => {
    const p = emptyProject();
    const L = p.levels[0].id;
    p.walls = [...rectWalls(L, 0, 0, 10, 8, 0.3), wall(L, [0, 4], [10, 4])];
    return { p, L };
  };
  it('moving an exterior wall drags corners and T-junction walls along', () => {
    const { p, L } = setup();
    const east = p.walls[1]; // (10,0)->(10,8)
    moveWall(p, east.id, [2, 0]);
    const t = levelTopology(p, L);
    expect(t.rooms.map((r) => r.area).sort()).toEqual([48, 48]);
    expect(p.walls[4].b).toEqual([12, 4]);
  });
  it('moving a corner moves every wall meeting there', () => {
    const { p, L } = setup();
    moveNode(p, L, [10, 8], [11, 9]);
    expect(levelTopology(p, L).rooms).toHaveLength(2);
  });
  it('openings keep their real-world position when the host wall start moves', () => {
    const { p, L } = setup();
    const south = p.walls[0]; // (0,0)->(10,0)
    addOpening(p, south.id, 'window', 5);
    moveNode(p, L, [0, 0], [-1, 0]);
    expect(p.openings[0].offset).toBeCloseTo(6);
  });
});
