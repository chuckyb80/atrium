// Wall-graph topology: rooms are found as the faces of the planar graph formed
// by wall centre lines, so editing a wall re-derives every room, area and
// exterior face without any manual bookkeeping.
import polygonClipping, { type MultiPolygon, type Polygon } from 'polygon-clipping';
import { difference, union } from './clip';
import { add, dist, dot, insetPolygon, mul, norm, perp, segmentIntersection, signedArea, simplifyRing, sub, centroid, pointInPolygon, projectToSegment } from './geometry';
import type { Opening, Project, RoomTag, RoomUse, Vec2, Wall } from './types';

const KEY_STEP = 1e-3;
const key = (p: Vec2) => `${Math.round(p[0] / KEY_STEP)},${Math.round(p[1] / KEY_STEP)}`;

interface HalfEdge { from: string; to: string; wall: string; angle: number; used: boolean; face?: number }

export interface Face {
  /** Centre-line polygon, CCW for rooms. */
  polygon: Vec2[];
  /** The wall each polygon edge i -> i+1 lies on. */
  edgeWalls: string[];
  area: number;
  /** Outer edges of walled blocks that stand free inside this face, clockwise. */
  holes: Face[];
}

export interface Room {
  id: string;
  level: string;
  name: string;
  use?: RoomUse;
  tag?: RoomTag;
  /** Centre-line outline. */
  outline: Vec2[];
  /** Net (finished) outline, inset by half the bounding wall thicknesses. */
  net: Vec2[];
  /** Blocks of other rooms standing free inside this one: centre lines, and finished faces. */
  holes: Vec2[][];
  netHoles: Vec2[][];
  area: number;
  netArea: number;
  label: Vec2;
}

export interface LevelTopology {
  rooms: Room[];
  /** Wall id -> outward unit normal for walls on the building perimeter. */
  exterior: Map<string, Vec2>;
  /** Node key -> number of wall ends meeting there (after splitting). */
  degree: Map<string, number>;
}

/** Splits walls at every crossing and T-junction and returns the undirected edges. */
function buildEdges(walls: Wall[]) {
  const splits = new Map<string, number[]>();
  walls.forEach((w) => splits.set(w.id, [0, 1]));
  for (let i = 0; i < walls.length; i++) {
    for (let j = i + 1; j < walls.length; j++) {
      const a = walls[i], b = walls[j];
      const x = segmentIntersection(a.a, a.b, b.a, b.b);
      if (x) {
        splits.get(a.id)!.push(x.t);
        splits.get(b.id)!.push(x.u);
        continue;
      }
      // T-junctions within tolerance (end of one wall lying on another).
      for (const [w, other] of [[a, b], [b, a]] as const) {
        for (const end of [other.a, other.b]) {
          const pr = projectToSegment(end, w.a, w.b);
          if (pr.d < 0.01 && pr.t > 1e-6 && pr.t < 1 - 1e-6) splits.get(w.id)!.push(pr.t);
        }
      }
    }
  }
  const points = new Map<string, Vec2>();
  const edges: { a: string; b: string; wall: string }[] = [];
  const seen = new Set<string>();
  for (const w of walls) {
    const ts = [...new Set(splits.get(w.id)!.map((t) => Math.round(t * 1e7) / 1e7))].sort((x, y) => x - y);
    for (let k = 0; k < ts.length - 1; k++) {
      const p = add(w.a, mul(sub(w.b, w.a), ts[k]));
      const q = add(w.a, mul(sub(w.b, w.a), ts[k + 1]));
      if (dist(p, q) < 1e-3) continue;
      const kp = key(p), kq = key(q);
      if (kp === kq) continue;
      if (!points.has(kp)) points.set(kp, p);
      if (!points.has(kq)) points.set(kq, q);
      const ek = kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`;
      if (seen.has(ek)) continue;
      seen.add(ek);
      edges.push({ a: kp, b: kq, wall: w.id });
    }
  }
  return { points, edges };
}

export function faces(walls: Wall[]): { inner: Face[]; outer: Face[]; degree: Map<string, number>; points: Map<string, Vec2> } {
  const { points, edges } = buildEdges(walls);
  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.a, (degree.get(e.a) ?? 0) + 1);
    degree.set(e.b, (degree.get(e.b) ?? 0) + 1);
  }
  // Prune dangling edges so they do not leave spikes in room outlines.
  let live = edges.slice();
  const deg = new Map(degree);
  let pruned = true;
  while (pruned) {
    pruned = false;
    live = live.filter((e) => {
      if ((deg.get(e.a) ?? 0) < 2 || (deg.get(e.b) ?? 0) < 2) {
        deg.set(e.a, (deg.get(e.a) ?? 1) - 1);
        deg.set(e.b, (deg.get(e.b) ?? 1) - 1);
        pruned = true;
        return false;
      }
      return true;
    });
  }
  const out = new Map<string, HalfEdge[]>();
  const push = (from: string, to: string, wall: string) => {
    const p = points.get(from)!, q = points.get(to)!;
    const he: HalfEdge = { from, to, wall, angle: Math.atan2(q[1] - p[1], q[0] - p[0]), used: false };
    if (!out.has(from)) out.set(from, []);
    out.get(from)!.push(he);
  };
  for (const e of live) { push(e.a, e.b, e.wall); push(e.b, e.a, e.wall); }
  for (const list of out.values()) list.sort((x, y) => x.angle - y.angle);

  const inner: Face[] = [], outer: Face[] = [];
  for (const list of out.values()) {
    for (const start of list) {
      if (start.used) continue;
      const poly: Vec2[] = [], ws: string[] = [];
      let he = start, guard = 0;
      do {
        he.used = true;
        poly.push(points.get(he.from)!);
        ws.push(he.wall);
        // At the head node, take the next edge clockwise from the twin: keeps the face on the left.
        const around = out.get(he.to)!;
        const twinIdx = around.findIndex((h) => h.to === he.from);
        he = around[(twinIdx - 1 + around.length) % around.length];
      } while (he !== start && ++guard < 10000);
      const area = signedArea(poly);
      (area > 1e-6 ? inner : outer).push({ polygon: poly, edgeWalls: ws, area, holes: [] });
    }
  }
  // A block that stands free inside a room is a hole in that room, not the outside of the building.
  const outside = outer.filter((o) => {
    const p = o.polygon[0];
    const around = inner.filter((r) => !r.polygon.includes(p) && pointInPolygon(p, r.polygon)).sort((a, b) => a.area - b.area)[0];
    around?.holes.push(o);
    return !around;
  });
  return { inner, outer: outside, degree, points };
}

const USE_GUESS: [RegExp, RoomUse][] = [
  [/bed|sleep|guest|nursery/i, 'sleeping'],
  [/bath|wc|toilet|shower|ensuite|en-suite|laundry|utility/i, 'wet'],
  [/hall|corridor|lobby|stair|landing|entry|foyer|circulation/i, 'circulation'],
  [/store|storage|plant|garage|mech|closet|pantry|bin/i, 'service'],
  [/office|study|work|meeting|studio/i, 'work'],
  [/shop|retail|cafe|restaurant|commercial/i, 'retail'],
  [/terrace|balcony|patio|deck/i, 'outdoor'],
];
export const guessUse = (name: string): RoomUse => USE_GUESS.find(([re]) => re.test(name))?.[1] ?? 'living';

/** Inside a room, and not inside a block of other rooms that stands in it. */
export const inRoom = (r: Pick<Room, 'outline' | 'holes'>, p: Vec2) => pointInPolygon(p, r.outline) && !r.holes.some((h) => pointInPolygon(p, h));

/** Where a name fits: the middle, or the roomiest spot if the middle is not in the room. */
function labelSpot(net: Vec2[], holes: Vec2[][]): Vec2 {
  const within = (p: Vec2) => pointInPolygon(p, net) && !holes.some((h) => pointInPolygon(p, h));
  const c = centroid(net);
  if (within(c)) return c;
  const xs = net.map((p) => p[0]), ys = net.map((p) => p[1]), x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
  let best = c, room = 0;
  for (let i = 1; i < 32; i++) for (let j = 1; j < 32; j++) {
    const p: Vec2 = [x0 + (w * i) / 32, y0 + (h * j) / 32];
    if (!within(p)) continue;
    const d = Math.min(...[net, ...holes].flatMap((r) => r.map((a, k) => projectToSegment(p, a, r[(k + 1) % r.length]).d)));
    if (d > room) { best = p; room = d; }
  }
  return best;
}

export function levelTopology(project: Project, levelId: string): LevelTopology {
  const walls = project.walls.filter((w) => w.level === levelId);
  const byId = new Map(walls.map((w) => [w.id, w]));
  const f = faces(walls);
  const tags = project.rooms.filter((r) => r.level === levelId);
  const rooms: Room[] = f.inner.map((face, i) => {
    const outline = simplifyRing(face.polygon);
    const holes = face.holes.map((h) => simplifyRing(h.polygon));
    // simplifyRing may drop collinear vertices; recompute per-edge thickness by matching edges to walls.
    const finished = (ring: Vec2[], edgeWalls: string[]) => insetPolygon(ring, ring.map((p, k) => {
      const q = ring[(k + 1) % ring.length];
      const mid: Vec2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      let best = (byId.get(edgeWalls[0])?.thickness ?? 0.1) / 2, bd = Infinity;
      for (const w of walls) {
        const d = projectToSegment(mid, w.a, w.b).d;
        if (d < bd) { bd = d; best = w.thickness / 2; }
      }
      return best;
    }));
    const net = finished(outline, face.edgeWalls);
    // Holes run clockwise, so the same step to the left grows them by half a wall.
    const netHoles = face.holes.map((h, k) => finished(holes[k], h.edgeWalls));
    const tag = tags.find((t) => inRoom({ outline, holes }, t.point));
    const netArea = Math.max(0, signedArea(net) + netHoles.reduce((s, h) => s + signedArea(h), 0));
    const name = tag?.name ?? `Room ${i + 1}`;
    return {
      id: tag?.id ?? `face_${levelId}_${i}`,
      level: levelId,
      name,
      use: tag?.use ?? (tag ? guessUse(tag.name) : undefined),
      tag,
      outline,
      net,
      holes,
      netHoles,
      area: face.area + face.holes.reduce((s, h) => s + h.area, 0),
      netArea,
      label: tag ? tag.point : labelSpot(net, netHoles),
    };
  });
  const exterior = new Map<string, Vec2>();
  for (const face of f.outer) {
    for (let k = 0; k < face.polygon.length; k++) {
      const a = face.polygon[k], b = face.polygon[(k + 1) % face.polygon.length];
      // The outer face lies on the left of its half-edges, so "left" is outside.
      exterior.set(face.edgeWalls[k], perp(norm(sub(b, a))));
    }
  }
  return { rooms, exterior, degree: f.degree };
}

/** Whether a wall endpoint touches any other wall (so its end should be extended to close the joint). */
export function endConnected(w: Wall, end: Vec2, walls: Wall[]): boolean {
  return walls.some((o) => o.id !== w.id && o.level === w.level && projectToSegment(end, o.a, o.b).d < 0.01);
}

/** The wall's solid footprint as a rectangle, ends extended where they join other walls. */
export function wallRect(w: Wall, walls: Wall[]): Vec2[] {
  const d = norm(sub(w.b, w.a));
  const n = perp(d);
  const h = w.thickness / 2;
  const ea = endConnected(w, w.a, walls) ? h : 0;
  const eb = endConnected(w, w.b, walls) ? h : 0;
  const a = sub(w.a, mul(d, ea)), b = add(w.b, mul(d, eb));
  return [add(a, mul(n, -h)), add(b, mul(n, -h)), add(b, mul(n, h)), add(a, mul(n, h))];
}

export function openingRect(o: Opening, w: Wall, extra = 0.02): Vec2[] {
  const d = norm(sub(w.b, w.a));
  const n = perp(d);
  const h = w.thickness / 2 + extra;
  const c = add(w.a, mul(d, o.offset));
  const a = add(c, mul(d, -o.width / 2)), b = add(c, mul(d, o.width / 2));
  return [add(a, mul(n, -h)), add(b, mul(n, -h)), add(b, mul(n, h)), add(a, mul(n, h))];
}

const ring = (pts: Vec2[]): [number, number][] => {
  const r = pts.map((p) => [p[0], p[1]] as [number, number]);
  r.push([pts[0][0], pts[0][1]]);
  return r;
};
const unring = (r: [number, number][]): Vec2[] => r.slice(0, -1).map((p) => [p[0], p[1]] as Vec2);

/** The exact answer, or the slightly rounded one where the library gives up. */
const exactly = (exact: () => MultiPolygon, rounded: () => MultiPolygon) => { try { return exact(); } catch { return rounded(); } };

/** Merged wall solids for a level with door/window voids removed: the plan "poche". */
export function wallSolids(project: Project, levelId: string, cutOpenings = true): Vec2[][][] {
  const walls = project.walls.filter((w) => w.level === levelId && w.thickness > 0);
  if (!walls.length) return [];
  const polys: Polygon[] = walls.map((w) => [ring(wallRect(w, walls))]);
  let merged: MultiPolygon = exactly(() => polygonClipping.union(polys[0], ...polys.slice(1)), () => union(polys));
  if (cutOpenings) {
    const byId = new Map(walls.map((w) => [w.id, w]));
    const cuts: Polygon[] = project.openings
      .filter((o) => byId.has(o.wall))
      .map((o) => [ring(openingRect(o, byId.get(o.wall)!))]);
    if (cuts.length) { const whole = merged; merged = exactly(() => polygonClipping.difference(whole, ...cuts), () => difference(whole, cuts)); }
  }
  return merged.map((poly) => poly.map(unring));
}

/** The building footprint of a level: outer rings of the merged walls, holes filled. */
export function footprint(project: Project, levelId: string): Vec2[][] {
  const rings = wallSolids(project, levelId, false).map((poly) => poly[0]);
  // Blocks that stand free inside the building are already covered by it.
  return rings.filter((r) => !rings.some((o) => o !== r && pointInPolygon(r[0], o)));
}

export function wallLength(w: Wall) { return dist(w.a, w.b); }
export function wallDir(w: Wall): Vec2 { return norm(sub(w.b, w.a)); }
/** Clamps an opening so it stays inside its wall. */
export function clampOffset(o: Pick<Opening, 'width'>, w: Wall, offset: number) {
  const L = wallLength(w);
  const m = Math.min(o.width / 2 + 0.05, L / 2);
  return Math.max(m, Math.min(L - m, offset));
}
export const projectOnWall = (p: Vec2, w: Wall) => dot(sub(p, w.a), wallDir(w));
