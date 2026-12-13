import { uid } from './geometry';
import type { Level, Project, Vec2, Wall } from './types';
import { DEFAULTS } from './types';

export function newLevel(i: number, elevation = i * DEFAULTS.levelHeight): Level {
  return {
    id: uid('lvl'),
    name: i === 0 ? 'Ground floor' : `Level ${i}`,
    elevation,
    height: DEFAULTS.levelHeight,
    slab: DEFAULTS.slab,
  };
}

export function emptyProject(name = 'Untitled project'): Project {
  return {
    format: 'atrium',
    version: 1,
    id: uid('prj'),
    name,
    levels: [newLevel(0)],
    walls: [],
    openings: [],
    rooms: [],
    site: { boundary: [[-5, -5], [25, -5], [25, 20], [-5, 20]], north: 0 },
    updatedAt: new Date().toISOString(),
  };
}

export function wall(level: string, a: Vec2, b: Vec2, thickness: number = DEFAULTS.interiorWall): Wall {
  return { id: uid('w'), level, a, b, thickness };
}

/** Closed rectangle of walls, counter-clockwise from (x,y). */
export function rectWalls(level: string, x: number, y: number, w: number, d: number, t: number = DEFAULTS.exteriorWall): Wall[] {
  const p: Vec2[] = [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
  return p.map((a, i) => wall(level, a, p[(i + 1) % 4], t));
}
