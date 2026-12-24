// The polygon library is exact but gives up on some nearly touching lines. Rounding the
// corners a little, then a little more, gets every case through; a tenth of a millimetre
// does not show, so these are for shapes that are drawn or built, not for areas on a deed.
import polygonClipping, { type MultiPolygon, type Polygon } from 'polygon-clipping';

const STEPS = [1e-6, 1e-5, 1e-4, 1e-3, 2.3e-3];
const snapTo = (step: number) => (p: Polygon): Polygon => p.map((r) => r.map(([x, y]) => [Math.round(x / step) * step, Math.round(y / step) * step] as [number, number]));

/** Runs a clipping step, rounding its input more until the library accepts it. */
export function clip(run: (snap: (p: Polygon) => Polygon) => MultiPolygon): MultiPolygon {
  let last: unknown;
  for (const step of STEPS) { try { return run(snapTo(step)); } catch (e) { last = e; } }
  throw last;
}

export const union = (list: Polygon[]): MultiPolygon => (list.length ? clip((s) => polygonClipping.union(s(list[0]), ...list.slice(1).map(s))) : []);
export const difference = (from: Polygon[], cuts: Polygon[]): MultiPolygon => (from.length ? clip((s) => (cuts.length ? polygonClipping.difference(from.map(s), ...cuts.map(s)) : from.map(s))) : []);
export const intersection = (a: Polygon[], b: Polygon[]): MultiPolygon => (a.length && b.length ? clip((s) => polygonClipping.intersection(a.map(s), b.map(s))) : []);
