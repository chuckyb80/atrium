// Elevations and sections, derived by orthographic projection of the model.
// Hidden surfaces are handled with the painter's algorithm: faces are filled
// white and drawn far-to-near, so the result is correct on screen and on paper.
import polygonClipping, { type Polygon } from 'polygon-clipping';
import { add, dot, mul, norm, perp, sub, lineIntersection } from '../model/geometry';
import { endConnected, footprint, levelTopology, wallRect } from '../model/topology';
import { intersection, union } from '../model/clip';
import { flatParts, planeAt, riseAbove, roofPieces, ROOF_THICK, roofWalls, topOf, wallHeight, type RoofPiece, type RoofWall } from '../model/roof';
import type { Level, Opening, Project, Vec2, Wall } from '../model/types';
import { paintOrder, type Surface } from './hidden';
import { fmtLevel, line, poly, text, type Drawing, type Prim } from './types';

export type Facing = 'south' | 'north' | 'east' | 'west';
const VIEW_DIR: Record<Facing, Vec2> = { south: [0, 1], north: [0, -1], east: [-1, 0], west: [1, 0] };
const PARAPET = 0.35;

interface View { v: Vec2; u: Vec2; origin: Vec2 }
const makeView = (v: Vec2, origin: Vec2 = [0, 0]): View => ({ v, u: [v[1], -v[0]], origin });
const U = (view: View, p: Vec2) => dot(sub(p, view.origin), view.u);
const DEPTH = (view: View, p: Vec2) => dot(sub(p, view.origin), view.v);

const sortedLevels = (p: Project) => [...p.levels].sort((a, b) => a.elevation - b.elevation);
const wallTop = (p: Project, w: Wall, l: Level) => l.elevation + wallHeight(p, w, l);
/** Walls under a sloped roof end at its eave; the others carry a parapet. */
const parapet = (p: Project, w: Wall, l: Level, top?: Level) => (l === top && !underRoof(p, w) ? PARAPET : 0);
const underRoof = (p: Project, w: Wall) => (p.roofs ?? []).some((r) => { const m = mul(add(w.a, w.b), 0.5); return m[0] > r.rect[0] - 0.02 && m[0] < r.rect[2] + 0.02 && m[1] > r.rect[1] - 0.02 && m[1] < r.rect[3] + 0.02; });

/** A sloped or upright roof surface as seen from one side. Null when seen exactly edge-on. */
function slope(view: View, { plane, region }: RoofPiece, drop: number, keepBeyond = false): Omit<Surface, 'prims'> | null {
  const [a, b, c] = plane, z0 = c - drop + a * view.origin[0] + b * view.origin[1];
  const along = a * view.u[0] + b * view.u[1], away = a * view.v[0] + b * view.v[1];
  if (Math.abs(away) < 1e-6) return null;
  let rings = region;
  if (keepBeyond) {
    // Only what lies past the cut.
    const far = 1e4, o = view.origin, half: Vec2[] = [[-far, 0], [far, 0], [far, far], [-far, far]].map(([s, t]) => [o[0] + view.u[0] * s + view.v[0] * t, o[1] + view.u[1] * s + view.v[1] * t]);
    const m = intersection([region.map(shut) as Polygon], [[shut(half)]]);
    if (!m.length) return null;
    rings = m[0].map((r) => r.slice(0, -1) as Vec2[]);
  }
  return { rings: rings.map((r) => r.map((p) => [U(view, p), planeAt(plane, p) - drop] as Vec2)), depth: [-along / away, 1 / away, -z0 / away] };
}
const shut = (r: Vec2[]) => [...r, r[0]].map((p) => [p[0], p[1]] as [number, number]);

function roofWallSurface(view: View, w: RoofWall, layer: string): Surface | null {
  const d = norm(sub(w.b, w.a)), side = dot(d, view.u);
  if (Math.abs(side) < 0.2) return null;
  const ring = w.outline.map(([s, z]) => [U(view, add(w.a, mul(d, s))), z] as Vec2), prims: Prim[] = [poly(ring, layer, { fill: w.kind === 'glass' ? 'glass' : 'white', stroke: 'thin' })];
  if (w.kind === 'glass') {
    const s = w.outline.map((q) => q[0]), s0 = Math.min(...s), s1 = Math.max(...s), n = Math.max(2, Math.round((s1 - s0) / 1.6 / 2) * 2);
    for (let i = 1; i < n; i++) {
      const x = s0 + ((s1 - s0) * i) / n, z = Math.max(...crossings(w.outline, x));
      if (z - w.roof.eave > 0.35) prims.push(line([U(view, add(w.a, mul(d, x))), w.roof.eave], [U(view, add(w.a, mul(d, x))), z], layer, 'thin'));
    }
  }
  const da = DEPTH(view, w.a), slopeU = (DEPTH(view, w.b) - da) / (U(view, w.b) - U(view, w.a));
  return { rings: [ring], depth: [slopeU, 0, da - slopeU * U(view, w.a)], prims };
}
/** Heights at which an upright line at s meets an outline. */
function crossings(outline: Vec2[], s: number): number[] {
  return outline.flatMap((p, i) => { const q = outline[(i + 1) % outline.length]; return (p[0] - s) * (q[0] - s) <= 0 && Math.abs(p[0] - q[0]) > 1e-9 ? [p[1] + ((q[1] - p[1]) * (s - p[0])) / (q[0] - p[0])] : []; });
}

/** Everything a sloped roof adds to a view: slopes, their front edges, and the walls below them. */
function roofSurfaces(view: View, project: Project, layer: string, beyond = false): Surface[] {
  const out: Surface[] = [];
  for (const piece of roofPieces(project)) {
    const s = slope(view, piece, 0, beyond);
    if (s) out.push({ ...s, prims: [{ kind: 'poly', rings: s.rings, closed: true, fill: 'white', stroke: beyond ? 'thin' : 'medium', layer }] });
    if (beyond) { const u = slope(view, piece, ROOF_THICK, true); if (u) out.push({ ...u, prims: [{ kind: 'poly', rings: u.rings, closed: true, fill: 'white', stroke: 'thin', layer }] }); }
    for (const ring of piece.region) ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length], d = norm(sub(q, p)), n: Vec2 = [d[1], -d[0]];
      if (dot(n, view.v) > -0.2 || (beyond && Math.min(DEPTH(view, p), DEPTH(view, q)) < 0)) return;
      const up = U(view, p), uq = U(view, q), zp = planeAt(piece.plane, p), zq = planeAt(piece.plane, q), dp = DEPTH(view, p), k = (DEPTH(view, q) - dp) / (uq - up);
      const edge: Vec2[] = [[up, zp - ROOF_THICK], [uq, zq - ROOF_THICK], [uq, zq], [up, zp]];
      out.push({ rings: [edge], depth: [k, 0, dp - k * up], prims: [poly(edge, layer, { fill: 'white', stroke: 'thin' })] });
    });
  }
  for (const w of roofWalls(project)) {
    const facing = dot(perp(norm(sub(w.b, w.a))), view.v) > 0.2;
    if (beyond ? Math.min(DEPTH(view, w.a), DEPTH(view, w.b)) < 0 : !facing) continue;
    const s = roofWallSurface(view, w, layer);
    if (s) out.push(s);
  }
  return out;
}

interface Face { u0: number; u1: number; depth: number; z0: number; z1: number; wall: Wall; level: Level; n: Vec2 }

function faceOf(view: View, w: Wall, n: Vec2, level: Level, walls: Wall[], z1: number): Face {
  const d = norm(sub(w.b, w.a));
  const h = w.thickness / 2;
  const a = add(sub(w.a, mul(d, endConnected(w, w.a, walls) ? h : 0)), mul(n, h));
  const b = add(add(w.b, mul(d, endConnected(w, w.b, walls) ? h : 0)), mul(n, h));
  const ua = U(view, a), ub = U(view, b);
  return { u0: Math.min(ua, ub), u1: Math.max(ua, ub), depth: (DEPTH(view, a) + DEPTH(view, b)) / 2, z0: level.elevation, z1, wall: w, level, n };
}

function openingPrims(view: View, o: Opening, w: Wall, level: Level, layer: string, detailed: boolean): Prim[] {
  const d = norm(sub(w.b, w.a));
  const c = add(w.a, mul(d, o.offset));
  const ua = U(view, add(c, mul(d, -o.width / 2))), ub = U(view, add(c, mul(d, o.width / 2)));
  const u0 = Math.min(ua, ub), u1 = Math.max(ua, ub);
  const z0 = level.elevation + o.sill, z1 = z0 + o.height;
  const out: Prim[] = [poly([[u0, z0], [u1, z0], [u1, z1], [u0, z1]], layer, { fill: o.kind === 'window' && detailed ? 'glass' : 'white', stroke: detailed ? 'medium' : 'thin' })];
  if (!detailed) return out;
  const f = 0.06;
  if (o.kind === 'window') {
    out.push(poly([[u0 + f, z0 + f], [u1 - f, z0 + f], [u1 - f, z1 - f], [u0 + f, z1 - f]], layer, { stroke: 'hair' }));
    const panels = o.panels ?? 1;
    for (let i = 1; i < panels; i++) {
      const u = u0 + ((u1 - u0) * i) / panels;
      out.push(line([u, z0 + f], [u, z1 - f], layer, 'thin'));
    }
    out.push(poly([[u0 - 0.04, z0 - 0.05], [u1 + 0.04, z0 - 0.05], [u1 + 0.04, z0], [u0 - 0.04, z0]], layer, { stroke: 'thin', fill: 'white' }));
  } else if (o.style === 'overhead') {
    for (let i = 1; i < 4; i++) out.push(line([u0, z0 + (o.height * i) / 4], [u1, z0 + (o.height * i) / 4], layer, 'hair'));
  } else if (o.style === 'slide') {
    out[0] = poly([[u0, z0], [u1, z0], [u1, z1], [u0, z1]], layer, { fill: 'glass', stroke: 'medium' });
    const n = Math.max(2, o.panels ?? 2);
    for (let i = 1; i < n; i++) out.push(line([u0 + ((u1 - u0) * i) / n, z0], [u0 + ((u1 - u0) * i) / n, z1], layer, 'thin'));
    // An arrow along the pane that slides.
    const m = u0 + (u1 - u0) / (2 * n), z = (z0 + z1) / 2;
    out.push({ kind: 'poly', rings: [[[m - 0.2, z], [m + 0.2, z], [m + 0.1, z + 0.07]]], closed: false, stroke: 'hair', layer });
  } else {
    out.push(poly([[u0 + f, z0], [u1 - f, z0], [u1 - f, z1 - f], [u0 + f, z1 - f]], layer, { stroke: 'hair' }));
    const hu = (o.hinge ?? 'start') === 'start' ? u0 + f : u1 - f;
    const ou = hu === u0 + f ? u1 - f : u0 + f;
    // Opening-direction chevron (apex on the hinge side, by convention).
    out.push({ kind: 'poly', rings: [[[ou, z0], [hu, (z0 + z1 - f) / 2], [ou, z1 - f]]], closed: false, stroke: 'hair', dash: 'dash', layer });
  }
  return out;
}

function groundAndLevels(prims: Prim[], levels: Level[], uMin: number, uMax: number, top: number, walls: number[] = []) {
  prims.push(poly([[uMin - 2, -0.6], [uMax + 2, -0.6], [uMax + 2, 0], [uMin - 2, 0]], 'C-TOPO', { fill: 'ground', stroke: undefined }));
  prims.push(line([uMin - 2, 0], [uMax + 2, 0], 'C-TOPO', 'cut'));
  const x = uMax + 1.2;
  const marks = [...levels.map((l) => ({ z: l.elevation, label: l.name })), ...walls.map((z) => ({ z, label: 'Wall top' })), { z: top, label: walls.length ? 'Ridge' : 'Roof' }];
  for (const m of marks) {
    prims.push(line([uMax + 0.3, m.z], [x + 2.2, m.z], 'A-LEVEL', 'hair', 'dash'));
    prims.push({ kind: 'poly', rings: [[[x, m.z], [x + 0.15, m.z + 0.15], [x - 0.15, m.z + 0.15]]], closed: true, stroke: 'thin', fill: 'white', layer: 'A-LEVEL' });
    prims.push(text([x + 0.3, m.z + 0.08], `${m.label} ${fmtLevel(m.z)}`, 'A-LEVEL', 0.18, 'start'));
  }
}

export function elevationDrawing(project: Project, facing: Facing): Drawing {
  const view = makeView(VIEW_DIR[facing]);
  const levels = sortedLevels(project);
  const faces: Face[] = [];
  const topLevel = levels.at(-1);
  for (const level of levels) {
    const walls = project.walls.filter((w) => w.level === level.id);
    const topo = levelTopology(project, level.id);
    for (const w of walls) {
      const n = topo.exterior.get(w.id);
      if (!n || dot(n, view.v) > -0.2) continue;
      const z1 = wallTop(project, w, level) + parapet(project, w, level, topLevel);
      faces.push(faceOf(view, w, n, level, walls, z1));
    }
    for (const w of walls) {
      const r = topo.exterior.has(w.id) ? null : riseAbove(project, w, level);
      if (r && dot(r.out, view.v) < -0.2) faces.push({ ...faceOf(view, w, r.out, level, walls, wallTop(project, w, level)), z0: level.elevation + r.from });
    }
  }
  if (project.roofs?.length && topLevel) return slopedElevation(project, facing, view, faces, levels);
  faces.sort((a, b) => b.depth - a.depth);
  const prims: Prim[] = [];
  let uMin = Infinity, uMax = -Infinity, top = 0;
  for (const f of faces) {
    uMin = Math.min(uMin, f.u0); uMax = Math.max(uMax, f.u1);
    top = Math.max(top, f.z1);
    prims.push(poly([[f.u0, f.z0], [f.u1, f.z0], [f.u1, f.z1], [f.u0, f.z1]], 'A-ELEV', { fill: 'white', stroke: 'medium' }));
    // Floor-line string course at each level, and the roof line under the parapet.
    if (f.level.elevation > 0) prims.push(line([f.u0, f.z0], [f.u1, f.z0], 'A-ELEV', 'thin'));
    if (f.level === topLevel) prims.push(line([f.u0, f.z1 - PARAPET], [f.u1, f.z1 - PARAPET], 'A-ELEV', 'hair', 'dash'));
    for (const o of project.openings.filter((o) => o.wall === f.wall.id)) prims.push(...openingPrims(view, o, f.wall, f.level, 'A-ELEV', true));
  }
  if (!faces.length) return { id: `elev-${facing}`, title: `${cap(facing)} elevation`, scale: 100, prims };
  // Silhouette: heavier outline around the whole elevation.
  const sil = polygonClipping.union(...(faces.map((f) => [[[f.u0, f.z0], [f.u1, f.z0], [f.u1, f.z1], [f.u0, f.z1], [f.u0, f.z0]]]) as [Polygon, ...Polygon[]]));
  for (const p of sil) prims.push({ kind: 'poly', rings: [p[0].slice(0, -1) as Vec2[]], closed: true, stroke: 'heavy', layer: 'A-ELEV' });
  groundAndLevels(prims, levels, uMin, uMax, top - PARAPET);
  return { id: `elev-${facing}`, title: `${cap(facing)} elevation`, scale: 100, prims };
}

function slopedElevation(project: Project, facing: Facing, view: View, faces: Face[], levels: Level[]): Drawing {
  const surfaces: Surface[] = faces.map((f) => ({
    rings: [[[f.u0, f.z0], [f.u1, f.z0], [f.u1, f.z1], [f.u0, f.z1]]], depth: [0, 0, f.depth],
    prims: [poly([[f.u0, f.z0], [f.u1, f.z0], [f.u1, f.z1], [f.u0, f.z1]], 'A-ELEV', { fill: 'white', stroke: 'thin' }), ...project.openings.filter((o) => o.wall === f.wall.id && f.z0 <= f.level.elevation).flatMap((o) => openingPrims(view, o, f.wall, f.level, 'A-ELEV', true))],
  }));
  surfaces.push(...roofSurfaces(view, project, 'A-ELEV'));
  const prims = paintOrder(surfaces).flatMap((s) => s.prims);
  const us = surfaces.flatMap((s) => s.rings[0].map((p) => p[0]));
  for (const p of union(surfaces.map((s) => s.rings.map(shut) as Polygon))) prims.push({ kind: 'poly', rings: [p[0].slice(0, -1) as Vec2[]], closed: true, stroke: 'heavy', layer: 'A-ELEV' });
  groundAndLevels(prims, levels, Math.min(...us), Math.max(...us), topOf(project), eaves(project));
  return { id: `elev-${facing}`, title: `${cap(facing)} elevation`, scale: 100, prims };
}
/** Different wall-top heights, lowest first. */
const eaves = (p: Project) => [...new Set((p.roofs ?? []).map((r) => Math.round(r.eave * 1000) / 1000))].sort((a, b) => a - b);

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export interface SectionCut { id: string; name: string; axis: 'x' | 'y'; at: number; look: 1 | -1 }

/** Parameters along the cut line where it crosses a polygon's boundary, paired into inside intervals. */
function lineIntervals(view: View, ...rings: Vec2[][]): [number, number][] {
  const lp = view.origin, ld = view.u;
  const ts: number[] = [];
  for (const ringPts of rings) for (let i = 0; i < ringPts.length; i++) {
    const a = ringPts[i], b = ringPts[(i + 1) % ringPts.length];
    const da = DEPTH(view, a), db = DEPTH(view, b);
    if ((da > 0) === (db > 0) || Math.abs(da - db) < 1e-12) continue;
    const x = lineIntersection(lp, ld, a, sub(b, a));
    if (x) ts.push(U(view, x));
  }
  ts.sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < ts.length; i += 2) out.push([ts[i], ts[i + 1]]);
  return out;
}

export function sectionDrawing(project: Project, cut: SectionCut): Drawing {
  const v: Vec2 = cut.axis === 'y' ? [0, cut.look] : [cut.look, 0];
  const origin: Vec2 = cut.axis === 'y' ? [0, cut.at] : [cut.at, 0];
  const view = makeView(v, origin);
  const levels = sortedLevels(project);
  const top = levels.at(-1);
  const cutPolys: Polygon[] = [];
  const beyond: Face[] = [];
  const rect = (u0: number, u1: number, z0: number, z1: number): Polygon => [[[u0, z0], [u1, z0], [u1, z1], [u0, z1], [u0, z0]]];
  let uMin = Infinity, uMax = -Infinity;

  for (const level of levels) {
    const walls = project.walls.filter((w) => w.level === level.id);
    for (const w of walls) {
      const r = wallRect(w, walls);
      const iv = lineIntervals(view, r);
      const zTop = wallTop(project, w, level) + parapet(project, w, level, top);
      if (iv.length) {
        const [u0, u1] = iv[0];
        uMin = Math.min(uMin, u0); uMax = Math.max(uMax, u1);
        // Where along the wall the cut passes, to find openings it slices through.
        const d = norm(sub(w.b, w.a));
        const q = lineIntersection(view.origin, view.u, w.a, d);
        const s = q ? dot(sub(q, w.a), d) : -1;
        const hit = project.openings.find((o) => o.wall === w.id && Math.abs(s - o.offset) < o.width / 2);
        if (hit) {
          if (hit.sill > 0) cutPolys.push(rect(u0, u1, level.elevation, level.elevation + hit.sill));
          cutPolys.push(rect(u0, u1, level.elevation + hit.sill + hit.height, zTop));
        } else cutPolys.push(rect(u0, u1, level.elevation, zTop));
        continue;
      }
      // Not cut: draw the face turned towards the viewer when the wall lies beyond the cut plane.
      const n = perp(norm(sub(w.b, w.a)));
      const facing = dot(n, view.v) < 0 ? n : mul(n, -1);
      if (Math.abs(dot(facing, view.v)) < 0.2) continue;
      const f = faceOf(view, w, facing, level, walls, zTop);
      if (f.depth > 0) beyond.push(f);
    }
    // Floor slab under this level.
    for (const ringPts of footprint(project, level.id)) {
      for (const [u0, u1] of lineIntervals(view, ringPts)) cutPolys.push(rect(u0, u1, level.elevation - level.slab, level.elevation));
    }
  }
  if (top) {
    const roofZ = top.elevation + top.height, { flat, ceilings } = flatParts(project);
    for (const region of flat) for (const [u0, u1] of lineIntervals(view, ...region)) cutPolys.push(rect(u0, u1, roofZ - top.slab, roofZ));
    for (const { z, region } of ceilings) for (const [u0, u1] of lineIntervals(view, ...region)) cutPolys.push(rect(u0, u1, z - 0.015, z + 0.015));
    const at = (u: number): Vec2 => add(view.origin, mul(view.u, u));
    for (const { plane, region } of roofPieces(project)) for (const [u0, u1] of lineIntervals(view, ...region)) {
      if (u1 - u0 < 1e-3) continue;
      const a = planeAt(plane, at(u0)), b = planeAt(plane, at(u1));
      cutPolys.push([[[u0, a - ROOF_THICK], [u1, b - ROOF_THICK], [u1, b], [u0, a], [u0, a - ROOF_THICK]]]);
    }
    for (const w of roofWalls(project)) {
      const d = norm(sub(w.b, w.a)), n = perp(d), body = [w.a, w.b, add(w.b, mul(n, 0.14)), add(w.a, mul(n, 0.14))];
      if (Math.abs(dot(d, view.u)) > 0.2) continue;
      for (const [u0, u1] of lineIntervals(view, body)) {
        const zs = crossings(w.outline, dot(sub(at((u0 + u1) / 2), w.a), d));
        if (zs.length > 1) cutPolys.push(rect(u0, u1, Math.min(...zs), Math.max(...zs)));
      }
    }
  }
  const prims: Prim[] = [];
  if (project.roofs?.length) {
    const seen: Surface[] = beyond.map((f) => ({
      rings: [[[f.u0, f.z0], [f.u1, f.z0], [f.u1, f.z1], [f.u0, f.z1]]], depth: [0, 0, f.depth],
      prims: [poly([[f.u0, f.z0], [f.u1, f.z0], [f.u1, f.z1], [f.u0, f.z1]], 'A-BEYOND', { fill: 'white', stroke: 'thin' }), ...project.openings.filter((o) => o.wall === f.wall.id).flatMap((o) => openingPrims(view, o, f.wall, f.level, 'A-BEYOND', false))],
    }));
    prims.push(...paintOrder([...seen, ...roofSurfaces(view, project, 'A-BEYOND', true)]).flatMap((s) => s.prims));
    beyond.length = 0;
  }
  beyond.sort((a, b) => b.depth - a.depth);
  for (const f of beyond) {
    prims.push(poly([[f.u0, f.z0], [f.u1, f.z0], [f.u1, f.z1], [f.u0, f.z1]], 'A-BEYOND', { fill: 'white', stroke: 'thin' }));
    for (const o of project.openings.filter((o) => o.wall === f.wall.id)) prims.push(...openingPrims(view, o, f.wall, f.level, 'A-BEYOND', false));
  }
  if (cutPolys.length) {
    const merged = union(cutPolys);
    for (const p of merged) {
      prims.push({ kind: 'poly', rings: p.map((r) => r.slice(0, -1) as Vec2[]), closed: true, fill: 'poche', stroke: 'cut', layer: 'A-WALL' });
    }
  }
  if (Number.isFinite(uMin)) groundAndLevels(prims, levels, uMin, uMax, project.roofs?.length ? topOf(project) : top ? top.elevation + top.height : 0, eaves(project));
  return { id: `section-${cut.id}`, title: `Section ${cut.name}`, scale: 100, prims };
}

/** Default cuts: one through the middle each way, looking north and east. */
export function defaultSections(project: Project): SectionCut[] {
  const ground = sortedLevels(project)[0];
  if (!ground) return [];
  const fp = footprint(project, ground.id).flat();
  if (!fp.length) return [];
  const xs = fp.map((p) => p[0]), ys = fp.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  // Cut through the stair if there is one: it is the most informative section.
  const stair = levelTopology(project, ground.id).rooms.find((r) => /stair/i.test(r.name));
  const cy = stair ? stair.label[1] : (Math.min(...ys) + Math.max(...ys)) / 2;
  const sx = stair ? stair.label[0] : cx;
  return [
    { id: 'AA', name: 'A–A', axis: 'y', at: Math.round(cy * 20) / 20 + 0.01, look: 1 },
    { id: 'BB', name: 'B–B', axis: 'x', at: Math.round(sx * 20) / 20 + 0.01, look: 1 },
  ];
}


