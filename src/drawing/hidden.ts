// Puts flat surfaces in painting order, far to near, so nearer ones cover what they hide.
// Sorting by average distance goes wrong for long sloping roofs; comparing each pair where
// they overlap on the page does not.
import polygonClipping, { type Polygon } from 'polygon-clipping';
import { pointInPolygon } from '../model/geometry';
import type { Vec2 } from '../model/types';
import type { Prim } from './types';

export interface Surface {
  /** Outline on the page, then any holes. */
  rings: Vec2[][];
  /** Distance from the viewer at a place on the page: a u + b z + c. */
  depth: [number, number, number];
  prims: Prim[];
}
const at = (s: Surface, p: Vec2) => s.depth[0] * p[0] + s.depth[1] * p[1] + s.depth[2];
const box = (s: Surface) => s.rings[0].reduce((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity]);
const grid = (r: Vec2[]) => [...r, r[0]].map(([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5] as [number, number]);

/** A few places where two surfaces overlap on the page. */
function shared(a: Surface, b: Surface): Vec2[] {
  let m;
  try { m = polygonClipping.intersection(a.rings.map(grid) as Polygon, b.rings.map(grid) as Polygon); } catch { return []; }
  const out: Vec2[] = [];
  for (const p of m) {
    const r = p[0].slice(0, -1) as Vec2[];
    // Middles of corner triangles that lie inside, clear of the edges.
    for (let i = 0; i < r.length; i++) {
      const x = r[i], y = r[(i + 1) % r.length], z = r[(i + 2) % r.length], size = Math.abs((y[0] - x[0]) * (z[1] - x[1]) - (z[0] - x[0]) * (y[1] - x[1])) / 2;
      const c: Vec2 = [(x[0] + y[0] + z[0]) / 3, (x[1] + y[1] + z[1]) / 3];
      if (size > 1e-4 && pointInPolygon(c, r) && !p.slice(1).some((h) => pointInPolygon(c, h.slice(0, -1) as Vec2[]))) out.push(c);
    }
  }
  return out;
}

export function paintOrder(list: Surface[]): Surface[] {
  const n = list.length, boxes = list.map(box), behind = list.map(() => new Set<number>()), waits = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const a = boxes[i], b = boxes[j];
    if (Math.min(a[2], b[2]) - Math.max(a[0], b[0]) < 1e-3 || Math.min(a[3], b[3]) - Math.max(a[1], b[1]) < 1e-3) continue;
    // The clearest difference decides; touching surfaces have none.
    const d = shared(list[i], list[j]).map((p) => at(list[i], p) - at(list[j], p)).reduce((x, y) => (Math.abs(y) > Math.abs(x) ? y : x), 0);
    if (Math.abs(d) < 1e-3) continue;
    const [far, near] = d > 0 ? [i, j] : [j, i];
    behind[far].add(near); waits[near]++;
  }
  const mean = list.map((s) => s.rings[0].reduce((t, p) => t + at(s, p), 0) / s.rings[0].length);
  const left = new Set(list.keys()), out: Surface[] = [];
  while (left.size) {
    // Farthest of those with nothing left behind them; if a ring of overlaps blocks all, simply the farthest.
    const free = [...left].filter((i) => waits[i] === 0), i = (free.length ? free : [...left]).reduce((x, y) => (mean[y] > mean[x] ? y : x));
    left.delete(i); out.push(list[i]);
    for (const j of behind[i]) waits[j]--;
  }
  return out;
}
