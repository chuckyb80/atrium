import { add, boxAdd, emptyBox, signedArea } from '../model/geometry';
import { footprint } from '../model/topology';
import type { Project, Vec2 } from '../model/types';
import { poly, text, type Drawing, type Prim } from './types';

export function siteDrawing(project: Project): Drawing {
  const prims: Prim[] = [];
  const b = project.site.boundary;
  const levels = [...project.levels].sort((x, y) => x.elevation - y.elevation);
  const ground = levels[0];
  if (b.length >= 3) prims.push(poly(b, 'C-PROP', { fill: 'site', stroke: 'heavy', dash: 'dashdot' }));
  let fpArea = 0;
  if (ground) {
    // Roof plan of the building with its storey count.
    for (const ringPts of footprint(project, levels.at(-1)!.id)) prims.push(poly(ringPts, 'A-WALL', { fill: 'footprint', stroke: 'cut' }));
    for (const ringPts of footprint(project, ground.id)) fpArea += Math.abs(signedArea(ringPts));
  }
  const box = b.reduce((acc, p) => boxAdd(acc, p), emptyBox());
  for (const p of project.walls) boxAdd(box, p.a);
  const siteArea = b.length >= 3 ? Math.abs(signedArea(b)) : 0;
  const cx = (box.minX + box.maxX) / 2;
  prims.push(text([cx, box.minY - 1.2], `Site ${siteArea.toFixed(0)} m²  ·  Footprint ${fpArea.toFixed(0)} m²  ·  Coverage ${siteArea ? ((fpArea / siteArea) * 100).toFixed(0) : '–'}%  ·  ${levels.length} storey${levels.length === 1 ? '' : 's'}`, 'A-ANNO', 0.35));
  // North arrow, rotated by the site's north angle.
  const c: Vec2 = [box.maxX + 2.5, box.maxY - 1.5];
  const rad = (-project.site.north * Math.PI) / 180;
  const rot = (p: Vec2): Vec2 => add(c, [p[0] * Math.cos(rad) - p[1] * Math.sin(rad), p[0] * Math.sin(rad) + p[1] * Math.cos(rad)]);
  prims.push(poly([rot([0, 1.1]), rot([0.45, -0.7]), rot([0, -0.35]), rot([-0.45, -0.7])], 'A-ANNO', { fill: 'poche', stroke: 'thin' }));
  prims.push(text(add(rot([0, 1.5]), [0, 0]), 'N', 'A-ANNO', 0.45, 'middle', { weight: 'bold' }));
  // Scale bar 0-10 m.
  const s0: Vec2 = [box.minX, box.minY - 2.6];
  for (let i = 0; i < 5; i++) prims.push(poly([[s0[0] + i * 2, s0[1]], [s0[0] + i * 2 + 2, s0[1]], [s0[0] + i * 2 + 2, s0[1] + 0.25], [s0[0] + i * 2, s0[1] + 0.25]], 'A-ANNO', { fill: i % 2 ? 'white' : 'poche', stroke: 'hair' }));
  prims.push(text([s0[0], s0[1] - 0.45], '0', 'A-ANNO', 0.25, 'middle'));
  prims.push(text([s0[0] + 10, s0[1] - 0.45], '10 m', 'A-ANNO', 0.25, 'middle'));
  return { id: 'site', title: 'Site plan', scale: 200, prims };
}
