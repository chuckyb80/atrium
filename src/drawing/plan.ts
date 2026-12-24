import { add, dist, mul, norm, perp, sub, boxAdd, emptyBox, pointInPolygon, projectToSegment, signedArea } from '../model/geometry';
import { flatParts, roofEdge, roofPieces } from '../model/roof';
import { footprint, levelTopology, wallSolids } from '../model/topology';
import type { Opening, Project, Vec2, Wall } from '../model/types';
import { arcPts, fmt, line, poly, text, type Drawing, type Fill, type Prim } from './types';

const FLOOR_FILL: Record<string, Fill | undefined> = { wet: 'tile', living: 'wood', sleeping: 'wood', work: 'wood' };

export function doorPrims(o: Opening, w: Wall): Prim[] {
  const d = norm(sub(w.b, w.a)), n = perp(d);
  const c = add(w.a, mul(d, o.offset));
  const hw = o.width / 2, ht = w.thickness / 2;
  if (o.style === 'slide') {
    // Two panes that pass each other.
    const pane = (a: number, b: number, off: number) => poly([[a, off - 0.02], [b, off - 0.02], [b, off + 0.02], [a, off + 0.02]].map(([u, v]) => add(add(c, mul(d, u)), mul(n, v))), 'A-GLAZ', { stroke: 'thin', fill: 'white' });
    return [poly([[-hw, -ht], [hw, -ht], [hw, ht], [-hw, ht]].map(([u, v]) => add(add(c, mul(d, u)), mul(n, v))), 'A-DOOR', { stroke: 'hair', fill: 'white' }), pane(-hw, 0.05, 0.025), pane(-0.05, hw, -0.025)];
  }
  if (o.style === 'overhead') {
    // Closed panel, with its open position overhead shown dashed on the side it goes to.
    const side = (o.swingSide === 'right' ? -1 : 1) * ht, at = (u: number, v: number) => add(add(c, mul(d, u)), mul(n, v));
    return [poly([at(-hw, side - Math.sign(side) * 0.05), at(hw, side - Math.sign(side) * 0.05), at(hw, side), at(-hw, side)], 'A-DOOR', { stroke: 'medium', fill: 'white' }),
      { kind: 'poly', rings: [[at(-hw, side), at(-hw, side + Math.sign(side) * o.height), at(hw, side + Math.sign(side) * o.height), at(hw, side)]], closed: false, stroke: 'hair', dash: 'dash', layer: 'A-DOOR' }];
  }
  const sgn = o.swingSide === 'right' ? -1 : 1;
  const hingeAtStart = (o.hinge ?? 'start') === 'start';
  const s = add(c, mul(d, hingeAtStart ? -hw : hw));
  const e = add(c, mul(d, hingeAtStart ? hw : -hw));
  const face = mul(n, sgn * ht);
  const hinge = add(s, face);
  const leafEnd = add(hinge, mul(n, sgn * o.width));
  const closed = add(e, face);
  const a0 = Math.atan2(closed[1] - hinge[1], closed[0] - hinge[0]);
  const a1 = Math.atan2(leafEnd[1] - hinge[1], leafEnd[0] - hinge[0]);
  let sweep = a1 - a0;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;
  const leafT = 0.04;
  const leaf = [hinge, leafEnd, add(leafEnd, mul(d, hingeAtStart ? leafT : -leafT)), add(hinge, mul(d, hingeAtStart ? leafT : -leafT))];
  return [
    poly(leaf, 'A-DOOR', { stroke: 'medium', fill: 'white' }),
    { kind: 'poly', rings: [arcPts(hinge, o.width, a0, a0 + sweep, 18)], closed: false, stroke: 'hair', layer: 'A-DOOR' },
    // Threshold lines across the opening at both wall faces.
    line(add(s, mul(n, ht)), add(e, mul(n, ht)), 'A-DOOR', 'hair'),
    line(add(s, mul(n, -ht)), add(e, mul(n, -ht)), 'A-DOOR', 'hair'),
  ];
}

export function windowPrims(o: Opening, w: Wall): Prim[] {
  const d = norm(sub(w.b, w.a)), n = perp(d);
  const c = add(w.a, mul(d, o.offset));
  const hw = o.width / 2, ht = w.thickness / 2;
  const s = add(c, mul(d, -hw)), e = add(c, mul(d, hw));
  const out: Prim[] = [
    // Frame outline spanning the wall thickness, with glass across the middle.
    poly([add(s, mul(n, -ht)), add(e, mul(n, -ht)), add(e, mul(n, ht)), add(s, mul(n, ht))], 'A-GLAZ', { stroke: 'thin', fill: 'white' }),
    line(add(s, mul(n, -0.02)), add(e, mul(n, -0.02)), 'A-GLAZ', 'thin'),
    line(add(s, mul(n, 0.02)), add(e, mul(n, 0.02)), 'A-GLAZ', 'thin'),
  ];
  // Sill projecting on the outside face.
  return out;
}

function stairPrims(net: Vec2[]): Prim[] {
  const b = net.reduce((acc, p) => boxAdd(acc, p), emptyBox());
  const W = b.maxX - b.minX, D = b.maxY - b.minY;
  const out: Prim[] = [];
  const going = 0.27;
  const alongY = D >= W;
  const run = alongY ? D : W;
  const treads = Math.floor((run - 0.4) / going);
  // Dog-leg stair: two flights side by side with a landing, if wide enough.
  const twoFlights = (alongY ? W : D) >= 2.0;
  const width = alongY ? W : D;
  const flightW = twoFlights ? (width - 0.1) / 2 : width;
  const n = twoFlights ? Math.min(treads, 9) : treads;
  for (let f = 0; f < (twoFlights ? 2 : 1); f++) {
    for (let i = 1; i <= n; i++) {
      const t = 0.2 + i * going;
      if (alongY) {
        const x0 = b.minX + f * (flightW + 0.1), x1 = x0 + flightW;
        out.push(line([x0, b.minY + t], [x1, b.minY + t], 'A-STAIR', 'hair'));
      } else {
        const y0 = b.minY + f * (flightW + 0.1), y1 = y0 + flightW;
        out.push(line([b.minX + t, y0], [b.minX + t, y1], 'A-STAIR', 'hair'));
      }
    }
  }
  if (twoFlights) {
    const mid = alongY ? [b.minX + flightW + 0.05, b.minY + 0.2] : [b.minX + 0.2, b.minY + flightW + 0.05];
    const end: Vec2 = alongY ? [mid[0], b.minY + 0.2 + n * going] : [b.minX + 0.2 + n * going, mid[1]];
    out.push(line(mid as Vec2, end, 'A-STAIR', 'thin'));
  }
  // Direction arrow up the first flight.
  const ax = alongY ? b.minX + flightW / 2 : b.minX + 0.3;
  const ay = alongY ? b.minY + 0.3 : b.minY + flightW / 2;
  const tip: Vec2 = alongY ? [ax, b.minY + 0.2 + n * going] : [b.minX + 0.2 + n * going, ay];
  out.push(line([ax, ay], tip, 'A-STAIR', 'thin'));
  const back = alongY ? [[-0.12, -0.2], [0.12, -0.2]] : [[-0.2, -0.12], [-0.2, 0.12]];
  out.push({ kind: 'poly', rings: [[add(tip, back[0] as Vec2), tip, add(tip, back[1] as Vec2)]], closed: false, stroke: 'thin', layer: 'A-STAIR' });
  out.push(text(alongY ? [ax, ay - 0.05] : [ax - 0.05, ay], 'UP', 'A-STAIR', 0.14, 'middle'));
  return out;
}

function dimChain(points: number[], fixed: number, horizontal: boolean, offset: number): Prim[] {
  const pts = [...new Set(points.map((v) => Math.round(v * 1000) / 1000))].sort((a, b) => a - b);
  if (pts.length < 2) return [];
  const out: Prim[] = [];
  const at = (v: number): Vec2 => (horizontal ? [v, fixed + offset] : [fixed + offset, v]);
  out.push(line(at(pts[0]), at(pts[pts.length - 1]), 'A-DIMS', 'hair'));
  for (const v of pts) {
    const p = at(v);
    // Architectural tick: short 45-degree slash plus an extension line.
    out.push(line(add(p, [-0.08, -0.08]), add(p, [0.08, 0.08]), 'A-DIMS', 'thin'));
    out.push(line(horizontal ? [v, fixed + offset * 0.2] : [fixed + offset * 0.2, v], add(p, horizontal ? [0, Math.sign(offset) * 0.1] : [Math.sign(offset) * 0.1, 0]), 'A-DIMS', 'hair'));
  }
  for (let i = 0; i < pts.length - 1; i++) {
    const m = (pts[i] + pts[i + 1]) / 2, L = pts[i + 1] - pts[i];
    if (L < 0.3) continue;
    const label = fmt(L);
    const p = at(m);
    out.push(text(horizontal ? [p[0], p[1] + 0.08] : [p[0] - 0.08, p[1]], label, 'A-DIMS', 0.16, 'middle', horizontal ? {} : { rotate: 90 }));
  }
  return out;
}

export function planDrawing(project: Project, levelId: string): Drawing {
  const lvl = project.levels.find((l) => l.id === levelId)!;
  const walls = project.walls.filter((w) => w.level === levelId);
  const wallById = new Map(walls.map((w) => [w.id, w]));
  const topo = levelTopology(project, levelId);
  const prims: Prim[] = [];

  for (const r of topo.rooms) {
    const f = r.use ? FLOOR_FILL[r.use] : undefined;
    if (f) prims.push({ ...poly(r.net, 'A-FLOR', { fill: f, stroke: undefined }), rings: [r.net, ...r.netHoles] });
  }
  for (const r of topo.rooms) {
    if (/stair/i.test(r.name)) prims.push(...stairPrims(r.net));
  }
  for (const solid of wallSolids(project, levelId)) {
    prims.push({ kind: 'poly', rings: solid, closed: true, fill: 'poche', stroke: 'cut', layer: 'A-WALL' });
  }
  for (const o of project.openings) {
    const w = wallById.get(o.wall);
    if (!w) continue;
    prims.push(...(o.kind === 'door' ? doorPrims(o, w) : windowPrims(o, w)));
  }
  // The edge of the roof overhead, as on any plan cut below it.
  if (topOfBuilding(project) === levelId) for (const ring of roofEdge(project)) prims.push(poly(ring, 'A-ROOF', { stroke: 'thin', dash: 'dash' }));
  for (const r of topo.rooms) {
    prims.push(text([r.label[0], r.label[1] + 0.08], r.name, 'A-ANNO', 0.22, 'middle', { weight: 'bold' }));
    prims.push(text([r.label[0], r.label[1] - 0.26], `${r.netArea.toFixed(1)} m²`, 'A-ANNO', 0.17, 'middle'));
  }

  // Exterior dimension chains: wall junctions along the south and west faces, then overall.
  const fp = footprint(project, levelId);
  if (fp.length) {
    const b = fp.flat().reduce((acc, p) => boxAdd(acc, p), emptyBox());
    const ext = walls.filter((w) => topo.exterior.has(w.id));
    const southWalls = ext.filter((w) => { const n = topo.exterior.get(w.id)!; return n[1] < -0.9; });
    const westWalls = ext.filter((w) => { const n = topo.exterior.get(w.id)!; return n[0] < -0.9; });
    const xs: number[] = [b.minX, b.maxX];
    for (const sw of southWalls) for (const w of walls) for (const end of [w.a, w.b]) if (projectToSegment(end, sw.a, sw.b).d < 0.01) xs.push(end[0]);
    const ys: number[] = [b.minY, b.maxY];
    for (const ww of westWalls) for (const w of walls) for (const end of [w.a, w.b]) if (projectToSegment(end, ww.a, ww.b).d < 0.01) ys.push(end[1]);
    prims.push(...dimChain(xs, b.minY, true, -1.0));
    prims.push(...dimChain([b.minX, b.maxX], b.minY, true, -1.6));
    prims.push(...dimChain(ys, b.minX, false, -1.0));
    prims.push(...dimChain([b.minY, b.maxY], b.minX, false, -1.6));
  }

  return { id: `plan-${levelId}`, title: `${lvl.name} plan`, scale: 100, prims };
}

const topOfBuilding = (p: Project) => [...p.levels].sort((a, b) => b.elevation - a.elevation)[0]?.id;

/** 0.5 is written 6:12, the way roofers and truss makers do. */
export const pitchLabel = (k: number) => `${Number((k * 12).toFixed(1))}:12`;

/** The roof seen from above: every slope with its pitch and way down, over the dashed walls. */
export function roofPlanDrawing(project: Project): Drawing | null {
  const pieces = roofPieces(project), top = topOfBuilding(project);
  if (!pieces.length || !top) return null;
  const prims: Prim[] = [];
  for (const { region } of pieces) prims.push({ kind: 'poly', rings: region, closed: true, fill: 'white', stroke: 'medium', layer: 'A-ROOF' });
  for (const { region } of flatParts(project).flat.map((region) => ({ region }))) prims.push({ kind: 'poly', rings: region, closed: true, fill: 'white', stroke: 'medium', layer: 'A-ROOF' });
  // Posts are too small to show under a roof.
  for (const ring of footprint(project, top)) if (Math.abs(signedArea(ring)) > 0.5) prims.push(poly(ring, 'A-WALL', { stroke: 'thin', dash: 'dash' }));
  for (const ring of roofEdge(project)) prims.push(poly(ring, 'A-ROOF', { stroke: 'heavy' }));
  for (const { roof, plane, region } of pieces) {
    const [a, b] = plane, k = Math.hypot(a, b), size = Math.abs(signedArea(region[0]));
    if (k < 1e-6 || size < 4) continue;
    const down: Vec2 = [-a / k, -b / k], c = inside(region), tip = add(c, mul(down, 0.55)), tail = add(c, mul(down, -0.55)), side = perp(down);
    prims.push(line(tail, tip, 'A-ANNO', 'thin'), { kind: 'poly', rings: [[add(add(tip, mul(down, -0.18)), mul(side, 0.09)), tip, add(add(tip, mul(down, -0.18)), mul(side, -0.09))]], closed: false, stroke: 'thin', layer: 'A-ANNO' });
    prims.push(text(add(tail, [0.12, Math.abs(down[0]) > 0.5 ? 0.12 : 0]), pitchLabel(roof.pitch), 'A-ANNO', 0.18, 'start'));
  }
  const b = roofEdge(project).flat().reduce((acc, p) => boxAdd(acc, p), emptyBox()), w = footprint(project, top).flat().reduce((acc, p) => boxAdd(acc, p), emptyBox());
  prims.push(...dimChain([b.minX, w.minX, w.maxX, b.maxX], b.minY, true, -1.0), ...dimChain([b.minX, b.maxX], b.minY, true, -1.6));
  prims.push(...dimChain([b.minY, w.minY, w.maxY, b.maxY], b.minX, false, -1.0), ...dimChain([b.minY, b.maxY], b.minX, false, -1.6));
  return { id: 'roof-plan', title: 'Roof plan', scale: 100, prims };
}

/** The roomiest spot in a region, to write in. */
function inside(region: Vec2[][]): Vec2 {
  const b = region[0].reduce((acc, p) => boxAdd(acc, p), emptyBox());
  let best: Vec2 = region[0][0], far = -1;
  for (let i = 1; i < 24; i++) for (let j = 1; j < 24; j++) {
    const p: Vec2 = [b.minX + ((b.maxX - b.minX) * i) / 24, b.minY + ((b.maxY - b.minY) * j) / 24];
    if (!pointInPolygon(p, region[0]) || region.slice(1).some((h) => pointInPolygon(p, h))) continue;
    const near = Math.min(...region.flatMap((r) => r.map((q, m) => projectToSegment(p, q, r[(m + 1) % r.length]).d)));
    if (near > far + 1e-9) { far = near; best = p; }
  }
  return best;
}

/** Total area of a level's rooms (net) for schedules. */
export function levelArea(project: Project, levelId: string) {
  return levelTopology(project, levelId).rooms.reduce((s, r) => s + r.netArea, 0);
}

export const wallMid = (w: Wall): Vec2 => [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2];
export const segLen = (w: Wall) => dist(w.a, w.b);
