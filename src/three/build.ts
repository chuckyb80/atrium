// Builds a three.js scene graph from the model. Plan (x, y) maps to three (x, -z);
// three's +y is up. Walls are split into solid pieces around openings rather than
// boolean-cut, which is exact for rectangular openings and fast to rebuild live.
import * as THREE from 'three';
import { add, dot, mul, norm, perp, projectToSegment, sub } from '../model/geometry';
import { flatParts, planeAt, roofPieces, ROOF_THICK, roofWalls, riseAbove, wallHeight, type RoofPiece, type RoofWall } from '../model/roof';
import { intersection } from '../model/clip';
import { endConnected, footprint, levelTopology } from '../model/topology';
import type { Project, Vec2 } from '../model/types';
import { GRAVEL, LEAVES, pavingMeshes, woodsMesh } from './woods';

export const MATERIALS = {
  wall: new THREE.MeshStandardMaterial({ color: 0xf1efe9, roughness: 0.9 }),
  wallExt: new THREE.MeshStandardMaterial({ color: 0xe9e4da, roughness: 0.95 }),
  slab: new THREE.MeshStandardMaterial({ color: 0xc9c6bf, roughness: 0.95 }),
  floor: new THREE.MeshStandardMaterial({ color: 0xd8c8a8, roughness: 0.8 }),
  wet: new THREE.MeshStandardMaterial({ color: 0xdfe4e6, roughness: 0.6 }),
  glass: new THREE.MeshPhysicalMaterial({ color: 0x9fc4d8, roughness: 0.05, transmission: 0.6, transparent: true, opacity: 0.45 }),
  frame: new THREE.MeshStandardMaterial({ color: 0x3c3f42, roughness: 0.5 }),
  door: new THREE.MeshStandardMaterial({ color: 0xa47e55, roughness: 0.7 }),
  roof: new THREE.MeshStandardMaterial({ color: 0x4a4d50, roughness: 0.75 }),
  ceiling: new THREE.MeshStandardMaterial({ color: 0xf6f5f1, roughness: 0.95 }),
  garageDoor: new THREE.MeshStandardMaterial({ color: 0xd9d6cf, roughness: 0.7 }),
  edge: new THREE.LineBasicMaterial({ color: 0x2a2a2a, transparent: true, opacity: 0.35 }),
};

// Names travel with glTF, so other tools can swap in their own materials.
for (const [k, m] of Object.entries(MATERIALS)) m.name = `Atrium_${k[0].toUpperCase()}${k.slice(1)}`;

/** The same materials in the project's own outside colours. Kept, so a live rebuild does not make new ones each time. */
const tinted = new Map<string, THREE.MeshStandardMaterial>();
function palette(project: Project) {
  const f = project.finish ?? {}, tint = (m: THREE.MeshStandardMaterial, colour?: string) => {
    if (!colour) return m;
    const key = m.name + colour;
    if (!tinted.has(key)) { const c = m.clone(); c.color.set(colour); tinted.set(key, c); }
    return tinted.get(key)!;
  };
  return { ...MATERIALS, wallExt: tint(MATERIALS.wallExt, f.siding), roof: tint(MATERIALS.roof, f.roof), frame: tint(MATERIALS.frame, f.trim), garageDoor: tint(MATERIALS.garageDoor, f.garageDoor) };
}
type Palette = ReturnType<typeof palette>;

/** The solid colours by material name, linear 0-1, for tools that keep materials of their own. */
export const materialColours = (project: Project): Record<string, [number, number, number]> => Object.fromEntries(
  [...Object.values(palette(project)), LEAVES, GRAVEL].flatMap((m) => (m instanceof THREE.MeshStandardMaterial && !m.transparent ? [[m.name, m.color.toArray().map((v) => Math.round(v * 1e4) / 1e4) as [number, number, number]]] : [])));

const P = (v: Vec2, y: number) => new THREE.Vector3(v[0], y, -v[1]);

function box(len: number, height: number, depth: number, mat: THREE.Material | THREE.Material[], center: Vec2, y: number, angle: number, edges = true) {
  const geo = new THREE.BoxGeometry(len, height, depth);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(P(center, y + height / 2));
  mesh.rotation.y = angle;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  if (edges) mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), MATERIALS.edge));
  return mesh;
}

function slabMesh(rings: Vec2[], y: number, t: number, mat: THREE.Material, holes: Vec2[][] = []) {
  const shape = new THREE.Shape(rings.map((p) => new THREE.Vector2(p[0], p[1])));
  shape.holes = holes.map((h) => new THREE.Path(h.map((p) => new THREE.Vector2(p[0], p[1]))));
  const geo = new THREE.ExtrudeGeometry(shape, { depth: t, bevelEnabled: false });
  // Shape is in plan XY; rotate so plan y becomes -z and extrusion goes up.
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = y;
  mesh.receiveShadow = true;
  mesh.castShadow = true;
  mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), MATERIALS.edge));
  return mesh;
}

/** A solid from flat faces, each a ring of corners seen from outside, with any holes. */
function solid(faces: { rings: THREE.Vector3[][]; normal: THREE.Vector3 }[], mat: THREE.Material, crease = 1) {
  const pos: number[] = [], nor: number[] = [];
  for (const { rings, normal } of faces) {
    // Flatten onto the face, cut into triangles, and turn each to look outwards.
    const u = new THREE.Vector3().subVectors(rings[0][1], rings[0][0]).normalize(), v = new THREE.Vector3().crossVectors(normal, u);
    const flat = rings.map((r) => r.map((p) => new THREE.Vector2(p.dot(u), p.dot(v))));
    if (!THREE.ShapeUtils.isClockWise(flat[0])) { /* already the right way round */ } else { flat[0].reverse(); rings[0] = [...rings[0]].reverse(); }
    for (let h = 1; h < flat.length; h++) if (!THREE.ShapeUtils.isClockWise(flat[h])) { flat[h].reverse(); rings[h] = [...rings[h]].reverse(); }
    const all = rings.flat();
    for (const t of THREE.ShapeUtils.triangulateShape(flat[0], flat.slice(1))) for (const i of t) { pos.push(all[i].x, all[i].y, all[i].z); nor.push(normal.x, normal.y, normal.z); }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = mesh.receiveShadow = true;
  if (crease) mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 20), MATERIALS.edge));
  return mesh;
}

/** One visible piece of roof, as thick as a real one. */
function roofMesh({ plane, region }: RoofPiece, m: Palette) {
  const up = new THREE.Vector3(-plane[0], 1, plane[1]).normalize(), at = (p: Vec2, drop: number) => P(p, planeAt(plane, p) - drop);
  const sides = region.flatMap((ring) => ring.map((p, i) => {
    const q = ring[(i + 1) % ring.length], n = norm(sub(q, p));
    return { rings: [[at(p, ROOF_THICK), at(q, ROOF_THICK), at(q, 0), at(p, 0)]], normal: new THREE.Vector3(n[1], 0, n[0]) };
  }));
  const g = new THREE.Group();
  const top = solid([{ rings: region.map((r) => r.map((p) => at(p, 0))), normal: up }, ...sides], m.roof), under = solid([{ rings: region.map((r) => r.map((p) => at(p, ROOF_THICK))), normal: up.clone().negate() }], m.ceiling, 0);
  top.name = 'Roof'; under.name = 'Roof underside';
  g.add(top, under);
  return g;
}

/** A gable, a heel or the end of a vault: a flat outline standing on the wall tops. */
function roofWallMeshes(w: RoofWall, m: Palette): THREE.Object3D[] {
  const d = norm(sub(w.b, w.a)), inward = perp(d);
  const slab = (outline: Vec2[], from: number, to: number, mat: THREE.Material, name: string) => {
    const pt = (q: Vec2, off: number) => P(add(add(w.a, mul(d, q[0])), mul(inward, off)), q[1]);
    const out = new THREE.Vector3(-inward[0], 0, inward[1]);
    const mesh = solid([
      { rings: [outline.map((q) => pt(q, from))], normal: out }, { rings: [outline.map((q) => pt(q, to))], normal: out.clone().negate() },
      ...outline.map((q, i) => {
        const r = outline[(i + 1) % outline.length], e = norm(sub(r, q));
        return { rings: [[pt(q, from), pt(r, from), pt(r, to), pt(q, to)]], normal: new THREE.Vector3(d[0] * e[1], -e[0], -d[1] * e[1]) };
      }),
    ], mat);
    mesh.name = name;
    return mesh;
  };
  if (w.kind === 'inside') {
    // Short of the outside walls at both ends, or its plaster would show through the siding.
    const s = w.outline.map((q) => q[0]), lo = Math.min(...s) + 0.08, hi = Math.max(...s) - 0.08, ring = [...w.outline, w.outline[0]].map((q) => [q[0], q[1]] as [number, number]);
    return intersection([[ring]], [[[[lo, -99], [hi, -99], [hi, 999], [lo, 999], [lo, -99]]]]).map((p) => slab(p[0].slice(0, -1).map((q) => [q[0], q[1]] as Vec2), 0, 0.14, m.wall, 'Vault end'));
  }
  if (w.kind !== 'glass') return [slab(w.outline, 0, 0.14, m.wallExt, 'Gable')];
  const s = w.outline.map((q) => q[0]), s0 = Math.min(...s), s1 = Math.max(...s), z0 = w.roof.eave, peak = w.outline.reduce((p, q) => (q[1] > p[1] ? q : p));
  const roofAt = (x: number) => {
    // The outline goes along the bottom, then back over the top.
    for (let i = 1; i < w.outline.length; i++) { const a = w.outline[i], b = w.outline[(i + 1) % w.outline.length]; if (a[1] === z0 && b[1] === z0) continue; if ((a[0] - x) * (b[0] - x) <= 0 && Math.abs(a[0] - b[0]) > 1e-9) return a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]); }
    return z0;
  };
  const F = 0.09, BEAM = 0.2, mid: Vec2 = [(s0 + s1) / 2, z0 + 0.3];
  const out: THREE.Object3D[] = [slab(w.outline.map((q) => { const v = sub(q, mid), L = Math.hypot(v[0], v[1]); return add(mid, mul(v, Math.max(0, L - 0.03) / L)); }), 0.07, 0.09, m.glass, 'Gable glass')];
  const bar = (o: Vec2[]) => out.push(slab(o, 0.02, 0.14, m.frame, 'Gable frame'));
  bar([[s0, z0], [s1, z0], [s1, z0 + 0.01], [s1 - 0.01, Math.min(z0 + BEAM, roofAt(s1 - 0.01))], [s0 + 0.01, Math.min(z0 + BEAM, roofAt(s0 + 0.01))], [s0, z0 + 0.01]]);
  for (const [a, b] of [[s0, peak[0]], [peak[0], s1]]) bar([[a, Math.max(z0, roofAt(a) - 0.14)], [b, Math.max(z0, roofAt(b) - 0.14)], [b, roofAt(b)], [a, roofAt(a)]]);
  const n = Math.max(2, Math.round((s1 - s0) / 1.6 / 2) * 2);
  for (let i = 1; i < n; i++) { const x = s0 + ((s1 - s0) * i) / n; if (roofAt(x) - z0 > 0.35) bar([[x - F / 2, z0 + 0.1], [x + F / 2, z0 + 0.1], [x + F / 2, roofAt(x + F / 2)], ...(Math.abs(x - peak[0]) < F / 2 ? [peak as Vec2] : []), [x - F / 2, roofAt(x - F / 2)]]); }
  return out;
}

export interface BuildOptions {
  upToLevel?: string;
  roof?: boolean;
  floors?: boolean;
  /** Swing the inside doors open, for walking through. */
  openDoors?: boolean;
  /** Stand trees where the site has woods, and lay its driveways and patios. */
  woods?: boolean;
}

export function buildModel(project: Project, opts: BuildOptions = {}): THREE.Group {
  const root = new THREE.Group(), m = palette(project);
  root.name = project.name;
  const levels = [...project.levels].sort((a, b) => a.elevation - b.elevation);
  const cutIdx = opts.upToLevel ? levels.findIndex((l) => l.id === opts.upToLevel) : levels.length - 1;
  levels.forEach((level, li) => {
    if (li > cutIdx) return;
    const g = new THREE.Group();
    g.name = level.name;
    const walls = project.walls.filter((w) => w.level === level.id);
    const topo = levelTopology(project, level.id);
    for (const w of walls) {
      const d = norm(sub(w.b, w.a));
      const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
      // An inside wall stops just short of an outside wall's face. Level with it, its plaster would flicker through the siding.
      const reach = (p: Vec2) => (endConnected(w, p, walls) ? w.thickness / 2 - (!topo.exterior.has(w.id) && walls.some((x) => x !== w && topo.exterior.has(x.id) && projectToSegment(p, x.a, x.b).d < 0.02) ? 0.01 : 0) : 0);
      const ea = reach(w.a), eb = reach(w.b);
      // Walls stop under the slab above. Running them through it puts two faces in the same plane, which flickers.
      const H = wallHeight(project, w, level, level.height - (levels[li + 1] ?? level).slab);
      const angle = Math.atan2(d[1], d[0]);
      // Siding outside, plaster inside. A box's faces run: end, start, top, bottom, right of a-b, left of a-b.
      const n = topo.exterior.get(w.id), right = perp(d).map((v) => -v) as Vec2;
      const post = L < 0.4 && !ea && !eb;
      // The end of a wall shows siding only where it is flush with the outside of the wall it meets.
      const cap = (p: Vec2, dir: Vec2, upper: boolean) => {
        const met = walls.filter((x) => x !== w && projectToSegment(p, x.a, x.b).d < 0.02);
        return met.length ? met.some((x) => [topo.exterior.get(x.id), upper || n ? riseAbove(project, x, level)?.out : undefined].some((o) => o && dot(o, dir) > 0.5)) : !!n || upper;
      };
      const skin = (first: boolean, last: boolean, side = n, upper = false) => post ? m.frame : side ? [last && cap(w.b, d, upper) ? m.wallExt : m.wall, first && cap(w.a, mul(d, -1), upper) ? m.wallExt : m.wall, m.wall, m.wall, dot(side, right) > 0 ? m.wallExt : m.wall, dot(side, right) > 0 ? m.wall : m.wallExt] : m.wall;
      // An inside wall that rises past the roof next door shows its siding there.
      const rise = n ? null : riseAbove(project, w, level), step = rise?.from ?? null;
      const at = (s: number): Vec2 => add(w.a, mul(d, s));
      const ops = project.openings.filter((o) => o.wall === w.id).sort((a, b) => a.offset - b.offset);
      let s = -ea;
      const piece = (s0: number, s1: number, y0: number, y1: number) => {
        if (s1 - s0 < 1e-3 || y1 - y0 < 1e-3) return;
        const first = s0 <= -ea + 1e-6, last = s1 >= L + eb - 1e-6;
        if (step !== null && y0 < step && y1 > step) { piece(s0, s1, y0, step); piece(s0, s1, step, y1); return; }
        const mats = step !== null && y0 >= step ? skin(first, last, rise!.out, true) : skin(first, last);
        const b = box(s1 - s0, y1 - y0, w.thickness, mats, at((s0 + s1) / 2), level.elevation + y0, angle);
        b.name = 'Wall';
        g.add(b);
      };
      const part = (name: string, ...a: Parameters<typeof box>) => { const b = box(...a); b.name = name; g.add(b); };
      for (const o of ops) {
        const o0 = o.offset - o.width / 2, o1 = o.offset + o.width / 2;
        piece(s, o0, 0, H);
        // Let in a hair at the sides, so no light shows through the joints.
        piece(o0 - 0.002, o1 + 0.002, 0, o.sill);
        piece(o0 - 0.002, o1 + 0.002, Math.min(H, o.sill + o.height), H);
        const c = at(o.offset);
        const z = level.elevation + o.sill;
        if (n) {
          // Trim round the outside of the opening, standing a little proud of the siding.
          const deep = w.thickness / 2 + 0.015, off = add(c, mul(n, deep / 2));
          for (const s of [-1, 1]) part('Trim', 0.05, o.height, deep, m.frame, add(off, mul(d, s * (o.width / 2 - 0.025))), z, angle, false);
          part('Trim', o.width - 0.1, 0.05, deep, m.frame, off, z + o.height - 0.05, angle, false);
        }
        /** Upright bars at the sides and between panes, with a rail at the top and bottom. */
        const frame = (panes: number, depth: number, name = 'Frame') => {
          for (let i = 0; i <= panes; i++) part(name, 0.06, o.height, depth, m.frame, at(o0 + 0.03 + ((o.width - 0.06) * i) / panes), z, angle, false);
          for (const y of [0, o.height - 0.06]) part(name, o.width - 0.12, 0.06, depth - 0.01, m.frame, c, z + y, angle, false);
        };
        if (o.kind === 'window') {
          part('Glass', o.width - 0.04, o.height - 0.04, 0.03, m.glass, c, z + 0.02, angle, false);
          part('Sill', o.width, 0.05, w.thickness + 0.04, m.frame, c, z - 0.045, angle, false);
          frame(o.panels ?? 1, 0.08);
        } else if (o.style === 'slide') {
          part('Door glass', o.width - 0.04, o.height - 0.04, 0.03, m.glass, c, z + 0.02, angle, false);
          frame(Math.max(2, o.panels ?? 2), 0.08, 'Door frame');
        } else if (o.style === 'overhead') {
          // Four sections with a shadow line between them, set back a little from the outside.
          const back = n ? mul(n, 0.03) : ([0, 0] as Vec2), hS = o.height / 4;
          for (let i = 0; i < 4; i++) part('Garage door', o.width - 0.02, hS - 0.015, 0.05, m.garageDoor, add(c, back), z + i * hS, angle, false);
          part('Garage door back', o.width - 0.04, o.height - 0.03, 0.02, m.frame, c, z + 0.01, angle, false);
        } else {
          const leaf = o.width - 0.02;
          if (opts.openDoors && !n) {
            // Turned a right angle about its hinge, clear of the opening, on the side it swings to.
            const side = o.swingSide === 'right' ? -1 : 1, hinge = at((o.hinge ?? 'start') === 'start' ? o0 : o1);
            part('Inside door', leaf, o.height - 0.025, 0.04, m.door, add(hinge, mul(perp(d), side * (w.thickness / 2 + leaf / 2))), level.elevation + 0.015, angle + Math.PI / 2);
          } else part(n ? 'Front door' : 'Inside door', leaf, o.height - 0.01, 0.04, n ? m.frame : m.door, c, level.elevation, angle);
        }
        s = o1;
      }
      piece(s, L + eb, 0, H);
    }
    if (opts.floors !== false) {
      for (const ringPts of footprint(project, level.id)) g.add(slabMesh(ringPts, level.elevation - level.slab, level.slab, m.slab));
      for (const r of topo.rooms) {
        const f = slabMesh(r.net, level.elevation, 0.012, r.use === 'wet' ? m.wet : /garage/i.test(r.name) ? m.slab : m.floor, r.netHoles);
        f.children.length = 0;
        f.name = `Floor of ${r.name}`;
        g.add(f);
      }
    }
    if (li === levels.length - 1 && li === cutIdx && opts.roof !== false) {
      const { flat, ceilings } = flatParts(project);
      for (const [outer, ...holes] of flat) g.add(slabMesh(outer, level.elevation + level.height - level.slab, level.slab, m.slab, holes));
      for (const { z, region: [outer, ...holes] } of ceilings) { const c = slabMesh(outer, z - 0.015, 0.03, m.ceiling, holes); c.children.length = 0; c.name = 'Ceiling'; g.add(c); }
      for (const p of roofPieces(project)) g.add(roofMesh(p, m));
      for (const w of roofWalls(project)) g.add(...roofWallMeshes(w, m));
    }
    root.add(g);
  });
  if (opts.woods && levels.length) { const w = woodsMesh(project, levels[0].elevation - levels[0].slab); if (w) root.add(w); root.add(...pavingMeshes(project, levels[0].elevation - levels[0].slab)); }
  return root;
}
