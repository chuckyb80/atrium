// Turning a traced floor plan (from the AI vision endpoint) into model elements.
// The AI only proposes geometry; this module cleans it up deterministically:
// snaps to a grid, merges near-duplicate wall ends, and hosts openings on walls.
import { z } from 'zod';
import { dist, projectToSegment, round, uid } from '../model/geometry';
import { clampOffset } from '../model/topology';
import { DEFAULTS, type Opening, type Project, type RoomTag, type Vec2, type Wall } from '../model/types';
import { guessUse } from '../model/topology';

const P = z.object({ x: z.number(), y: z.number() });
export const TraceSchema = z.object({
  walls: z.array(z.object({ start: P, end: P, exterior: z.boolean() })).describe('Wall centre lines in metres, origin at the bottom-left of the drawing, y pointing up'),
  doors: z.array(z.object({ at: P, width: z.number() })).describe('Door centres on walls'),
  windows: z.array(z.object({ at: P, width: z.number() })).describe('Window centres on walls'),
  rooms: z.array(z.object({ name: z.string(), at: P })).describe('Room label positions'),
});
export type Trace = z.infer<typeof TraceSchema>;

export function applyTrace(project: Project, levelId: string, t: Trace, gridStep = 0.05): void {
  const snapP = (p: { x: number; y: number }): Vec2 => [round(p.x, gridStep), round(p.y, gridStep)];
  // Merge wall ends that are within 25 cm of each other into shared corners.
  const nodes: Vec2[] = [];
  const node = (p: Vec2): Vec2 => {
    const hit = nodes.find((n) => dist(n, p) < 0.25);
    if (hit) return hit;
    nodes.push(p);
    return p;
  };
  const walls: Wall[] = [];
  for (const w of t.walls) {
    let a = node(snapP(w.start)), b = node(snapP(w.end));
    // Straighten nearly orthogonal walls.
    if (Math.abs(a[0] - b[0]) < 0.15) b = [a[0], b[1]];
    if (Math.abs(a[1] - b[1]) < 0.15) b = [b[0], a[1]];
    if (dist(a, b) < 0.2) continue;
    walls.push({ id: uid('w'), level: levelId, a: [...a], b: [...b], thickness: w.exterior ? DEFAULTS.exteriorWall : DEFAULTS.interiorWall });
  }
  const host = (p: Vec2) => {
    let best: Wall | undefined, bd = 0.4, t = 0;
    for (const w of walls) {
      const pr = projectToSegment(p, w.a, w.b);
      if (pr.d < bd) { bd = pr.d; best = w; t = pr.t; }
    }
    return best ? { w: best, off: t * dist(best.a, best.b) } : undefined;
  };
  const openings: Opening[] = [];
  for (const [kind, list] of [['door', t.doors], ['window', t.windows]] as const) {
    for (const o of list) {
      const h = host(snapP(o.at));
      if (!h) continue;
      const width = Math.max(0.5, Math.min(3, o.width));
      const size = kind === 'door' ? { width, height: DEFAULTS.door.height, sill: 0 } : { width, height: DEFAULTS.window.height, sill: DEFAULTS.window.sill };
      openings.push({ id: uid(kind === 'door' ? 'd' : 'win'), wall: h.w.id, kind, offset: clampOffset(size, h.w, h.off), ...size, hinge: 'start', swingSide: 'left', panels: width > 1.2 ? 2 : 1 });
    }
  }
  const rooms: RoomTag[] = t.rooms.map((r) => ({ id: uid('room'), level: levelId, point: snapP(r.at), name: r.name, use: guessUse(r.name) }));
  const oldWalls = new Set(project.walls.filter((w) => w.level === levelId).map((w) => w.id));
  project.walls = [...project.walls.filter((w) => w.level !== levelId), ...walls];
  project.openings = [...project.openings.filter((o) => !oldWalls.has(o.wall)), ...openings];
  project.rooms = [...project.rooms.filter((r) => r.level !== levelId), ...rooms];
}
