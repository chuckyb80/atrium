import { beforeEach, describe, expect, it } from 'vitest';
import * as WebIFC from 'web-ifc';
import { siteDrawing } from '../drawing/site';
import { bounds } from '../drawing/types';
import { toIfc } from '../export/ifc';
import { sheetLayout } from '../export/pdf';
import { parseBrief } from '../generate/brief';
import { generateProject } from '../generate/layout';
import { dist, pointInPolygon, signedArea } from '../model/geometry';
import type { Project, Vec2 } from '../model/types';
import { validate } from '../model/validate';
import { planToGround, turnCw } from './bearings';
import { parseDeed } from './deed';
import { toLonLat, type LonLat } from './geo';
import { buildingCentre, combineLots, deepestPoint, faceDistances, lotFromDeed, lotFromShapes, moveHouse, nearestLotLine, placeLot, setNorth, sideLabels, type Lot } from './place';
import { sunVector } from './sun';

// A made-up flag lot: a 20 m wide, 60 m long strip from the road, then a 120 x 90 m body.
const FLAG = `N 90 E 20 m\nN 0 E 60 m\nN 90 E 100 m\nN 0 E 90 m\nS 90 W 120 m\nS 0 E 150 m`;
const src = { text: FLAG, unit: 'm' as const, turn: 0 };
const flag = () => lotFromDeed(parseDeed(FLAG, 'm'), src);
const ORIGIN: LonLat = [-63.5, 44.6];
let p: Project;
beforeEach(() => { p = generateProject(parseBrief('Single storey 2 bed cabin, 9 x 7 m'), 'cabin'); });

/** Longitude and latitude of a plan point, by way of the project's own origin. */
const onEarth = (q: Project, v: Vec2) => toLonLat(planToGround(v, q.site.north), [q.site.longitude!, q.site.latitude!]);

describe('placing a real lot', () => {
  it('finds a spot deep inside, not in the strip', () => {
    const d = deepestPoint(flag().ring);
    expect(pointInPolygon(d, flag().ring)).toBe(true);
    expect(d[1]).toBeGreaterThan(90);
  });

  it.each([['counter-clockwise', FLAG], ['clockwise', `N 0 E 150 m\nN 90 E 120 m\nS 0 E 90 m\nS 90 W 100 m\nS 0 E 60 m\nS 90 W 20 m`]])('keeps area, order and side labels for a %s deed', (_, text) => {
    const d = parseDeed(text, 'm');
    placeLot(p, lotFromDeed(d, { text, unit: 'm', turn: 0 }));
    expect(signedArea(p.site.boundary)).toBeCloseTo(12000, 6);
    expect(p.site.deed!.text).toBe(text);
    const labels = sideLabels(p.site);
    expect(labels).toHaveLength(6);
    // Each label sits on the side it describes.
    for (const l of labels) expect(Number(/([\d.]+) m$/.exec(l.label)![1])).toBeCloseTo(dist(l.a, l.b), 6);
    const n = nearestLotLine(p)!;
    expect(n.distance).toBeGreaterThan(35);
    expect(validate(p).filter((i) => /lot line/.test(i.message))).toEqual([]);
  });

  it('keeps every corner of the lot at the same place on the earth while the house moves and turns', () => {
    const base = flag();
    placeLot(p, { ...base, origin: ORIGIN, features: [{ id: 'f', kind: 'point', name: 'Well', points: [[40, 100]] }] });
    const want = base.ring.map((c) => toLonLat(c, ORIGIN)), well = toLonLat([40, 100], ORIGIN);
    const err = (a: LonLat, b: LonLat) => Math.hypot((a[0] - b[0]) * 79000, (a[1] - b[1]) * 111000);
    const worst = () => Math.max(err(onEarth(p, p.site.features![0].points[0]), well), ...p.site.boundary.map((c, i) => err(onEarth(p, c), want[i])));
    expect(worst()).toBeLessThan(0.002);
    let seed = 3;
    const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) - 0.5;
    for (let i = 0; i < 60; i++) {
      const c = onEarth(p, buildingCentre(p));
      if (i % 2) moveHouse(p, [rnd() * 30, rnd() * 30]);
      else { setNorth(p, rnd() * 720); expect(err(onEarth(p, buildingCentre(p)), c)).toBeLessThan(0.002); }
      expect(p.site.north).toBeGreaterThan(-180.0001); expect(p.site.north).toBeLessThanOrEqual(180);
    }
    expect(worst()).toBeLessThan(0.02);
    expect(signedArea(p.site.boundary)).toBeCloseTo(12000, 4);
  });

  it('moves the house the way it is dragged', () => {
    placeLot(p, flag());
    const [north, east] = faceDistances(p).map((f) => f.distance);
    moveHouse(p, [10, 5]);
    const after = faceDistances(p).map((f) => f.distance);
    expect(after[0]).toBeCloseTo(north - 5, 6);
    expect(after[1]).toBeCloseTo(east - 10, 6);
  });

  it('leaves the old rectangle alone when north changes on a plain plot', () => {
    const before = structuredClone(p.site.boundary);
    setNorth(p, 30);
    expect(p.site.boundary).toEqual(before);
    expect(p.site.north).toBe(30);
  });

  it('warns about the setback, then about crossing the line', () => {
    placeLot(p, flag());
    const east = faceDistances(p)[1].distance;
    p.site.setback = 2.44;
    moveHouse(p, [east - 1, 0]);
    expect(nearestLotLine(p)!.distance).toBeCloseTo(1, 6);
    expect(validate(p).map((i) => i.message).join()).toMatch(/1\.00 m from the lot line; the setback is 2\.44 m/);
    moveHouse(p, [3, 0]);
    expect(nearestLotLine(p)!.distance).toBeLessThan(0);
    expect(validate(p).map((i) => i.message).join()).toMatch(/crosses the lot line/);
  });

  it('fits a magnetic-north deed onto a mapped lot and says how far north was off', () => {
    const mapped: Lot = lotFromShapes({ name: 'Lot line', kind: 'area', closed: true, coords: flag().ring.map((c) => toLonLat(c, ORIGIN)) }, [{ name: 'Brook', kind: 'line', closed: false, coords: [toLonLat([50, 70], ORIGIN), toLonLat([60, 140], ORIGIN)] }]);
    const magnetic = lotFromDeed(parseDeed(FLAG, 'm', 17.4), src);
    const both = combineLots(magnetic, mapped);
    expect(both.turn).toBeCloseTo(-17.4, 1);
    expect(both.worst).toBeLessThan(0.03);
    expect(both.features).toHaveLength(1);
    placeLot(p, both);
    expect(p.site.latitude).toBeCloseTo(44.601, 2);
    // A different lot must not pass quietly.
    expect(combineLots({ ring: [[0, 0], [100, 0], [100, 100], [0, 100]] }, mapped).worst).toBeGreaterThan(20);
  });
});

describe('what uses the site', () => {
  it('prints big lots at a scale that fits A3, with readable text', () => {
    expect(siteDrawing(p).scale).toBe(200);
    placeLot(p, flag());
    const d = siteDrawing(p);
    expect(d.scale).toBe(1000);
    const label = d.prims.find((x) => x.kind === 'text' && /°/.test(x.text));
    expect(label && label.kind === 'text' && (label.size * 1000) / d.scale).toBeCloseTo(2, 6); // mm on paper
    const text = d.prims.flatMap((x) => (x.kind === 'text' ? [x.text] : [])).join('\n');
    expect(text).toContain('Site 12000 m² (2.97 acres)');
  });

  it('never lets a site plan run off the PDF sheet, however long the lot', () => {
    for (const long of [80, 300, 650, 1400, 3000]) {
      const text = `N 57 E ${long} m\nN 33 W 105 m\nS 57 W ${long} m\nS 33 E 105 m`;
      placeLot(p, lotFromDeed(parseDeed(text, 'm'), { text, unit: 'm', turn: 0 }));
      setNorth(p, 33); // long side across the page: the widest case
      const d = siteDrawing(p), b = bounds(d), sheet = sheetLayout([d]);
      expect(sheet.scale, `${long} m`).toBe(d.scale); // the sheet prints at the scale the text was sized for
      expect(((b.maxX - b.minX) * 1000) / sheet.scale).toBeLessThan(sheet.areaW);
      expect(((b.maxY - b.minY) * 1000) / sheet.scale).toBeLessThan(sheet.areaH);
    }
  });

  it('writes true north and an exact position into IFC', async () => {
    placeLot(p, { ...flag(), origin: ORIGIN });
    setNorth(p, 30);
    const api = new WebIFC.IfcAPI();
    await api.Init();
    const m = api.OpenModel(new TextEncoder().encode(toIfc(p, { timestamp: '2026-01-01T00:00:00' })));
    const one = (t: number) => api.GetLine(m, api.GetLineIDsWithType(m, t).get(0));
    const deg = (v: { value: number }[]) => v.map((x) => (typeof x === 'number' ? x : x.value)).reduce((s, x, i) => s + x / [1, 60, 3600, 3600e6][i], 0);
    const site = one(WebIFC.IFCSITE);
    expect(deg(site.RefLatitude.value ?? site.RefLatitude)).toBeCloseTo(p.site.latitude!, 8);
    expect(deg(site.RefLongitude.value ?? site.RefLongitude)).toBeCloseTo(p.site.longitude!, 8);
    const north = api.GetLine(m, one(WebIFC.IFCGEOMETRICREPRESENTATIONCONTEXT).TrueNorth.value).DirectionRatios.map((x: { value: number }) => x.value);
    const want = turnCw([0, 1], 30);
    expect(north[0]).toBeCloseTo(want[0], 6); expect(north[1]).toBeCloseTo(want[1], 6);
    api.CloseModel(m);
  });

  it('points the 3D sun the right way, on a turned house too', () => {
    const noon = { azimuth: 180, elevation: 30 };
    const v = sunVector(noon, 0); // due south is +z
    expect(v[0]).toBeCloseTo(0, 9); expect(v[1]).toBeCloseTo(0.5, 9); expect(v[2]).toBeCloseTo(Math.cos(Math.PI / 6), 9);
    // True north to the right of the plan: south is then to the left.
    expect(sunVector(noon, 90)[0]).toBeCloseTo(-Math.cos(Math.PI / 6), 9);
  });
});
