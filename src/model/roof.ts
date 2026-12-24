// Sloped roofs. Each roof covers one rectangle and is the lowest of its own planes; where
// roofs overlap, the highest shows. Working out which piece of which plane shows, once and
// in plan, gives clean valleys to the 3D view, the drawings and every export alike.
import type { MultiPolygon, Polygon } from 'polygon-clipping';
import { difference, intersection, union } from './clip';
import { pointInPolygon, uid } from './geometry';
import { footprint, levelTopology, wallRect } from './topology';
import type { Level, Project, Roof, RoofEnd, Vec2, Wall } from './types';

/** Vertical thickness of a roof, metres. */
export const ROOF_THICK = 0.2;
export const ROOF_DEFAULTS = { pitch: 0.5, overhang: 0.45 } as const;

/** z = a x + b y + c */
export type Plane = [number, number, number];
export const planeAt = (p: Plane, [x, y]: Vec2) => p[0] * x + p[1] * y + p[2];

export interface RoofPiece {
  roof: Roof;
  plane: Plane;
  /** Outline in plan, then any holes. */
  region: Vec2[][];
}

type Rect = [number, number, number, number];
const EPS = 1e-6;
const corners = ([x0, y0, x1, y1]: Rect): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const inRect = ([x0, y0, x1, y1]: Rect, [x, y]: Vec2, pad = 0) => x > x0 - pad && x < x1 + pad && y > y0 - pad && y < y1 + pad;
const closed = (p: Vec2[]): Polygon => [[...p, p[0]].map((q) => [q[0], q[1]] as [number, number])];

/** The part of a convex outline where a x + b y + c >= 0. */
function keep(poly: Vec2[], [a, b, c]: Plane): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const dp = a * p[0] + b * p[1] + c, dq = a * q[0] + b * q[1] + c;
    if (dp >= -EPS) out.push(p);
    if ((dp > EPS && dq < -EPS) || (dp < -EPS && dq > EPS)) {
      const t = dp / (dp - dq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}
const minus = (p: Plane, q: Plane): Plane => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const area = (p: Vec2[]) => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;

/** The planes of one roof: two sides, and one more for each hipped end. */
export function roofPlanes(r: Roof): Plane[] {
  const [x0, y0, x1, y1] = r.rect, k = r.pitch, z = r.eave + (r.heel ?? ROOF_THICK);
  const west: Plane = [k, 0, z - k * x0], east: Plane = [-k, 0, z + k * x1], south: Plane = [0, k, z - k * y0], north: Plane = [0, -k, z + k * y1];
  const [sides, ends] = r.ridge === 'x' ? [[south, north], [west, east]] : [[west, east], [south, north]];
  return [...sides, ...ends.filter((_, i) => r.ends[i] === 'hip')];
}
export const roofHeight = (r: Roof, p: Vec2) => Math.min(...roofPlanes(r).map((q) => planeAt(q, p)));
export const ridgeHeight = (r: Roof) => roofHeight(r, [(r.rect[0] + r.rect[2]) / 2, (r.rect[1] + r.rect[3]) / 2]);

/** The end of a roof that runs into its neighbour goes on to the middle of that neighbour. */
function reach(r: Roof, end: 0 | 1, all: Roof[]): number {
  const i = r.ridge === 'x' ? 0 : 1, at = r.rect[end ? i + 2 : i], lo = r.rect[1 - i], hi = r.rect[3 - i];
  return Math.max(0, ...all.filter((q) => q !== r && q.rect[i] < at + 0.05 && q.rect[i + 2] > at - 0.05 && Math.min(hi, q.rect[3 - i]) - Math.max(lo, q.rect[1 - i]) > 0.05)
    .map((q) => (end ? (q.rect[i] + q.rect[i + 2]) / 2 - at : at - (q.rect[i] + q.rect[i + 2]) / 2)));
}

/** Where a roof can hide another: over its own walls, and over the neighbour it runs into. */
function territory(r: Roof, all: Roof[]): Rect {
  const out = [...r.rect] as Rect, i = r.ridge === 'x' ? 0 : 1;
  if (r.ends[0] === 'join') out[i] -= reach(r, 0, all);
  if (r.ends[1] === 'join') out[i + 2] += reach(r, 1, all);
  return out;
}

/** A roof's outline in plan with its overhangs, before its neighbours trim it. */
export function roofOutline(r: Roof, all: Roof[] = [r]): Rect {
  const out = r.rect.map((v, i) => v + (i < 2 ? -r.overhang : r.overhang)) as Rect, i = r.ridge === 'x' ? 0 : 1;
  if (r.ends[0] === 'join') out[i] = r.rect[i] - reach(r, 0, all);
  if (r.ends[1] === 'join') out[i + 2] = r.rect[i + 2] + reach(r, 1, all);
  return out;
}

/** Walls that stand between a high roof and a low one, from the middle to the face on the high side, and the low side's direction. */
function tallWalls(project: Project) {
  const top = topLevel(project);
  return (top ? project.walls.filter((w) => w.level === top.id) : []).flatMap((w) => {
    const rise = riseAbove(project, w, top!);
    if (!rise) return [];
    const h = w.thickness / 2, L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]), d: Vec2 = [(w.b[0] - w.a[0]) / L, (w.b[1] - w.a[1]) / L], o = rise.out;
    const at = (p: Vec2, s: number, t: number): Vec2 => [p[0] + d[0] * s + o[0] * t, p[1] + d[1] * s + o[1] * t];
    return [{ low: at([(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2], 0, h + 0.3), high: at([(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2], 0, -h - 0.3), inner: [at(w.a, -h, 0), at(w.b, h, 0), at(w.b, h, -h - 0.02), at(w.a, -h, -h - 0.02)], body: [at(w.a, -h, h), at(w.b, h, h), at(w.b, h, -h), at(w.a, -h, -h)] }];
  });
}

export function roofPieces(project: Project): RoofPiece[] {
  const roofs = project.roofs ?? [], tall = tallWalls(project);
  // Each roof as convex pieces: the part of the outline where that plane is the lowest.
  const raw = roofs.map((r) => {
    const planes = roofPlanes(r), outline = corners(roofOutline(r, roofs));
    return planes.map((p, i) => ({ plane: p, poly: planes.reduce((q, other, j) => (i === j ? q : keep(q, minus(other, p))), outline) })).filter((x) => x.poly.length > 2 && area(x.poly) > 1e-4);
  });
  const out: RoofPiece[] = [];
  roofs.forEach((r, i) => {
    const joins = r.ends.includes('join');
    const i0 = r.ridge === 'x' ? 0 : 1;
    // Beyond its own end, a joining roof only exists over the roofs it joins.
    const own = r.rect.map((v, k) => v + (k < 2 ? -r.overhang : r.overhang)) as Rect;
    if (r.ends[0] === 'join') own[i0] = r.rect[i0];
    if (r.ends[1] === 'join') own[i0 + 2] = r.rect[i0 + 2];
    const allowed = joins ? [closed(corners(own)), ...roofs.filter((q) => q !== r).map((q) => closed(corners(q.rect)))] : null;
    // A low roof ends inside the tall wall it runs up to, not on the far side of it.
    const ends = tall.filter((w) => inRect(r.rect, w.low));
    for (const { plane, poly } of raw[i]) {
      const cuts: Polygon[] = ends.flatMap((w) => roofs.flatMap((q, j) => (q !== r && inRect(q.rect, w.high) ? raw[j].flatMap((other) => { const c = keep(other.poly, minus(other.plane, plane)); return c.length > 2 ? intersection([closed(c)], [closed(w.inner)]) : []; }) : [])));
      roofs.forEach((q, j) => {
        if (i === j) return;
        const t = territory(q, roofs);
        for (const other of raw[j]) {
          const d = minus(other.plane, plane), same = d.every((v) => Math.abs(v) < EPS);
          if (same && j > i) continue;
          // Under a neighbour's walls, not its overhang: an eave may hang over a lower roof.
          let c = [[1, 0, -t[0]], [-1, 0, t[2]], [0, 1, -t[1]], [0, -1, t[3]]].reduce((s, h) => keep(s, h as Plane), other.poly);
          if (!same) c = keep(c, d);
          if (c.length > 2 && area(c) > 1e-6) cuts.push(closed(c));
        }
      });
      const whole = allowed ? intersection([closed(poly)], union(allowed)) : [closed(poly)];
      const left = cuts.length ? difference(whole, cuts) : whole;
      for (const p of left) {
        const region = p.map((ring) => ring.slice(0, -1).map((v) => [v[0], v[1]] as Vec2)).filter((ring) => area(ring) > 1e-4);
        if (region.length) out.push({ roof: r, plane, region });
      }
    }
  });
  // Roofs in one plane read as one roof: no joint where only the rooms below differ.
  const merged: RoofPiece[] = [], used = new Set<RoofPiece>();
  for (const x of out) {
    if (used.has(x)) continue;
    const same = out.filter((y) => !used.has(y) && y.plane.every((v, i) => Math.abs(v - x.plane[i]) < 1e-6));
    same.forEach((y) => used.add(y));
    if (same.length === 1) merged.push(x);
    else for (const p of union(same.map((y) => y.region.map((r) => [...r, r[0]].map((v) => [v[0], v[1]] as [number, number]))))) {
      merged.push({ roof: x.roof, plane: x.plane, region: p.map((r) => straighten(r.slice(0, -1).map((v) => [v[0], v[1]] as Vec2))).filter((r) => area(r) > 1e-4) });
    }
  }
  return merged;
}

/** Drops corners that lie on a straight line. */
const straighten = (r: Vec2[]) => r.filter((p, i) => {
  const a = r[(i + r.length - 1) % r.length], b = r[(i + 1) % r.length];
  return Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) > 1e-6 * Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1]));
});

/** Outside edge of all sloped roofs together. */
export function roofEdge(project: Project): Vec2[][] {
  const pieces = roofPieces(project);
  if (!pieces.length) return [];
  return union(pieces.map((x) => x.region.map((r) => [...r, r[0]].map((p) => [p[0], p[1]] as [number, number])))).map((p) => p[0].slice(0, -1).map((v) => [v[0], v[1]] as Vec2));
}

export interface RoofWall {
  roof: Roof;
  /** From a to b along the outside face; the wall's body lies to the left. */
  a: Vec2;
  b: Vec2;
  /** Distance along a-b and height, going round. */
  outline: Vec2[];
  kind: 'siding' | 'glass' | 'inside';
}

/** Walls between the wall tops and the roof: gables, raised heels, and the ends of vaulted ceilings. */
export function roofWalls(project: Project): RoofWall[] {
  const roofs = project.roofs ?? [], out: RoofWall[] = [], tall = tallWalls(project);
  for (const r of roofs) {
    const c = corners(r.rect);
    c.forEach((a, k) => {
      const b = c[(k + 1) % 4], L = Math.hypot(b[0] - a[0], b[1] - a[1]), d: Vec2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], n: Vec2 = [-d[1], d[0]];
      const at = (s: number, off: number): Vec2 => [a[0] + d[0] * s + n[0] * off, a[1] + d[1] * s + n[1] * off];
      // Sides go south, east, north, west; the ends of the ridge are two of them.
      const end = r.ridge === 'x' ? [undefined, 1, undefined, 0][k] : [0, undefined, 1, undefined][k];
      const glass = end !== undefined && r.ends[end] === 'gable' && r.glass?.[end];
      // Heights along the side: null where another roof takes over.
      const along = (q: Vec2) => (q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1], n0 = Math.max(2, Math.ceil(L / 0.05));
      // Even steps, and every place where a ridge or the edge of a roof could make a corner.
      const steps = [...Array.from({ length: n0 + 1 }, (_, i) => (L * i) / n0), ...roofs.flatMap((q) => [along([q.rect[0], q.rect[1]]), along([q.rect[2], q.rect[3]]), along([(q.rect[0] + q.rect[2]) / 2, (q.rect[1] + q.rect[3]) / 2])])]
        .filter((v) => v >= 0 && v <= L).sort((p, q) => p - q).filter((v, i, all) => i === 0 || v - all[i - 1] > 1e-6);
      const N = steps.length - 1, top: { s: number; z: number | null; inside: boolean }[] = [];
      for (const s of steps) {
        const p = at(Math.min(L - 1e-4, Math.max(1e-4, s)), 1e-4), beyond = at(Math.min(L - 0.02, Math.max(0.02, s)), -0.1);
        // A tall wall already closes this side.
        if (tall.some((w) => [0.05, -0.05].some((off) => pointInPolygon(at(Math.min(L - 0.02, Math.max(0.02, s)), off), w.body)) && inRect(r.rect, w.low))) { top.push({ s, inside: false, z: null }); continue; }
        const e = at(s, 0), mine = roofHeight(r, e), best = Math.max(...roofs.filter((q) => inRect(q.rect, p)).map((q) => roofHeight(q, e)));
        const next = roofs.filter((q) => q !== r && inRect(q.rect, beyond)), inside = !!r.vaulted && next.length > 0 && !next.some((q) => q.vaulted);
        top.push({ s, inside, z: inside ? best - ROOF_THICK : end !== undefined && r.ends[end] === 'join' ? null : mine >= best - 1e-4 ? mine - ROOF_THICK : null });
      }
      for (let i = 0; i <= N;) {
        if (top[i].z === null) { i++; continue; }
        let j = i;
        while (j < N && top[j + 1].z !== null && top[j + 1].inside === top[i].inside) j++;
        const run = top.slice(i, j + 1).map(({ s, z }) => [s, Math.max(z!, r.eave)] as Vec2);
        // Drop the samples in the middle of straight stretches.
        const line = run.filter((p, m) => m === 0 || m === run.length - 1 || Math.abs((run[m + 1][1] - p[1]) * (p[0] - run[m - 1][0]) - (p[1] - run[m - 1][1]) * (run[m + 1][0] - p[0])) > 1e-7);
        const outline: Vec2[] = [[line[0][0], r.eave], [line.at(-1)![0], r.eave], ...line.reverse()].filter((p, m, all) => { const q = all[(m + 1) % all.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6; }) as Vec2[];
        if (outline.length > 2 && area(outline) > 0.005) out.push({ roof: r, a, b, outline, kind: top[i].inside ? 'inside' : glass ? 'glass' : 'siding' });
        i = j + 1;
      }
    });
  }
  return out;
}

const topLevel = (p: Project) => [...p.levels].sort((a, b) => a.elevation - b.elevation).at(-1);

/** What the sloped roofs do not cover still gets a flat roof; under the others lies a flat ceiling, unless vaulted. */
export function flatParts(project: Project): { flat: Vec2[][][]; ceilings: { z: number; region: Vec2[][] }[] } {
  const top = topLevel(project), roofs = project.roofs ?? [];
  const fp = top ? footprint(project, top.id) : [];
  if (!roofs.length || !fp.length) return { flat: fp.map((r) => [r]), ceilings: [] };
  const rings = (m: MultiPolygon) => m.map((p) => p.map((r) => r.slice(0, -1).map((v) => [v[0], v[1]] as Vec2))).filter((p) => area(p[0]) > 0.01);
  const all = fp.map(closed), covers = roofs.map((r) => closed(corners(r.rect)));
  const flat = rings(difference(all, covers));
  const vaults = roofs.filter((r) => r.vaulted).map((r) => closed(corners(r.rect)));
  // A ceiling stops at the inside of outside walls, and at walls between a high roof and a low one.
  const walls = project.walls.filter((w) => w.level === top!.id), out = levelTopology(project, top!.id).exterior;
  const stops = walls.filter((w) => out.has(w.id) || riseAbove(project, w, top!)).map((w) => closed(wallRect(w, walls)));
  const done: Polygon[] = [...vaults], ceilings: { z: number; region: Vec2[][] }[] = [];
  // Where two roofs share a room, its ceiling lies at the lower walls.
  for (const r of roofs.filter((q) => !q.vaulted).sort((p, q) => q.eave - p.eave)) {
    for (const region of rings(difference(intersection(all, [closed(corners(r.rect))]), [...done, ...stops]))) ceilings.push({ z: r.eave, region });
    done.push(closed(corners(r.rect)));
  }
  return { flat, ceilings };
}

/** Top of a wall above its floor. Under a sloped roof with no height of its own, it runs up to the eave. */
export function wallHeight(project: Project, w: Wall, level: Level, flat = level.height): number {
  if (w.height !== undefined) return w.height;
  if (!project.roofs?.length || topLevel(project)?.id !== level.id) return flat;
  const m: Vec2 = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2];
  const over = project.roofs.filter((r) => inRect(r.rect, m, 0.02));
  return over.length ? Math.max(...over.map((r) => r.eave)) - level.elevation : flat;
}

/** An inside wall that rises past the lower roof next door: from which height, and which way that open side faces. */
export function riseAbove(project: Project, w: Wall, level: Level): { from: number; out: Vec2 } | null {
  if (!project.roofs?.length || topLevel(project)?.id !== level.id) return null;
  const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]), left: Vec2 = [-(w.b[1] - w.a[1]) / L, (w.b[0] - w.a[0]) / L];
  const eave = (s: 1 | -1) => {
    const p: Vec2 = [(w.a[0] + w.b[0]) / 2 + left[0] * s * (w.thickness / 2 + 0.3), (w.a[1] + w.b[1]) / 2 + left[1] * s * (w.thickness / 2 + 0.3)];
    return Math.max(-Infinity, ...project.roofs!.filter((r) => inRect(r.rect, p)).map((r) => r.eave - level.elevation));
  };
  const a = eave(1), b = eave(-1), from = Math.min(a, b);
  if (!Number.isFinite(from) || wallHeight(project, w, level) - from < 0.05) return null;
  return { from, out: a < b ? left : [-left[0], -left[1]] };
}

/** Highest point of the building. */
export function topOf(project: Project): number {
  const top = topLevel(project);
  return Math.max(top ? top.elevation + top.height : 0, ...(project.roofs ?? []).map(ridgeHeight));
}

/** Splits a building with square corners into wings, biggest first. Null if it has other corners. */
export function wings(outline: Vec2[]): Rect[] | null {
  const n = outline.length;
  if (outline.some((p, i) => { const q = outline[(i + 1) % n]; return Math.abs(p[0] - q[0]) > 0.02 && Math.abs(p[1] - q[1]) > 0.02; })) return null;
  const uniq = (v: number[]) => [...v].sort((a, b) => a - b).filter((x, i, all) => i === 0 || x - all[i - 1] > 0.02);
  const xs = uniq(outline.map((p) => p[0])), ys = uniq(outline.map((p) => p[1]));
  const open = xs.slice(1).map((x, i) => ys.slice(1).map((y, j) => pointInPolygon([(x + xs[i]) / 2, (y + ys[j]) / 2], outline)));
  const out: Rect[] = [];
  for (;;) {
    let best: { a: number; r: Rect; c: [number, number, number, number] } | null = null;
    for (let i0 = 0; i0 < xs.length - 1; i0++) for (let j0 = 0; j0 < ys.length - 1; j0++) for (let i1 = i0; i1 < xs.length - 1; i1++) for (let j1 = j0; j1 < ys.length - 1; j1++) {
      if (!open.slice(i0, i1 + 1).every((col) => col.slice(j0, j1 + 1).every(Boolean))) continue;
      const r: Rect = [xs[i0], ys[j0], xs[i1 + 1], ys[j1 + 1]], a = (r[2] - r[0]) * (r[3] - r[1]);
      if (!best || a > best.a + 1e-9) best = { a, r, c: [i0, j0, i1, j1] };
    }
    if (!best) return out;
    out.push(best.r);
    for (let i = best.c[0]; i <= best.c[2]; i++) for (let j = best.c[1]; j <= best.c[3]; j++) open[i][j] = false;
  }
}

/** Roofs for the whole building, one per wing. Null if it has corners that are not square. */
export function autoRoofs(project: Project, end: Exclude<RoofEnd, 'join'>, pitch: number = ROOF_DEFAULTS.pitch, overhang: number = ROOF_DEFAULTS.overhang): Roof[] | null {
  const top = topLevel(project);
  if (!top) return null;
  const out: Roof[] = [];
  for (const outline of footprint(project, top.id)) {
    const rects = wings(outline);
    if (!rects) return null;
    const first = out.length;
    for (const rect of rects) {
      const ridge = rect[2] - rect[0] >= rect[3] - rect[1] ? 'x' : 'y', i = ridge === 'x' ? 0 : 1;
      const meets = (e: 0 | 1): RoofEnd => out.slice(first).some((q) => Math.abs(q.rect[e ? i : i + 2] - rect[e ? i + 2 : i]) < 0.02 && q.rect[1 - i] < rect[3 - i] - 0.05 && q.rect[3 - i] > rect[1 - i] + 0.05) ? 'join' : end;
      out.push({ id: uid('roof'), name: out.length ? `Wing ${out.length + 1}` : 'Main roof', rect, eave: top.elevation + top.height, pitch, overhang, ridge, ends: [meets(0), meets(1)] });
    }
  }
  return out;
}
