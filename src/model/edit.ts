// Editing operations that keep the model consistent: moving a corner moves every
// wall end that meets there, and openings keep their real-world position when
// their host wall changes.
import { add, dist, dot, eq, mul, norm, projectToSegment, sub, uid } from './geometry';
import { clampOffset } from './topology';
import { DEFAULTS, type Level, type OpeningKind, type Project, type Vec2, type Wall } from './types';

const TOL = 1e-3;

function openingCenters(p: Project, walls: Wall[]) {
  const ids = new Set(walls.map((w) => w.id));
  return p.openings.filter((o) => ids.has(o.wall)).map((o) => {
    const w = walls.find((x) => x.id === o.wall)!;
    return { o, c: add(w.a, mul(norm(sub(w.b, w.a)), o.offset)) };
  });
}

function reseatOpenings(p: Project, saved: ReturnType<typeof openingCenters>) {
  for (const { o, c } of saved) {
    const w = p.walls.find((x) => x.id === o.wall);
    if (!w) continue;
    o.offset = clampOffset(o, w, dot(sub(c, w.a), norm(sub(w.b, w.a))));
  }
}

/** Walls whose ends coincide with point `pt` on a level. */
export function wallsAtNode(p: Project, level: string, pt: Vec2) {
  return p.walls.filter((w) => w.level === level && (eq(w.a, pt, TOL) || eq(w.b, pt, TOL)));
}

export function moveNode(p: Project, level: string, from: Vec2, to: Vec2) {
  const touched = wallsAtNode(p, level, from);
  // Walls that T into a touched wall stay attached at the same fraction along it.
  const tees: { x: Wall; k: 'a' | 'b'; host: Wall; t: number }[] = [];
  for (const host of touched) for (const x of p.walls) {
    if (x.level !== level || touched.includes(x)) continue;
    for (const k of ['a', 'b'] as const) {
      const pr = projectToSegment(x[k], host.a, host.b);
      if (pr.d < TOL && pr.t > 1e-6 && pr.t < 1 - 1e-6) tees.push({ x, k, host, t: pr.t });
    }
  }
  const saved = openingCenters(p, [...touched, ...tees.map((t) => t.x)]);
  for (const w of touched) {
    if (eq(w.a, from, TOL)) w.a = [to[0], to[1]];
    if (eq(w.b, from, TOL)) w.b = [to[0], to[1]];
  }
  for (const { x, k, host, t } of tees) x[k] = [host.a[0] + (host.b[0] - host.a[0]) * t, host.a[1] + (host.b[1] - host.a[1]) * t];
  // Drop walls collapsed to zero length.
  const dead = new Set(p.walls.filter((w) => dist(w.a, w.b) < 0.01).map((w) => w.id));
  p.walls = p.walls.filter((w) => !dead.has(w.id));
  p.openings = p.openings.filter((o) => !dead.has(o.wall));
  reseatOpenings(p, saved);
}

export function moveWall(p: Project, wallId: string, delta: Vec2) {
  const w = p.walls.find((x) => x.id === wallId);
  if (!w) return;
  const a = w.a, b = w.b;
  // Move the two nodes; walls joined at those corners stretch to follow.
  const atA = wallsAtNode(p, w.level, a), atB = wallsAtNode(p, w.level, b);
  // Walls that T into the middle of this wall stretch with it too.
  const tees = p.walls.filter((x) => x.id !== w.id && x.level === w.level && [x.a, x.b].some((e) => {
    const pr = projectToSegment(e, a, b);
    return pr.d < TOL && pr.t > 1e-6 && pr.t < 1 - 1e-6;
  }));
  const saved = openingCenters(p, [...new Set([...atA, ...atB, ...tees])].filter((x) => x.id !== w.id));
  const teeEnds = tees.map((x) => ({ x, ends: (['a', 'b'] as const).filter((k) => projectToSegment(x[k], a, b).d < TOL) }));
  const na = add(a, delta), nb = add(b, delta);
  for (const x of atA) { if (eq(x.a, a, TOL)) x.a = na; if (eq(x.b, a, TOL)) x.b = na; }
  for (const x of atB) { if (eq(x.a, b, TOL)) x.a = nb; if (eq(x.b, b, TOL)) x.b = nb; }
  for (const { x, ends } of teeEnds) for (const k of ends) x[k] = add(x[k], delta);
  reseatOpenings(p, saved);
}

export function deleteWall(p: Project, wallId: string) {
  p.walls = p.walls.filter((w) => w.id !== wallId);
  p.openings = p.openings.filter((o) => o.wall !== wallId);
}

export function addWall(p: Project, level: string, a: Vec2, b: Vec2, thickness: number): string | undefined {
  if (dist(a, b) < 0.05) return undefined;
  const id = uid('w');
  p.walls.push({ id, level, a, b, thickness });
  return id;
}

export function addOpening(p: Project, wallId: string, kind: OpeningKind, offset: number): string | undefined {
  const w = p.walls.find((x) => x.id === wallId);
  if (!w) return undefined;
  const size: { width: number; height: number; sill: number } = kind === 'door' ? { width: DEFAULTS.door.width, height: DEFAULTS.door.height, sill: 0 } : { ...DEFAULTS.window };
  const L = dist(w.a, w.b);
  if (L < size.width + 0.1) size.width = Math.max(0.4, L - 0.2);
  const id = uid(kind === 'door' ? 'd' : 'win');
  p.openings.push({ id, wall: wallId, kind, offset: clampOffset(size, w, offset), ...size, hinge: 'start', swingSide: 'left', panels: kind === 'window' && size.width > 1.2 ? 2 : 1 });
  return id;
}

export function addLevelAbove(p: Project, fromLevel: string, copy: 'exterior' | 'all' | 'none'): string {
  const base = p.levels.find((l) => l.id === fromLevel)!;
  const top = [...p.levels].sort((a, b) => b.elevation - a.elevation)[0];
  const lvl: Level = { id: uid('lvl'), name: `Level ${p.levels.length}`, elevation: top.elevation + top.height, height: base.height, slab: base.slab };
  p.levels.push(lvl);
  if (copy !== 'none') {
    const ext = new Set<string>();
    if (copy === 'exterior') for (const w of p.walls) if (w.level === base.id && w.thickness >= DEFAULTS.exteriorWall - 1e-6) ext.add(w.id);
    for (const w of p.walls.filter((w) => w.level === base.id && (copy === 'all' || ext.has(w.id)))) {
      p.walls.push({ ...w, id: uid('w'), level: lvl.id, a: [...w.a], b: [...w.b] });
    }
  }
  return lvl.id;
}

export function deleteLevel(p: Project, levelId: string) {
  if (p.levels.length <= 1) return;
  const walls = new Set(p.walls.filter((w) => w.level === levelId).map((w) => w.id));
  p.walls = p.walls.filter((w) => !walls.has(w.id));
  p.openings = p.openings.filter((o) => !walls.has(o.wall));
  p.rooms = p.rooms.filter((r) => r.level !== levelId);
  p.levels = p.levels.filter((l) => l.id !== levelId);
  // Re-stack the remaining levels.
  const sorted = [...p.levels].sort((a, b) => a.elevation - b.elevation);
  let z = sorted[0]?.elevation ?? 0;
  for (const l of sorted) { l.elevation = z; z += l.height; }
}

/** Keeps level elevations stacked after a height change. */
export function restack(p: Project) {
  const sorted = [...p.levels].sort((a, b) => a.elevation - b.elevation);
  let z = sorted[0]?.elevation ?? 0;
  for (const l of sorted) { l.elevation = Math.round(z * 1000) / 1000; z += l.height; }
}
