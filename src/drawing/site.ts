import { add, boxAdd, dist, emptyBox, signedArea } from '../model/geometry';
import { footprint } from '../model/topology';
import type { Project, Vec2 } from '../model/types';
import { ACRE } from '../site/bearings';
import { faceDistances, sideLabels } from '../site/place';
import { bounds, line, poly, text, type Drawing, type Prim } from './types';

const SCALES = [200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000];
/** Room for one drawing on an A3 sheet, mm (see export/pdf.ts). */
const SHEET = { w: 392, h: 235 };
/** Names that mean water, drawn in blue. */
export const WATER = /brook|stream|river|creek|lake|pond|shore|water/i;

/** The largest scale at which everything fits an A3 sheet, bearings table and all. */
export function siteDrawing(project: Project): Drawing {
  let d: Drawing;
  for (const scale of SCALES) {
    d = drawAt(project, scale);
    const b = bounds(d);
    if ((b.maxX - b.minX) * 1000 <= SHEET.w * scale && (b.maxY - b.minY) * 1000 <= SHEET.h * scale) break;
  }
  return d!;
}

function drawAt(project: Project, scale: number): Drawing {
  const prims: Prim[] = [];
  const { site } = project;
  const b = site.boundary;
  const levels = [...project.levels].sort((x, y) => x.elevation - y.elevation);
  const ground = levels[0];
  const box = b.reduce((acc, p) => boxAdd(acc, p), emptyBox());
  for (const p of project.walls) boxAdd(box, p.a);
  // Text and symbols keep the same size on paper at any scale.
  const k = scale / 200;

  if (b.length >= 3) prims.push(poly(b, 'C-PROP', { fill: 'site', stroke: 'heavy', dash: 'dashdot' }));
  // Spot heights and pins are for the site view; dozens of them would bury a printed sheet.
  for (const f of site.features ?? []) {
    if (f.kind === 'point') continue;
    prims.push({ kind: 'poly', rings: [f.points], closed: f.kind === 'area', stroke: WATER.test(f.name) && f.kind === 'line' ? 'medium' : 'thin', dash: f.kind === 'area' ? 'dash' : undefined, layer: 'C-SITE' });
    const at = f.points[Math.floor(f.points.length * 0.9)];
    prims.push(text([at[0] + 0.5 * k, at[1]], f.name.length > 42 ? `${f.name.slice(0, 40)}…` : f.name, 'C-SITE', 0.36 * k, 'start'));
  }
  let fpArea = 0;
  if (ground) {
    // Roof plan of the building with its storey count.
    for (const ringPts of footprint(project, levels.at(-1)!.id)) prims.push(poly(ringPts, 'A-WALL', { fill: 'footprint', stroke: 'cut' }));
    for (const ringPts of footprint(project, ground.id)) fpArea += Math.abs(signedArea(ringPts));
  }
  if (site.surveyed) {
    for (const f of faceDistances(project)) {
      prims.push(line(f.from, f.to, 'A-DIMS', 'hair'));
      const v: Vec2 = [f.to[0] - f.from[0], f.to[1] - f.from[1]], upright = Math.abs(v[1]) > Math.abs(v[0]);
      const m: Vec2 = [f.from[0] + v[0] * 0.5, f.from[1] + v[1] * 0.5];
      prims.push(text(upright ? [m[0] - 0.2 * k, m[1]] : [m[0], m[1] + 0.2 * k], `${f.distance.toFixed(1)} m`, 'A-DIMS', 0.4 * k, 'middle', upright ? { rotate: 90 } : {}));
    }
    // Bearings and lengths along each side, outside the lot; a side too short for its label gets a number and a line in the table.
    const table: string[] = [];
    for (const s of sideLabels(site)) {
      const L = dist(s.a, s.b), size = 0.4 * k;
      if (L < 1e-6) continue;
      const d: Vec2 = [(s.b[0] - s.a[0]) / L, (s.b[1] - s.a[1]) / L];
      let rot = (Math.atan2(d[1], d[0]) * 180) / Math.PI;
      const flip = rot > 90 || rot <= -90;
      if (flip) rot += rot > 0 ? -180 : 180;
      const short = s.label.length * size * 0.74 > L;
      const label = short ? String(table.push(s.label)) : s.label;
      // The lot runs counter-clockwise, so outside is on the right. Text sits on its baseline, above the line when flipped.
      const off = (short ? 0.6 : flip ? 0.25 : 0.65) * k;
      // Numbers stay upright: a turned 6 reads as a 9.
      prims.push(text([(s.a[0] + s.b[0]) / 2 + d[1] * off, (s.a[1] + s.b[1]) / 2 - d[0] * off - (short ? size / 2 : 0)], label, 'C-PROP', size, 'middle', short ? {} : { rotate: rot }));
    }
    table.forEach((t, i) => prims.push(text([box.maxX + 3 * k, box.maxY - (4.5 + i * 0.8) * k], `${i + 1}  ${t}`, 'C-PROP', 0.4 * k, 'start')));
  }
  const siteArea = b.length >= 3 ? Math.abs(signedArea(b)) : 0;
  const cx = (box.minX + box.maxX) / 2;
  prims.push(text([cx, box.minY - 1.2 * k], `Site ${siteArea.toFixed(0)} m²${site.surveyed ? ` (${(siteArea / ACRE).toFixed(2)} acres)` : ''}  ·  Footprint ${fpArea.toFixed(0)} m²  ·  Coverage ${siteArea ? ((fpArea / siteArea) * 100).toFixed(siteArea > 20000 ? 1 : 0) : '–'}%  ·  ${levels.length} storey${levels.length === 1 ? '' : 's'}`, 'A-ANNO', 0.35 * k));
  // North arrow, rotated by the site's north angle.
  const c: Vec2 = [box.maxX + 2.5 * k, box.maxY - 1.5 * k];
  const rad = (-site.north * Math.PI) / 180;
  const rot = (p: Vec2): Vec2 => add(c, [k * (p[0] * Math.cos(rad) - p[1] * Math.sin(rad)), k * (p[0] * Math.sin(rad) + p[1] * Math.cos(rad))]);
  prims.push(poly([rot([0, 1.1]), rot([0.45, -0.7]), rot([0, -0.35]), rot([-0.45, -0.7])], 'A-ANNO', { fill: 'poche', stroke: 'thin' }));
  prims.push(text(rot([0, 1.5]), 'N', 'A-ANNO', 0.45 * k, 'middle', { weight: 'bold' }));
  // Scale bar, 50 mm on paper.
  const s0: Vec2 = [box.minX, box.minY - 2.6 * k], u = 2 * k;
  for (let i = 0; i < 5; i++) prims.push(poly([[s0[0] + i * u, s0[1]], [s0[0] + (i + 1) * u, s0[1]], [s0[0] + (i + 1) * u, s0[1] + 0.25 * k], [s0[0] + i * u, s0[1] + 0.25 * k]], 'A-ANNO', { fill: i % 2 ? 'white' : 'poche', stroke: 'hair' }));
  prims.push(text([s0[0], s0[1] - 0.45 * k], '0', 'A-ANNO', 0.25 * k, 'middle'));
  prims.push(text([s0[0] + 5 * u, s0[1] - 0.45 * k], `${5 * u} m`, 'A-ANNO', 0.25 * k, 'middle'));
  return { id: 'site', title: 'Site plan', scale, prims };
}
