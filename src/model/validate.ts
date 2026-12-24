// Model checks an architect would run before issuing drawings:
// every room reachable through doors, openings fit their walls, no tiny rooms.
import { add, mul, norm, perp, pointInPolygon, signedArea, sub } from './geometry';
import { levelTopology, wallLength } from './topology';
import { flatParts, roofPieces, wallHeight } from './roof';
import { nearestLotLine } from '../site/place';
import type { Project, Vec2 } from './types';

export interface Issue { level?: string; severity: 'error' | 'warning'; message: string; at?: Vec2 }

export function validate(project: Project): Issue[] {
  const issues: Issue[] = [];
  const wallById = new Map(project.walls.map((w) => [w.id, w]));
  for (const o of project.openings) {
    const w = wallById.get(o.wall);
    if (!w) { issues.push({ severity: 'error', message: `Opening ${o.id} sits on a missing wall` }); continue; }
    const L = wallLength(w);
    if (o.offset - o.width / 2 < -1e-6 || o.offset + o.width / 2 > L + 1e-6) issues.push({ level: w.level, severity: 'error', message: `${o.kind} wider than its wall position allows`, at: w.a });
    const lvl = project.levels.find((l) => l.id === w.level);
    if (lvl && o.sill + o.height > (project.roofs?.length ? wallHeight(project, w, lvl) : (w.height ?? lvl.height) - lvl.slab) + 1e-6) issues.push({ level: w.level, severity: 'warning', message: `${o.kind} head is above the ceiling` });
  }
  if (project.roofs?.length) {
    try { roofPieces(project); } catch (e) { issues.push({ severity: 'error', message: (e as Error).message }); }
    const bare = flatParts(project).flat.reduce((t, r) => t + r.reduce((s, ring, i) => s + (i ? -1 : 1) * Math.abs(signedArea(ring)), 0), 0);
    if (bare > 0.5) issues.push({ severity: 'warning', message: `The sloped roof leaves ${bare.toFixed(1)} m² of the house under a flat one. Moved a wall? Fit the roof again in the Roof tab` });
    for (const r of project.roofs) if (r.rect[2] - r.rect[0] < 0.5 || r.rect[3] - r.rect[1] < 0.5) issues.push({ severity: 'warning', message: `${r.name} covers almost nothing` });
  }
  if (project.site.surveyed) {
    const near = nearestLotLine(project), min = project.site.setback ?? 0;
    if (near && near.distance < 0) issues.push({ severity: 'error', message: 'The building crosses the lot line' });
    else if (near && near.distance < min - 1e-6) issues.push({ severity: 'warning', message: `The building is ${near.distance.toFixed(2)} m from the lot line; the setback is ${min.toFixed(2)} m` });
  }
  const levelsWithDoorToOutside = new Set<string>();
  project.levels.forEach((lvl, li) => {
    const topo = levelTopology(project, lvl.id);
    const rooms = topo.rooms;
    if (!rooms.length) return;
    const adj = new Map<number, Set<number>>();
    const OUT = -1;
    const link = (a: number, b: number) => {
      if (!adj.has(a)) adj.set(a, new Set());
      if (!adj.has(b)) adj.set(b, new Set());
      adj.get(a)!.add(b); adj.get(b)!.add(a);
    };
    for (const o of project.openings) {
      if (o.kind !== 'door') continue;
      const w = wallById.get(o.wall);
      if (!w || w.level !== lvl.id) continue;
      const d = norm(sub(w.b, w.a)), n = perp(d);
      const c = add(w.a, mul(d, o.offset));
      const side = (s: number) => {
        const p = add(c, mul(n, s * (w.thickness / 2 + 0.15)));
        const i = rooms.findIndex((r) => pointInPolygon(p, r.outline));
        return i;
      };
      const l = side(1), r = side(-1);
      if (l === r) continue;
      link(l, r);
      if (l === OUT || r === OUT) levelsWithDoorToOutside.add(lvl.id);
    }
    // Upper floors are entered by the stair.
    const stairIdx = rooms.findIndex((r) => /stair/i.test(r.name));
    const start = li === 0 ? OUT : stairIdx;
    if (start === -1 && li > 0) {
      issues.push({ level: lvl.id, severity: 'warning', message: `${lvl.name}: no stair to reach this level` });
      return;
    }
    const seen = new Set<number>([start]);
    const queue = [start];
    while (queue.length) {
      const x = queue.shift()!;
      for (const y of adj.get(x) ?? []) if (!seen.has(y)) { seen.add(y); queue.push(y); }
    }
    rooms.forEach((r, i) => {
      if (!seen.has(i)) issues.push({ level: lvl.id, severity: 'warning', message: `${lvl.name}: ${r.name} cannot be reached through a door`, at: r.label });
      if (r.netArea < 1.5) issues.push({ level: lvl.id, severity: 'warning', message: `${lvl.name}: ${r.name} is only ${r.netArea.toFixed(1)} m²`, at: r.label });
    });
  });
  return issues;
}
