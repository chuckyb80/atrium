// Spruces for the parts of the site marked as woods, so a house in a clearing looks like one.
// Placeholders: they stand for trees in general, not for the ones really there.
import * as THREE from 'three';
import { boxAdd, emptyBox, pointInPolygon, projectToSegment } from '../model/geometry';
import { footprint } from '../model/topology';
import type { Project, Vec2 } from '../model/types';

export const WOODS = /\b(woods?|forest|trees?|spruces?)\b/i;
export const LEAVES = new THREE.MeshStandardMaterial({ color: 0x2f4a30, roughness: 1, side: THREE.DoubleSide });
LEAVES.name = 'Atrium_Leaves';

export const PAVING = /\b(drive|driveway|patio|walk|path|parking|deck)\b/i;
export const GRAVEL = new THREE.MeshStandardMaterial({ color: 0x8d8a83, roughness: 1 });
GRAVEL.name = 'Atrium_Gravel';

/** Driveways, patios and walks, lying just above the ground. */
export function pavingMeshes(project: Project, groundZ: number): THREE.Mesh[] {
  return (project.site.features ?? []).filter((f) => f.kind === 'area' && PAVING.test(f.name)).map((f) => {
    const geo = new THREE.ExtrudeGeometry(new THREE.Shape(f.points.map((p) => new THREE.Vector2(p[0], p[1]))), { depth: 0.05, bevelEnabled: false });
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, GRAVEL);
    mesh.position.y = groundZ;
    mesh.name = 'Paving';
    mesh.receiveShadow = true;
    return mesh;
  });
}

/** Steady pseudo-random numbers: the same woods every time. */
const noise = (a: number, b: number, c = 0) => { const v = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453; return v - Math.floor(v); };

/** Where the trees stand: about one every 5 m, clear of the building and paving, and not beyond what you can see. */
export function treeSpots(project: Project, clear = 9, reach = 110, most = 700): { at: Vec2; height: number }[] {
  const areas = (project.site.features ?? []).filter((f) => f.kind === 'area' && WOODS.test(f.name)).map((f) => f.points);
  const paved = (project.site.features ?? []).filter((f) => f.kind === 'area' && PAVING.test(f.name)).map((f) => f.points);
  const near = (at: Vec2, r: Vec2[], m: number) => pointInPolygon(at, r) || r.some((p, k) => projectToSegment(at, p, r[(k + 1) % r.length]).d < m);
  const ground = [...project.levels].sort((a, b) => a.elevation - b.elevation)[0], walls = ground ? footprint(project, ground.id) : [];
  if (!areas.length || !walls.length) return [];
  const b = walls.flat().reduce(boxAdd, emptyBox()), cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2, step = 4.6, out: { at: Vec2; height: number; d: number }[] = [];
  for (let i = -Math.ceil(reach / step); i <= reach / step; i++) for (let j = -Math.ceil(reach / step); j <= reach / step; j++) {
    const at: Vec2 = [cx + (i + (noise(i, j) - 0.5) * 0.85) * step, cy + (j + (noise(i, j, 1) - 0.5) * 0.85) * step], d = Math.hypot(at[0] - cx, at[1] - cy);
    if (d > reach || !areas.some((a) => pointInPolygon(at, a))) continue;
    if (walls.some((r) => near(at, r, clear)) || paved.some((r) => near(at, r, 2.5))) continue;
    out.push({ at, d, height: 8 + noise(i, j, 2) * 7 });
  }
  return out.sort((p, q) => p.d - q.d).slice(0, most).map(({ at, height }) => ({ at, height }));
}

/** All the trees as one mesh. */
export function woodsMesh(project: Project, groundZ: number): THREE.Mesh | null {
  const spots = treeSpots(project);
  if (!spots.length) return null;
  const pos: number[] = [], index: number[] = [], POINTS = 7, TIERS = 7;
  spots.forEach(({ at, height }, t) => {
    const turn = noise(t, 5) * 7, wide = height * (0.15 + noise(t, 6) * 0.05);
    const v = (r: number, a: number, y: number) => { pos.push(at[0] + r * Math.cos(a), groundZ + y, -at[1] + r * Math.sin(a)); return pos.length / 3 - 1; };
    // Trunk: a thin three-sided post.
    const foot = [0, 1, 2].map((k) => v(0.14, turn + (k * 2 * Math.PI) / 3, 0)), head = [0, 1, 2].map((k) => v(0.1, turn + (k * 2 * Math.PI) / 3, height * 0.2));
    for (let k = 0; k < 3; k++) { const n = (k + 1) % 3; index.push(foot[k], head[k], foot[n], foot[n], head[k], head[n]); }
    // Tiers of drooping, star-shaped skirts, smaller towards the top.
    for (let i = 0; i < TIERS; i++) {
      const f = i / TIERS, r = wide * (1 - f) ** 0.85 + 0.1, y = height * (0.12 + 0.8 * f), top = v(0, 0, Math.min(height, y + height * 0.24)), rim: number[] = [];
      for (let k = 0; k < POINTS * 2; k++) rim.push(v(r * (k % 2 ? 0.62 : 0.9 + noise(t, i, k) * 0.25), turn + i * 0.7 + (k * Math.PI) / POINTS, y - (k % 2 ? 0 : r * 0.28)));
      for (let k = 0; k < rim.length; k++) index.push(top, rim[(k + 1) % rim.length], rim[k]);
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, LEAVES);
  mesh.name = 'Woods';
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}
