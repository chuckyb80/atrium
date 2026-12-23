// Puts a real lot under the building. The plan never moves (walls stay square to the
// grid); the lot, its features and north move round it, so every drawing stays valid.
import { boxAdd, boxValid, centroid, dist, emptyBox, pointInPolygon, projectToSegment, segmentIntersection, signedArea, uid } from '../model/geometry';
import { footprint } from '../model/topology';
import type { Project, Site, SiteFeature, Vec2 } from '../model/types';
import { azOf, groundToPlan, mod360, planToGround, quadrant, turnCw } from './bearings';
import { courseLabel, type Deed } from './deed';
import { toGround, toLonLat, type GeoShape, type LonLat } from './geo';

/** Outline(s) of the building at ground level. */
export function groundFootprint(project: Project): Vec2[][] {
  const g = [...project.levels].sort((a, b) => a.elevation - b.elevation)[0];
  return g ? footprint(project, g.id) : [];
}

export function buildingCentre(project: Project): Vec2 {
  const b = groundFootprint(project).flat().reduce(boxAdd, emptyBox());
  return boxValid(b) ? [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2] : [0, 0];
}

const edges = (ring: Vec2[]) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]] as const);
const toEdges = (p: Vec2, ring: Vec2[]) => Math.min(...edges(ring).map(([a, b]) => projectToSegment(p, a, b).d));

/** The point deepest inside a lot: a sensible first spot for a house, even on an L or a flag lot. */
export function deepestPoint(ring: Vec2[]): Vec2 {
  const b = ring.reduce(boxAdd, emptyBox());
  let best: Vec2 = ring[0], bd = -Infinity;
  let step = Math.max(b.maxX - b.minX, b.maxY - b.minY) / 48;
  const scan = (x0: number, x1: number, y0: number, y1: number, s: number) => {
    for (let x = x0; x <= x1; x += s) for (let y = y0; y <= y1; y += s) {
      const p: Vec2 = [x, y];
      if (!pointInPolygon(p, ring)) continue;
      const d = toEdges(p, ring);
      if (d > bd) { bd = d; best = p; }
    }
  };
  scan(b.minX + step / 2, b.maxX, b.minY + step / 2, b.maxY, step);
  for (let i = 0; i < 5; i++) { const c = best; scan(c[0] - step, c[0] + step, c[1] - step, c[1] + step, step / 4); step /= 4; }
  return best;
}

export interface Lot {
  /** Corners in metres east and north of any point on the lot. */
  ring: Vec2[];
  sides?: Site['sides'];
  features?: SiteFeature[];
  /** Longitude and latitude of ground [0, 0]. */
  origin?: LonLat;
  deed?: Site['deed'];
}

export function lotFromDeed(d: Deed, source: NonNullable<Site['deed']>): Lot {
  const sides = d.courses.map((c, i) => ({ at: d.starts[i], span: (d.starts[i + 1] ?? d.points.length) - d.starts[i], label: courseLabel(c) }));
  return { ring: d.points, sides, deed: source };
}

export function lotFromShapes(boundary: GeoShape, others: GeoShape[]): Lot {
  const origin = boundary.coords[0];
  const g = (s: GeoShape) => s.coords.map((c) => toGround(c, origin));
  const features = others.map((s): SiteFeature => ({ id: uid('sf'), kind: s.kind, name: s.name, points: g(s), ...(s.elevation !== undefined ? { elevation: s.elevation } : {}) }));
  return { ring: g(boundary), origin, features };
}

/** Replaces the project's site with a real lot, the house at `spot` (ground metres) or deepest inside. */
export function placeLot(project: Project, lot: Lot, spot: Vec2 = deepestPoint(lot.ring)) {
  const { north, setback, address, timeZone } = project.site;
  const c = buildingCentre(project);
  const put = (p: Vec2): Vec2 => { const v = groundToPlan([p[0] - spot[0], p[1] - spot[1]], north); return [v[0] + c[0], v[1] + c[1]]; };
  let ring = lot.ring.map(put), sides = lot.sides;
  // Keep the counter-clockwise promise. Reversing keeps corner 0 first, so side i runs from the end backwards.
  if (signedArea(ring) < 0) {
    const n = ring.length;
    ring = [ring[0], ...ring.slice(1).reverse()];
    sides = sides?.map((s) => ({ ...s, at: (n - s.at - s.span + n) % n }));
  }
  const site: Site = { boundary: ring, north, surveyed: true, sides, deed: lot.deed, features: lot.features?.map((f) => ({ ...f, points: f.points.map(put) })), setback, address, timeZone };
  if (lot.origin) {
    const o = planToGround([-c[0], -c[1]], north);
    [site.longitude, site.latitude] = toLonLat([o[0] + spot[0], o[1] + spot[1]], lot.origin);
  } else {
    // A deed has no position on the earth, so keep any the project already had.
    site.latitude = project.site.latitude; site.longitude = project.site.longitude;
    site.features = project.site.surveyed ? undefined : project.site.features;
  }
  for (const k of Object.keys(site) as (keyof Site)[]) if (site[k] === undefined) delete site[k];
  project.site = site;
}

function moveOrigin(site: Site, ground: Vec2) {
  if (site.latitude === undefined || site.longitude === undefined) return;
  [site.longitude, site.latitude] = toLonLat(ground, [site.longitude, site.latitude]);
}
const mapSite = (site: Site, f: (p: Vec2) => Vec2) => {
  site.boundary = site.boundary.map(f);
  if (site.features) site.features = site.features.map((x) => ({ ...x, points: x.points.map(f) }));
};

/** Moves the house over the lot by a plan distance. */
export function moveHouse(project: Project, by: Vec2) {
  mapSite(project.site, (p) => [p[0] - by[0], p[1] - by[1]]);
  moveOrigin(project.site, planToGround(by, project.site.north));
}

/** Sets where true north points on the plan. On a real lot this turns the house on the spot. */
export function setNorth(project: Project, north: number) {
  const { site } = project, old = site.north, next = mod360(north);
  site.north = next > 180 ? next - 360 : next;
  if (!site.surveyed) return;
  const c = buildingCentre(project);
  mapSite(site, (p) => { const v = turnCw([p[0] - c[0], p[1] - c[1]], next - old); return [v[0] + c[0], v[1] + c[1]]; });
  const a = planToGround([-c[0], -c[1]], old), b = planToGround([-c[0], -c[1]], next);
  moveOrigin(site, [b[0] - a[0], b[1] - a[1]]);
}

export interface Clearance { distance: number; from: Vec2; to: Vec2 }

/** Shortest line between the building and the lot line. Negative distance: the building crosses it. */
export function nearestLotLine(project: Project): Clearance | null {
  const ring = project.site.boundary, fps = groundFootprint(project);
  if (ring.length < 3 || !fps.length) return null;
  let best: Clearance | null = null;
  const consider = (from: Vec2, to: Vec2) => { const d = dist(from, to); if (!best || d < best.distance) best = { distance: d, from, to }; };
  for (const fp of fps) {
    for (const p of fp) for (const [a, b] of edges(ring)) consider(p, projectToSegment(p, a, b).point);
    for (const q of ring) for (const [a, b] of edges(fp)) consider(projectToSegment(q, a, b).point, q);
  }
  const crosses = fps.some((fp) => fp.some((p) => !pointInPolygon(p, ring)) || edges(fp).some(([a, b]) => edges(ring).some(([c, d]) => segmentIntersection(a, b, c, d))));
  return crosses ? { ...best!, distance: -best!.distance } : best;
}

/** Distances from the middle of each face of the building straight out to the lot line. */
export function faceDistances(project: Project): Clearance[] {
  const ring = project.site.boundary, b = groundFootprint(project).flat().reduce(boxAdd, emptyBox());
  if (ring.length < 3 || !boxValid(b)) return [];
  const mx = (b.minX + b.maxX) / 2, my = (b.minY + b.maxY) / 2, FAR = 1e5;
  const out: Clearance[] = [];
  for (const [from, d] of [[[mx, b.maxY], [0, 1]], [[b.maxX, my], [1, 0]], [[mx, b.minY], [0, -1]], [[b.minX, my], [-1, 0]]] as [Vec2, Vec2][]) {
    const hits = edges(ring).map(([p, q]) => segmentIntersection(from, [from[0] + d[0] * FAR, from[1] + d[1] * FAR], p, q)).filter((h) => h !== null);
    if (!hits.length) continue;
    const h = hits.reduce((x, y) => (x.t < y.t ? x : y));
    out.push({ distance: h.t * FAR, from, to: h.point });
  }
  return out;
}

/** A label for each side: as written in the deed, or measured off the shape. */
export function sideLabels(site: Site): { a: Vec2; b: Vec2; label: string }[] {
  const n = site.boundary.length;
  const list = site.sides ?? site.boundary.map((_, i) => ({ at: i, span: 1, label: '' }));
  return list.map((s) => {
    const a = site.boundary[s.at % n], b = site.boundary[(s.at + s.span) % n];
    const L = dist(a, b);
    return { a, b, label: s.label || (site.surveyed ? `${quadrant(azOf(planToGround([b[0] - a[0], b[1] - a[1]], site.north)))}  ${L.toFixed(2)} m` : `${L.toFixed(2)} m`) };
  });
}

/** Lays a deed's exact shape over a mapped lot line: centre on centre, then the turn that
 *  brings the corners closest. `turn` is therefore how far the deed's north is off true north. */
export function fitLot(ring: Vec2[], target: Vec2[]): { place: (p: Vec2) => Vec2; turn: number; worst: number } {
  const c0 = centroid(ring), c1 = centroid(target);
  const at = (deg: number) => (p: Vec2): Vec2 => { const v = turnCw([p[0] - c0[0], p[1] - c0[1]], deg); return [v[0] + c1[0], v[1] + c1[1]]; };
  // Both ways, so a stray corner on either shape counts.
  const cost = (deg: number) => { const r = ring.map(at(deg)); return Math.max(...r.map((p) => toEdges(p, target)), ...target.map((p) => toEdges(p, r))); };
  let turn = 0, worst = cost(0);
  for (let span = 40, step = 1; step > 0.004; span = step * 1.5, step /= 5) {
    const mid = turn;
    for (let d = mid - span; d <= mid + span; d += step) { const c = cost(d); if (c < worst) { worst = c; turn = d; } }
  }
  return { place: at(turn), turn, worst };
}

/** The deed's shape at the map file's position, with the file's brooks, buffers and heights. */
export function combineLots(deed: Lot, mapped: Lot): Lot & { turn: number; worst: number } {
  const f = fitLot(deed.ring, mapped.ring);
  return { ring: deed.ring.map(f.place), sides: deed.sides, deed: deed.deed, origin: mapped.origin, features: mapped.features, turn: f.turn, worst: f.worst };
}
