import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { elevationDrawing, sectionDrawing } from '../drawing/projection';
import { roofPlanDrawing } from '../drawing/plan';
import { paintOrder } from '../drawing/hidden';
import { toIfc } from '../export/ifc';
import { buildModel } from '../three/build';
import { emptyProject } from './factory';
import { house } from './testing';
import { pointInPolygon } from './geometry';
import { autoRoofs, flatParts, planeAt, ridgeHeight, roofHeight, roofPieces, roofWalls, ROOF_THICK, topOf, wallHeight, wings, type RoofPiece } from './roof';
import type { Project, Roof, Vec2 } from './types';

const L_SHAPE: Vec2[] = [[0, 0], [18, 0], [18, 7], [8, 7], [8, 16], [0, 16]];
const roof = (over: Partial<Roof> = {}): Roof => ({ id: 'r', name: 'R', rect: [0, 0, 12, 8], eave: 2.5, pitch: 0.5, overhang: 0.5, ridge: 'x', ends: ['gable', 'gable'], ...over });
const covers = (x: RoofPiece, p: Vec2) => pointInPolygon(p, x.region[0]) && !x.region.slice(1).some((h) => pointInPolygon(p, h));
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

/** Volume enclosed by a mesh, from its triangles: right only if it is closed and every face looks outwards. */
function volume(o: THREE.Object3D): number {
  let v = 0;
  o.updateWorldMatrix(true, true);
  o.traverse((x) => {
    const m = x as THREE.Mesh;
    if (!m.isMesh) return;
    const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry, a = g.getAttribute('position');
    const p = (i: number) => new THREE.Vector3().fromBufferAttribute(a, i).applyMatrix4(m.matrixWorld);
    for (let i = 0; i < a.count; i += 3) v += p(i).dot(p(i + 1).cross(p(i + 2))) / 6;
  });
  return v;
}

describe('sloped roofs', () => {
  it('puts the ridge where the pitch says', () => {
    // 8 m across at 6 in 12: the ridge is 2 m above the surface at the wall.
    expect(ridgeHeight(roof())).toBeCloseTo(2.5 + ROOF_THICK + 2, 9);
    expect(ridgeHeight(roof({ heel: 0.23 }))).toBeCloseTo(4.73, 9);
    // A square hip comes to a point at the same height.
    expect(ridgeHeight(roof({ rect: [0, 0, 8, 8], ends: ['hip', 'hip'] }))).toBeCloseTo(4.7, 9);
  });

  it('gives a gable two slopes and a hip four, with the right areas', () => {
    const p = emptyProject('x');
    const size = (x: RoofPiece) => Math.abs(x.region[0].reduce((s, a, i, r) => { const b = r[(i + 1) % r.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;
    p.roofs = [roof()];
    expect(roofPieces(p).map(size)).toEqual([58.5, 58.5].map((v) => expect.closeTo(v, 6)));
    p.roofs = [roof({ ends: ['hip', 'hip'] })];
    const hip = roofPieces(p).map(size);
    expect(hip).toHaveLength(4);
    expect(hip.reduce((a, b) => a + b)).toBeCloseTo(13 * 9, 6);
    expect(Math.min(...hip)).toBeCloseTo(4.5 * 4.5, 6);
  });

  it('shows exactly one roof over every point: the highest (300 random groups)', () => {
    const p = emptyProject('x');
    for (let k = 0; k < 300; k++) {
      p.roofs = Array.from({ length: 2 + Math.floor(rnd() * 3) }, (_, i) => {
        const x = rnd() * 10, y = rnd() * 10;
        return roof({ id: `r${i}`, rect: [x, y, x + 3 + rnd() * 10, y + 3 + rnd() * 10], eave: rnd() < 0.5 ? 2.5 : 2.5 + rnd() * 2, pitch: 0.2 + rnd(), ridge: rnd() < 0.5 ? 'x' : 'y', ends: [rnd() < 0.5 ? 'hip' : 'gable', rnd() < 0.5 ? 'hip' : 'gable'], overhang: 0 });
      });
      const pieces = roofPieces(p);
      for (let m = 0; m < 40; m++) {
        const q: Vec2 = [rnd() * 23, rnd() * 23];
        const over = p.roofs.filter((r) => q[0] > r.rect[0] && q[0] < r.rect[2] && q[1] > r.rect[1] && q[1] < r.rect[3]);
        const hit = pieces.filter((x) => covers(x, q));
        expect(hit.length).toBe(over.length ? 1 : 0);
        if (over.length) expect(planeAt(hit[0].plane, q)).toBeCloseTo(Math.max(...over.map((r) => roofHeight(r, q))), 5);
      }
    }
  });

  it('joins the wings of an L without steps or gaps', () => {
    for (const end of ['gable', 'hip'] as const) {
      const p = house(L_SHAPE);
      p.roofs = autoRoofs(p, end)!;
      expect(p.roofs).toHaveLength(2);
      expect(p.roofs[1].ends).toContain('join');
      const pieces = roofPieces(p), z = (q: Vec2) => { const h = pieces.filter((x) => covers(x, q)); expect(h).toHaveLength(1); return planeAt(h[0].plane, q); };
      for (let m = 0; m < 2000; m++) {
        const q: Vec2 = [0.02 + rnd() * 17.9, 0.02 + rnd() * 15.9];
        if (!pointInPolygon(q, L_SHAPE) || !pointInPolygon([q[0] + 0.01, q[1] + 0.01], L_SHAPE)) continue;
        expect(Math.abs(z(q) - z([q[0] + 0.01, q[1] + 0.01]))).toBeLessThan(0.0101);
      }
    }
  });

  it('splits a building into wings, and says so when it cannot', () => {
    expect(wings(L_SHAPE)).toHaveLength(2);
    expect(wings([[0, 0], [10, 0], [10, 10], [0, 10]])).toEqual([[0, 0, 10, 10]]);
    expect(wings([[0, 0], [10, 0], [12, 10], [0, 10]])).toBeNull();
  });

  it('walls up the gables and leaves no wall where a roof joins', () => {
    const p = house(L_SHAPE);
    p.roofs = autoRoofs(p, 'gable')!;
    const g = roofWalls(p).filter((w) => w.outline.length === 3 && w.outline.some((q) => q[1] > 3));
    // Main roof: both ends. Wing: only its free end.
    expect(g).toHaveLength(3);
    for (const w of g) expect(Math.max(...w.outline.map((q) => q[1]))).toBeCloseTo(ridgeHeight(w.roof) - ROOF_THICK, 1);
  });

  it('closes a vaulted ceiling towards the rooms with a flat one', () => {
    const p = house([[0, 0], [12, 0], [12, 8], [0, 8]]);
    p.roofs = [roof({ rect: [0, 0, 6, 8], ends: ['gable', 'join'] }), roof({ id: 'v', rect: [6, 0, 12, 8], ends: ['join', 'gable'], vaulted: true, glass: [false, true] })];
    const w = roofWalls(p);
    expect(w.filter((x) => x.kind === 'inside')).toHaveLength(1);
    expect(w.filter((x) => x.kind === 'glass')).toHaveLength(1);
    const { flat, ceilings } = flatParts(p);
    expect(flat).toHaveLength(0);
    expect(ceilings).toHaveLength(1);
    expect(Math.max(...ceilings[0].region[0].map((q) => q[0]))).toBeCloseTo(6, 6);
    // Two roofs in one plane: still one roof over every point.
    const pieces = roofPieces(p);
    for (let m = 0; m < 500; m++) { const q: Vec2 = [rnd() * 12, rnd() * 8]; expect(pieces.filter((x) => covers(x, q))).toHaveLength(1); }
  });

  it('ends a low roof inside the tall wall it runs up to, and lets a joined one carry on over it', () => {
    const p = house(L_SHAPE);
    p.walls.push({ id: 'mid', level: 'l', a: [0.1, 6.9], b: [7.9, 6.9], thickness: 0.2 });
    // The north leg stands tall; the south wing runs along its foot, 0.2 m thick wall between them.
    p.roofs = [roof({ id: 'low', rect: [0, 0, 18, 7] }), roof({ id: 'tall', rect: [0, 7, 8, 16], eave: 3.6, ridge: 'y', ends: ['gable', 'gable'] })];
    p.walls.find((w) => w.id === 'mid')!.height = 3.6;
    const low = roofPieces(p).filter((x) => x.roof.id === 'low'), at = (q: Vec2) => low.some((x) => covers(x, q));
    expect(at([4, 6.85])).toBe(true);
    expect(at([4, 6.95])).toBe(false);
    expect(at([12, 6.95])).toBe(true);
    // Joined and higher, the same wing runs unbroken over the wall.
    p.roofs[1] = roof({ id: 'tall', rect: [0, 7, 8, 16], eave: 2.9, ridge: 'y', pitch: 0.2, ends: ['gable', 'gable'] });
    p.roofs[0] = roof({ id: 'low', rect: [0, 0, 18, 7], ridge: 'x' });
    p.roofs.push(roof({ id: 'over', rect: [8, 0, 18, 7], ends: ['join', 'gable'], pitch: 0.9 }));
    const whole = roofPieces(p);
    for (let x = 0.3; x < 17.7; x += 0.37) for (let y = 0.3; y < 6.7; y += 0.31) expect(whole.some((q) => covers(q, [x, y])), `${x}, ${y}`).toBe(true);
  });

  it('makes one roof of parts that lie in one plane', () => {
    const p = emptyProject('x');
    p.roofs = [roof({ rect: [0, 0, 5, 8], ends: ['gable', 'join'] }), roof({ id: 'b', rect: [5, 0, 9, 8], ends: ['join', 'join'], vaulted: true }), roof({ id: 'c', rect: [9, 0, 16, 8], ends: ['join', 'gable'] })];
    const whole = emptyProject('y');
    whole.roofs = [roof({ rect: [0, 0, 16, 8] })];
    const shape = (q: Project) => roofPieces(q).map((x) => x.region[0].map((v) => v.map((n) => n.toFixed(3)).join()).sort().join(' ')).sort();
    expect(shape(p)).toEqual(shape(whole));
  });

  it('keeps an eave that hangs over a lower roof', () => {
    const p = emptyProject('x');
    p.roofs = [roof({ id: 'low', rect: [8, 0, 18, 8], ends: ['join', 'gable'] }), roof({ id: 'high', rect: [0, 0, 8, 8], eave: 3.7, ridge: 'y', ends: ['hip', 'hip'] })];
    const at = roofPieces(p).filter((x) => covers(x, [8.2, 1]));
    expect(at.map((x) => x.roof.id).sort()).toEqual(['high', 'low']);
  });

  it('runs walls up to the eave and measures the whole height', () => {
    const p = house(L_SHAPE);
    p.roofs = autoRoofs(p, 'gable')!;
    p.roofs[0].eave = 3;
    const l = p.levels[0], heights = p.walls.map((w) => wallHeight(p, w, l));
    expect(Math.max(...heights)).toBe(3);
    expect(Math.min(...heights)).toBe(2.5);
    p.walls[0].height = 2.1;
    expect(wallHeight(p, p.walls[0], l)).toBe(2.1);
    expect(topOf(p)).toBeCloseTo(Math.max(...p.roofs.map(ridgeHeight)), 9);
  });

  it('builds closed 3D solids of the right size', () => {
    for (const end of ['gable', 'hip'] as const) {
      const p = house(L_SHAPE);
      p.roofs = autoRoofs(p, end)!;
      const size = (r: Vec2[][]) => r.reduce((t, ring) => t + ring.reduce((s, a, i) => { const b = ring[(i + 1) % ring.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2, 0);
      let roofs = 0, gables = 0;
      buildModel(p).traverse((o) => { if (o.name === 'Roof' || o.name === 'Roof underside') roofs += volume(o); if (o.name === 'Gable') gables += volume(o); });
      expect(roofs).toBeCloseTo(roofPieces(p).reduce((t, x) => t + size(x.region) * ROOF_THICK, 0), 3);
      expect(gables).toBeCloseTo(roofWalls(p).reduce((t, w) => t + size([w.outline]) * 0.14, 0), 3);
      expect(gables > 1).toBe(end === 'gable');
    }
  });

  it('paints far surfaces first even when one is nearer on average', () => {
    // A long slope from 0 to 20 m away, and a wall at 8 m standing in front of its far half.
    const slope = { rings: [[[0, 0], [10, 0], [10, 10], [0, 10]] as Vec2[]], depth: [0, 2, 0] as [number, number, number], prims: [] };
    const wall = { rings: [[[4, 6], [6, 6], [6, 9], [4, 9]] as Vec2[]], depth: [0, 0, 11] as [number, number, number], prims: [] };
    expect(paintOrder([wall, slope])).toEqual([slope, wall]);
    expect(paintOrder([slope, wall])).toEqual([slope, wall]);
  });

  it('draws the ridge and the eave at their real heights', () => {
    const p = house(L_SHAPE);
    p.roofs = autoRoofs(p, 'gable')!;
    const top = topOf(p);
    for (const f of ['south', 'north', 'east', 'west'] as const) {
      const d = elevationDrawing(p, f), ys = d.prims.flatMap((x) => (x.kind === 'poly' && x.layer === 'A-ELEV' ? x.rings.flat().map((q) => q[1]) : []));
      expect(Math.max(...ys)).toBeCloseTo(top, 3);
      expect(d.prims.some((x) => x.kind === 'text' && x.text === `Ridge +${top.toFixed(2)}`)).toBe(true);
    }
    // Cut across the wing that runs east-west: the poche peaks at its ridge.
    const cut = sectionDrawing(p, { id: 'x', name: 'x', axis: 'x', at: 12, look: 1 }).prims.flatMap((x) => (x.kind === 'poly' && x.fill === 'poche' ? x.rings.flat() : []));
    expect(Math.max(...cut.map((q) => q[1]))).toBeCloseTo(ridgeHeight(p.roofs.find((r) => r.ridge === 'x')!), 3);
  });

  it('puts slopes, gables and ceilings in the IFC file', () => {
    const p = house([[0, 0], [12, 0], [12, 8], [0, 8]]);
    p.roofs = [roof({ glass: [true, false] })];
    const f = toIfc(p, { timestamp: '2026-01-01T00:00:00' });
    expect(f.match(/IFCSLAB\(.*\.ROOF\.\)/g)).toHaveLength(2);
    expect(f.match(/IFCPLATE\(/g)).toHaveLength(1);
    expect(f.match(/'Gable'/g)).toHaveLength(1);
    expect(f.match(/\.CEILING\.\)/g)).toHaveLength(1);
  });

  it('leaves buildings without sloped roofs exactly as they were', () => {
    const p = house(L_SHAPE), before = JSON.stringify([elevationDrawing(p, 'south'), toIfc(p, { timestamp: 't' })]);
    p.roofs = [];
    expect(JSON.stringify([elevationDrawing(p, 'south'), toIfc(p, { timestamp: 't' })])).toBe(before);
  });

  it('draws and builds 60 random houses with wings of every size and height', () => {
    for (let k = 0; k < 60; k++) {
      const a = 5 + rnd() * 9, b = 5 + rnd() * 9, c = 3 + rnd() * 7, d = 3 + rnd() * 7;
      const p = house([[0, 0], [a + c, 0], [a + c, b * (0.4 + rnd() * 0.5)], [a, b * 0.4 + 0.001 * k], [a, b + d], [0, b + d]].map((q, i, all) => (i === 3 ? [q[0], all[2][1]] : q) as Vec2));
      p.roofs = autoRoofs(p, rnd() < 0.5 ? 'gable' : 'hip', 0.2 + rnd() * 0.9, rnd() * 0.8)!;
      p.roofs[1].eave += rnd() < 0.5 ? 0 : rnd() * 1.5;
      p.roofs[1].pitch = 0.2 + rnd() * 0.9;
      if (rnd() < 0.4) p.roofs[1].vaulted = true;
      for (const f of ['south', 'north', 'east', 'west'] as const) expect(elevationDrawing(p, f).prims.length).toBeGreaterThan(8);
      expect(sectionDrawing(p, { id: 'x', name: 'x', axis: 'x', at: a / 2 + 0.01, look: 1 }).prims.length).toBeGreaterThan(5);
      expect(roofPlanDrawing(p)!.prims.length).toBeGreaterThan(5);
      buildModel(p).traverse((o) => { if (o.name === 'Roof') expect(Number.isFinite(volume(o))).toBe(true); });
      // Quoted text holds random ids, which can spell NaN by chance.
      expect(toIfc(p).replace(/'[^']*'/g, '')).not.toMatch(/NaN|Infinity|undefined/);
    }
  });
});
