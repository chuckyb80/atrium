// IFC4 (ISO 16739) writer, Reference View style: walls, slabs, openings with
// doors/windows filling them, spaces with net-area quantities, all placed in
// a site > building > storey hierarchy. GlobalIds are derived from model ids,
// so re-exporting the same project keeps element identity stable in BIM tools.
import * as THREE from 'three';
import { add, mul, norm, perp, signedArea, sub } from '../model/geometry';
import { flatParts, planeAt, roofPieces, ROOF_THICK, roofWalls, wallHeight } from '../model/roof';
import { endConnected, footprint, levelTopology } from '../model/topology';
import type { Project, Vec2 } from '../model/types';

const B64 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';

/** 128-bit string hash (cyrb128), good enough for stable unique ids. */
function hash128(str: string): number[] {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}

/** IFC compressed GUID (22 chars) for a seed string. */
export function ifcGuid(seed: string): string {
  const [a, b, c, d] = hash128(seed);
  let n = (BigInt(a) << 96n) | (BigInt(b) << 64n) | (BigInt(c) << 32n) | BigInt(d);
  // Mark as RFC 4122 version 4 / variant 1, as other tools expect.
  n = (n & ~(0xfn << 76n)) | (0x4n << 76n);
  n = (n & ~(0x3n << 62n)) | (0x2n << 62n);
  let s = '';
  for (let i = 0; i < 22; i++) s += B64[Number((n >> BigInt(6 * (21 - i))) & 63n)];
  return s;
}

const str = (s: string | undefined) => (s === undefined ? '$' : `'${encodeIfcString(s)}'`);
function encodeIfcString(s: string) {
  let out = '';
  for (const ch of s.replace(/'/g, "''").replace(/\\/g, '\\\\')) {
    const c = ch.codePointAt(0)!;
    out += c < 0x20 || c > 0x7e ? `\\X2\\${c.toString(16).toUpperCase().padStart(4, '0')}\\X0\\` : ch;
  }
  return out;
}
const num = (v: number) => {
  const r = Math.round(v * 1e6) / 1e6;
  return Number.isInteger(r) ? `${r}.` : `${r}`;
};

class Step {
  lines: string[] = [];
  n = 0;
  add(entity: string): string {
    this.n += 1;
    this.lines.push(`#${this.n}=${entity};`);
    return `#${this.n}`;
  }
}

export function toIfc(project: Project, opts: { author?: string; timestamp?: string } = {}): string {
  const s = new Step();
  const G = (k: string) => `'${ifcGuid(`${project.id}/${k}`)}'`;
  const pt3 = (x: number, y: number, z: number) => s.add(`IFCCARTESIANPOINT((${num(x)},${num(y)},${num(z)}))`);
  const pt2 = (x: number, y: number) => s.add(`IFCCARTESIANPOINT((${num(x)},${num(y)}))`);
  const dir3 = (x: number, y: number, z: number) => s.add(`IFCDIRECTION((${num(x)},${num(y)},${num(z)}))`);
  const origin = pt3(0, 0, 0);
  const zUp = dir3(0, 0, 1), xAxis = dir3(1, 0, 0);
  const worldAxes = s.add(`IFCAXIS2PLACEMENT3D(${origin},${zUp},${xAxis})`);
  // True north as a direction in plan coordinates, so BIM tools get the sun right.
  const n = (project.site.north * Math.PI) / 180;
  const trueNorth = s.add(`IFCDIRECTION((${num(Math.sin(n))},${num(Math.cos(n))}))`);
  const ctx = s.add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${worldAxes},${trueNorth})`);
  const body = s.add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${ctx},$,.MODEL_VIEW.,$)`);
  const units = [
    s.add(`IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)`),
    s.add(`IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)`),
    s.add(`IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)`),
    s.add(`IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)`),
  ];
  const unitAssign = s.add(`IFCUNITASSIGNMENT((${units.join(',')}))`);
  const proj = s.add(`IFCPROJECT(${G('project')},$,${str(project.name)},${str(project.brief)},$,$,$,(${ctx}),${unitAssign})`);

  const placement = (rel: string | null, p: [number, number, number], xdir?: Vec2) => {
    const ax = s.add(`IFCAXIS2PLACEMENT3D(${pt3(...p)},${zUp},${xdir ? dir3(xdir[0], xdir[1], 0) : xAxis})`);
    return s.add(`IFCLOCALPLACEMENT(${rel ?? '$'},${ax})`);
  };
  const extrude = (profile: string, depth: number, at: [number, number, number] = [0, 0, 0]) =>
    s.add(`IFCEXTRUDEDAREASOLID(${profile},${s.add(`IFCAXIS2PLACEMENT3D(${pt3(...at)},$,$)`)},${zUp},${num(depth)})`);
  const shape = (solid: string, type = 'SweptSolid') =>
    s.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${s.add(`IFCSHAPEREPRESENTATION(${body},'Body','${type}',(${solid}))`)}))`);
  const rectProfile = (cx: number, cy: number, xd: number, yd: number) =>
    s.add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${s.add(`IFCAXIS2PLACEMENT2D(${pt2(cx, cy)},$)`)},${num(xd)},${num(yd)})`);
  const polyProfile = (pts: Vec2[], holes: Vec2[][] = []) => {
    const ring = (r: Vec2[]) => {
      const ccw = signedArea(r) > 0 ? r : [...r].reverse();
      const ids = ccw.map((p) => pt2(p[0], p[1]));
      return s.add(`IFCPOLYLINE((${[...ids, ids[0]].join(',')}))`);
    };
    if (!holes.length) return s.add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,${ring(pts)})`);
    return s.add(`IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,${ring(pts)},(${holes.map(ring).join(',')}))`);
  };
  const dms = (deg: number) => {
    // Degrees, minutes, seconds, millionths of a second: whole seconds alone would be up to 30 m off.
    const micro = Math.round(Math.abs(deg) * 3600e6), sign = deg < 0 ? -1 : 1;
    const parts = [Math.floor(micro / 3600e6), Math.floor(micro / 60e6) % 60, Math.floor(micro / 1e6) % 60, micro % 1e6];
    return `(${parts.map((v) => (v ? sign * v : 0)).join(',')})`;
  };

  const sitePl = placement(null, [0, 0, 0]);
  const site = s.add(`IFCSITE(${G('site')},$,'Site',$,$,${sitePl},$,$,.ELEMENT.,${project.site.latitude !== undefined ? dms(project.site.latitude) : '$'},${project.site.longitude !== undefined ? dms(project.site.longitude) : '$'},0.,$,$)`);
  const bldPl = placement(sitePl, [0, 0, 0]);
  const building = s.add(`IFCBUILDING(${G('building')},$,${str(project.name)},$,$,${bldPl},$,$,.ELEMENT.,$,$,$)`);
  s.add(`IFCRELAGGREGATES(${G('agg-project')},$,$,$,${proj},(${site}))`);
  s.add(`IFCRELAGGREGATES(${G('agg-site')},$,$,$,${site},(${building}))`);

  const levels = [...project.levels].sort((a, b) => a.elevation - b.elevation);
  const storeys: string[] = [];
  for (const [li, level] of levels.entries()) {
    const stPl = placement(bldPl, [0, 0, level.elevation]);
    const storey = s.add(`IFCBUILDINGSTOREY(${G(level.id)},$,${str(level.name)},$,$,${stPl},$,$,.ELEMENT.,${num(level.elevation)})`);
    storeys.push(storey);
    const contained: string[] = [];
    const walls = project.walls.filter((w) => w.level === level.id);

    for (const w of walls) {
      const d = norm(sub(w.b, w.a));
      const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
      const ea = endConnected(w, w.a, walls) ? w.thickness / 2 : 0;
      const eb = endConnected(w, w.b, walls) ? w.thickness / 2 : 0;
      const h = wallHeight(project, w, level);
      const wPl = placement(stPl, [w.a[0], w.a[1], 0], d);
      const solid = extrude(rectProfile((L + eb - ea) / 2, 0, L + ea + eb, w.thickness), h);
      const wall = s.add(`IFCWALL(${G(w.id)},$,'Wall',$,$,${wPl},${shape(solid)},$,.STANDARD.)`);
      contained.push(wall);
      for (const o of project.openings.filter((x) => x.wall === w.id)) {
        const oPl = placement(wPl, [o.offset, 0, o.sill]);
        const oSolid = extrude(rectProfile(0, 0, o.width, w.thickness + 0.1), o.height);
        const opening = s.add(`IFCOPENINGELEMENT(${G(o.id + '/void')},$,'Opening',$,$,${oPl},${shape(oSolid)},$,.OPENING.)`);
        s.add(`IFCRELVOIDSELEMENT(${G(o.id + '/voids')},$,$,$,${wall},${opening})`);
        // A thin panel stands in for the door leaf / glazing in the middle of the wall.
        const fPl = placement(oPl, [0, 0, 0]);
        const fSolid = extrude(rectProfile(0, 0, o.width, o.kind === 'door' ? 0.05 : 0.08), o.height);
        const filler = o.kind === 'door'
          ? s.add(`IFCDOOR(${G(o.id)},$,'Door',$,$,${fPl},${shape(fSolid)},$,${num(o.height)},${num(o.width)},.DOOR.,.SINGLE_SWING_${o.swingSide === 'right' ? 'RIGHT' : 'LEFT'}.,$)`)
          : s.add(`IFCWINDOW(${G(o.id)},$,'Window',$,$,${fPl},${shape(fSolid)},$,${num(o.height)},${num(o.width)},.WINDOW.,${(o.panels ?? 1) > 1 ? '.DOUBLE_PANEL_VERTICAL.' : '.SINGLE_PANEL.'},$)`);
        s.add(`IFCRELFILLSELEMENT(${G(o.id + '/fills')},$,$,$,${opening},${filler})`);
        contained.push(filler);
      }
    }

    // Floor slab under the level; roof slab over the top level.
    const slabFor = (key: string, levelId: string, z: number, t: number, type: 'FLOOR' | 'ROOF', name: string) => {
      footprint(project, levelId).forEach((ringPts, i) => {
        const sPl = placement(stPl, [0, 0, z]);
        const slab = s.add(`IFCSLAB(${G(`${key}/${i}`)},$,${str(name)},$,$,${sPl},${shape(extrude(polyProfile(ringPts), t))},$,.${type}.)`);
        contained.push(slab);
      });
    };
    slabFor(`${level.id}/slab`, level.id, -level.slab, level.slab, 'FLOOR', 'Floor slab');
    if (li === levels.length - 1) {
      const { flat, ceilings } = flatParts(project), rel = (z: number) => z - level.elevation;
      flat.forEach(([outer, ...holes], i) => contained.push(s.add(`IFCSLAB(${G(`${level.id}/roof/${i}`)},$,'Roof slab',$,$,${placement(stPl, [0, 0, level.height - level.slab])},${shape(extrude(polyProfile(outer, holes), level.slab))},$,.ROOF.)`)));
      ceilings.forEach(({ z, region: [outer, ...holes] }, i) => contained.push(s.add(`IFCCOVERING(${G(`${level.id}/ceiling/${i}`)},$,'Ceiling',$,$,${placement(stPl, [0, 0, rel(z) - 0.015])},${shape(extrude(polyProfile(outer, holes), 0.03))},$,.CEILING.)`)));
      /** A solid between two matching outlines: corners in the first, then the same corners in the second. */
      const between = (rings: Vec2[][], first: (p: Vec2) => number[], second: (p: Vec2) => number[]) => {
        const all = rings.flat(), n = all.length, tris: number[][] = [];
        const tri = THREE.ShapeUtils.triangulateShape(rings[0].map((p) => new THREE.Vector2(...p)), rings.slice(1).map((r) => r.map((p) => new THREE.Vector2(...p))));
        for (const t of tri) {
          const [a, b, c] = signedArea(t.map((i) => all[i])) > 0 ? t : [t[0], t[2], t[1]];
          tris.push([a, b, c], [n + a, n + c, n + b]);
        }
        let start = 0;
        rings.forEach((r, k) => {
          const out = signedArea(r) > 0 === (k === 0);
          r.forEach((_, i) => { const p = start + i, q = start + ((i + 1) % r.length), [a, b] = out ? [p, q] : [q, p]; tris.push([n + a, n + b, b], [n + a, b, a]); });
          start += r.length;
        });
        const pts = s.add(`IFCCARTESIANPOINTLIST3D((${[...all.map(first), ...all.map(second)].map((p) => `(${p.map(num).join(',')})`).join(',')}))`);
        return shape(s.add(`IFCTRIANGULATEDFACESET(${pts},$,.T.,(${tris.map((t) => `(${t.map((i) => i + 1).join(',')})`).join(',')}),$)`), 'Tessellation');
      };
      roofPieces(project).forEach(({ roof, plane, region }, i) => contained.push(s.add(`IFCSLAB(${G(`${roof.id}/slope/${i}`)},$,${str(roof.name)},$,$,${placement(stPl, [0, 0, 0])},${between(region, (p) => [p[0], p[1], rel(planeAt(plane, p))], (p) => [p[0], p[1], rel(planeAt(plane, p) - ROOF_THICK)])},$,.ROOF.)`)));
      roofWalls(project).forEach((w, i) => {
        const d = norm(sub(w.b, w.a)), n = perp(d), at = (off: number) => ([u, z]: Vec2) => [...add(add(w.a, mul(d, u)), mul(n, off)), rel(z)];
        // Seen from outside, a-b runs left to right, so the outside is the first outline.
        const [from, to] = w.kind === 'glass' ? [0.07, 0.09] : [0, 0.14];
        const body = between([w.outline], at(from), at(to)), pl = placement(stPl, [0, 0, 0]), id = G(`${w.roof.id}/gable/${i}`);
        contained.push(w.kind === 'glass' ? s.add(`IFCPLATE(${id},$,'Gable glass',$,$,${pl},${body},$,.CURTAIN_PANEL.)`) : s.add(`IFCWALL(${id},$,${str(w.kind === 'inside' ? 'Vault end' : 'Gable')},$,$,${pl},${body},$,.STANDARD.)`));
      });
    }

    // Spaces with net floor area quantities.
    const spaces: string[] = [];
    for (const r of levelTopology(project, level.id).rooms) {
      const spPl = placement(stPl, [0, 0, 0]);
      const sp = s.add(`IFCSPACE(${G(r.id + '/space')},$,${str(r.name)},$,$,${spPl},${shape(extrude(polyProfile(r.net, r.netHoles), level.height - level.slab))},${str(r.name)},.ELEMENT.,.INTERNAL.,$)`);
      spaces.push(sp);
      const q = s.add(`IFCQUANTITYAREA('NetFloorArea',$,$,${num(r.netArea)},$)`);
      const qg = s.add(`IFCQUANTITYAREA('GrossFloorArea',$,$,${num(r.area)},$)`);
      const eq = s.add(`IFCELEMENTQUANTITY(${G(r.id + '/qto')},$,'Qto_SpaceBaseQuantities',$,$,(${q},${qg}))`);
      s.add(`IFCRELDEFINESBYPROPERTIES(${G(r.id + '/qto-rel')},$,$,$,(${sp}),${eq})`);
    }
    if (spaces.length) s.add(`IFCRELAGGREGATES(${G(level.id + '/spaces')},$,$,$,${storey},(${spaces.join(',')}))`);
    if (contained.length) s.add(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${G(level.id + '/contains')},$,$,$,(${contained.join(',')}),${storey})`);
  }
  if (storeys.length) s.add(`IFCRELAGGREGATES(${G('agg-building')},$,$,$,${building},(${storeys.join(',')}))`);

  const ts = opts.timestamp ?? new Date().toISOString().slice(0, 19);
  const file = `${project.name.replace(/[^\w-]+/g, '_')}.ifc`;
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');",
    `FILE_NAME(${str(file)},'${ts}',(${str(opts.author ?? project.author ?? '')}),(''),'Atrium','Atrium','');`,
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    ...s.lines,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

