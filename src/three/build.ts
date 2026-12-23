// Builds a three.js scene graph from the model. Plan (x, y) maps to three (x, -z);
// three's +y is up. Walls are split into solid pieces around openings rather than
// boolean-cut, which is exact for rectangular openings and fast to rebuild live.
import * as THREE from 'three';
import { add, mul, norm, perp, sub } from '../model/geometry';
import { endConnected, footprint, levelTopology } from '../model/topology';
import type { Project, Vec2 } from '../model/types';

export const MATERIALS = {
  wall: new THREE.MeshStandardMaterial({ color: 0xf1efe9, roughness: 0.9 }),
  wallExt: new THREE.MeshStandardMaterial({ color: 0xe9e4da, roughness: 0.95 }),
  slab: new THREE.MeshStandardMaterial({ color: 0xc9c6bf, roughness: 0.95 }),
  floor: new THREE.MeshStandardMaterial({ color: 0xd8c8a8, roughness: 0.8 }),
  wet: new THREE.MeshStandardMaterial({ color: 0xdfe4e6, roughness: 0.6 }),
  glass: new THREE.MeshPhysicalMaterial({ color: 0x9fc4d8, roughness: 0.05, transmission: 0.6, transparent: true, opacity: 0.45 }),
  frame: new THREE.MeshStandardMaterial({ color: 0x3c3f42, roughness: 0.5 }),
  door: new THREE.MeshStandardMaterial({ color: 0xa47e55, roughness: 0.7 }),
  edge: new THREE.LineBasicMaterial({ color: 0x2a2a2a, transparent: true, opacity: 0.35 }),
};

// Names travel with glTF, so other tools can swap in their own materials.
for (const [k, m] of Object.entries(MATERIALS)) m.name = `Atrium_${k[0].toUpperCase()}${k.slice(1)}`;

const P = (v: Vec2, y: number) => new THREE.Vector3(v[0], y, -v[1]);

function box(len: number, height: number, depth: number, mat: THREE.Material, center: Vec2, y: number, angle: number, edges = true) {
  const geo = new THREE.BoxGeometry(len, height, depth);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(P(center, y + height / 2));
  mesh.rotation.y = angle;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  if (edges) mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), MATERIALS.edge));
  return mesh;
}

function slabMesh(rings: Vec2[], y: number, t: number, mat: THREE.Material) {
  const shape = new THREE.Shape(rings.map((p) => new THREE.Vector2(p[0], p[1])));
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

export interface BuildOptions {
  upToLevel?: string;
  roof?: boolean;
  floors?: boolean;
  /** Swing the doors open, for walking through. */
  openDoors?: boolean;
}

export function buildModel(project: Project, opts: BuildOptions = {}): THREE.Group {
  const root = new THREE.Group();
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
      const ea = endConnected(w, w.a, walls) ? w.thickness / 2 : 0;
      const eb = endConnected(w, w.b, walls) ? w.thickness / 2 : 0;
      // Walls stop under the slab above. Running them through it puts two faces in the same plane, which flickers.
      const H = w.height ?? level.height - (levels[li + 1] ?? level).slab;
      const angle = Math.atan2(d[1], d[0]);
      const mat = topo.exterior.has(w.id) ? MATERIALS.wallExt : MATERIALS.wall;
      const at = (s: number): Vec2 => add(w.a, mul(d, s));
      const ops = project.openings.filter((o) => o.wall === w.id).sort((a, b) => a.offset - b.offset);
      let s = -ea;
      const piece = (s0: number, s1: number, y0: number, y1: number) => {
        if (s1 - s0 < 1e-3 || y1 - y0 < 1e-3) return;
        g.add(box(s1 - s0, y1 - y0, w.thickness, mat, at((s0 + s1) / 2), level.elevation + y0, angle));
      };
      for (const o of ops) {
        const o0 = o.offset - o.width / 2, o1 = o.offset + o.width / 2;
        piece(s, o0, 0, H);
        piece(o0, o1, 0, o.sill);
        piece(o0, o1, Math.min(H, o.sill + o.height), H);
        const c = at(o.offset);
        if (o.kind === 'window') {
          g.add(box(o.width, o.height, 0.03, MATERIALS.glass, c, level.elevation + o.sill, angle, false));
          g.add(box(o.width, 0.05, w.thickness + 0.04, MATERIALS.frame, c, level.elevation + o.sill - 0.045, angle, false));
          for (let i = 1; i < (o.panels ?? 1); i++) {
            g.add(box(0.05, o.height, 0.06, MATERIALS.frame, at(o0 + (o.width * i) / (o.panels ?? 1)), level.elevation + o.sill, angle, false));
          }
        } else {
          const leaf = o.width - 0.02;
          if (opts.openDoors) {
            // Turned a right angle about its hinge, clear of the opening, on the side it swings to.
            const side = o.swingSide === 'right' ? -1 : 1, hinge = at((o.hinge ?? 'start') === 'start' ? o0 : o1);
            g.add(box(leaf, o.height - 0.01, 0.04, MATERIALS.door, add(hinge, mul(perp(d), side * (w.thickness / 2 + leaf / 2))), level.elevation, angle + Math.PI / 2));
          } else g.add(box(leaf, o.height - 0.01, 0.04, MATERIALS.door, c, level.elevation, angle));
        }
        s = o1;
      }
      piece(s, L + eb, 0, H);
    }
    if (opts.floors !== false) {
      for (const ringPts of footprint(project, level.id)) g.add(slabMesh(ringPts, level.elevation - level.slab, level.slab, MATERIALS.slab));
      for (const r of topo.rooms) {
        const m = slabMesh(r.net, level.elevation, 0.012, r.use === 'wet' ? MATERIALS.wet : MATERIALS.floor);
        m.children.length = 0;
        g.add(m);
      }
    }
    if (li === levels.length - 1 && li === cutIdx && opts.roof !== false) {
      for (const ringPts of footprint(project, level.id)) g.add(slabMesh(ringPts, level.elevation + level.height - level.slab, level.slab, MATERIALS.slab));
    }
    root.add(g);
  });
  return root;
}
