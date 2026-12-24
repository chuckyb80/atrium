// Helpers for the tests: a house from its outline, and a search for surfaces that would flicker.
import * as THREE from 'three';
import { intersection } from './clip';
import { emptyProject } from './factory';
import { signedArea } from './geometry';
import type { Project, Vec2 } from './types';

/** Walls round an outline given to their outside faces. */
export function house(outline: Vec2[], height = 2.5): Project {
  const p = emptyProject('Test'), t = 0.2, n = outline.length;
  p.levels = [{ id: 'l', name: 'Ground', elevation: 0, height, slab: 0.25 }];
  // Move each side in by half a wall. The outline runs counter-clockwise, so "in" is to the left.
  const side = outline.map((a, i) => { const b = outline[(i + 1) % n], L = Math.hypot(b[0] - a[0], b[1] - a[1]); return { a, d: [(b[0] - a[0]) / L, (b[1] - a[1]) / L] as Vec2 }; });
  const c = side.map((s, i) => { const q = side[(i + n - 1) % n]; return [s.a[0] - (s.d[1] + q.d[1]) * t / 2, s.a[1] + (s.d[0] + q.d[0]) * t / 2] as Vec2; });
  p.walls = c.map((a, i) => ({ id: `w${i}`, level: 'l', a, b: c[(i + 1) % n], thickness: t }));
  p.openings = []; p.rooms = [];
  return p;
}

/** Faces of different materials that lie in one plane, face the same way and overlap: these flicker, unless buried in another box. */
export function flicker(root: THREE.Object3D): string[] {
  type Face = { name: string; mat: string; tri: Vec2[] };
  const boxes: { inv: THREE.Matrix4; half: THREE.Vector3 }[] = [];
  const buried = (p: THREE.Vector3) => boxes.some(({ inv, half }) => { const q = p.clone().applyMatrix4(inv); return Math.abs(q.x) < half.x && Math.abs(q.y) < half.y && Math.abs(q.z) < half.z; });
  const planes = new Map<string, Face[]>(), axes = new Map<string, [n: THREE.Vector3, v: THREE.Vector3, w: THREE.Vector3, d: number]>(), bad = new Map<string, number>();
  root.updateWorldMatrix(true, true);
  root.traverse((x) => {
    const m = x as THREE.Mesh;
    if (!m.isMesh) return;
    if (m.geometry instanceof THREE.BoxGeometry) { const s = m.geometry.parameters; boxes.push({ inv: m.matrixWorld.clone().invert(), half: new THREE.Vector3(s.width / 2, s.height / 2, s.depth / 2) }); }
    const g = m.geometry, pos = g.getAttribute('position'), ix = g.index, mats = Array.isArray(m.material) ? m.material : [m.material];
    const groups = g.groups.length && mats.length > 1 ? g.groups : [{ start: 0, count: ix ? ix.count : pos.count, materialIndex: 0 }];
    for (const gr of groups) for (let i = gr.start; i < gr.start + gr.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(pos, ix ? ix.getX(i + k) : i + k).applyMatrix4(m.matrixWorld));
      const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
      if (n.length() < 1e-7) continue;
      n.normalize();
      // Nobody sees the house from below the ground.
      if (n.y < -0.9 && a.y < 0.01) continue;
      const u = Math.abs(n.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0), v = new THREE.Vector3().crossVectors(n, u).normalize(), w = new THREE.Vector3().crossVectors(v, n);
      const key = [n.x, n.y, n.z].map((q) => (Math.round(q * 500) / 500 || 0).toFixed(3)).join() + '|' + (Math.round(n.dot(a) * 1000) / 1000 || 0).toFixed(3);
      const list = planes.get(key) ?? [];
      axes.set(key, [n, v, w, n.dot(a)]);
      list.push({ name: m.name, mat: (mats[gr.materialIndex ?? 0] as THREE.Material).uuid, tri: [a, b, c].map((p): Vec2 => [p.dot(v), p.dot(w)]) });
      planes.set(key, list);
    }
  });
  const ring = (t: Vec2[]) => [[...t, t[0]].map((p) => [p[0], p[1]] as [number, number])];
  for (const [at, list] of planes) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const p = list[i], q = list[j];
    if (p.mat === q.mat) continue;
    if ([0, 1].some((k) => Math.max(...p.tri.map((x) => x[k])) <= Math.min(...q.tri.map((x) => x[k])) + 1e-3 || Math.max(...q.tri.map((x) => x[k])) <= Math.min(...p.tri.map((x) => x[k])) + 1e-3)) continue;
    const [n, v, w, d] = axes.get(at)!;
    for (const x of intersection([ring(p.tri)], [ring(q.tri)])) {
      const r = x[0].slice(0, -1) as Vec2[], over = Math.abs(signedArea(r));
      if (over < 1e-3) continue;
      const mid = r.reduce((t, y) => [t[0] + y[0] / r.length, t[1] + y[1] / r.length], [0, 0]);
      const point = v.clone().multiplyScalar(mid[0]).addScaledVector(w, mid[1]).addScaledVector(n, d + 0.002);
      if (buried(point)) continue;
      const key = `${[p.name, q.name].sort().join(' / ')} near ${point.toArray().map((y) => y.toFixed(1)).join()}`;
      bad.set(key, (bad.get(key) ?? 0) + over);
    }
  }
  return [...bad].map(([k, v]) => `${k}: ${v.toFixed(3)} m2`);
}
