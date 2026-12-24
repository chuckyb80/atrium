import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { parseBrief } from '../generate/brief';
import { generateProject } from '../generate/layout';
import { pointInPolygon } from '../model/geometry';
import { levelTopology } from '../model/topology';
import type { Vec2 } from '../model/types';
import { parseDeed } from '../site/deed';
import { groundFootprint, lotFromDeed, placeLot, setNorth } from '../site/place';
import { buildModel } from '../three/build';
import { toUnreal, unrealProjectFiles, unrealScene } from './unreal';

const text = 'N 90 E 60 m\nN 0 E 80 m\nS 90 W 60 m\nS 0 E 80 m';
const make = (brief = 'Three bedroom two storey family house with a study') => { const p = generateProject(parseBrief(brief), brief); placeLot(p, lotFromDeed(parseDeed(text, 'm'), { text, unit: 'm', turn: 0 })); return p; };
const back = (v: number[]): Vec2 => [v[0] / 100, -v[1] / 100];

describe('Unreal export', () => {
  it('uses the same axes as Unreal\'s own glTF import, so the lot and the house line up', () => {
    const p = make();
    const s = unrealScene(p, null, '');
    // Unreal reads glTF (x, y up, z) as (x, z, y) in centimetres.
    const model = buildModel(p, { roof: true });
    const box = new THREE.Box3().setFromObject(model);
    const lo = [box.min.x, box.min.z, box.min.y].map((v) => v * 100), hi = [box.max.x, box.max.z, box.max.y].map((v) => v * 100);
    // Window sills stand 2 cm proud of the walls.
    lo.forEach((v, i) => expect(Math.abs(v - s.bounds.min[i])).toBeLessThan(2.5));
    hi.forEach((v, i) => expect(Math.abs(v - s.bounds.max[i])).toBeLessThan(2.5));
    // The building sits inside its lot in Unreal's axes too.
    for (const q of groundFootprint(p).flat()) expect(pointInPolygon(toUnreal(q).slice(0, 2) as Vec2, s.lot.map((v) => [v[0], v[1]] as Vec2))).toBe(true);
  });

  it('points the sun from the right quarter, turned house included', () => {
    const p = make();
    // Due south, 30 degrees up. On an unturned plan south is Unreal +Y.
    let t = unrealScene(p, { azimuth: 180, elevation: 30 }, 'x').sun.towards;
    expect(t[0]).toBeCloseTo(0, 3); expect(t[1]).toBeCloseTo(0.866, 3); expect(t[2]).toBeCloseTo(0.5, 3);
    setNorth(p, 90); // true north to the right (+X), so south is -X
    t = unrealScene(p, { azimuth: 180, elevation: 30 }, 'x').sun.towards;
    expect(t[0]).toBeCloseTo(-0.866, 3); expect(t[1]).toBeCloseTo(0, 3);
  });

  it('never leaves the scene dark: no place, or a sun that is down, gives daylight and says so', () => {
    for (const sun of [null, { azimuth: 300, elevation: -20 }]) {
      const s = unrealScene(make(), sun, 'midnight').sun;
      expect(s.towards[2]).toBeGreaterThan(0.4);
      expect(s.label).toMatch(/No date and place|afternoon/);
    }
  });

  it('starts outside the front door, and stands cameras inside the rooms they are named for', () => {
    const p = make(), s = unrealScene(p, null, '');
    const fp = groundFootprint(p);
    expect(fp.some((f) => pointInPolygon(back(s.start.at), f))).toBe(false);
    const rooms = p.levels.flatMap((l) => levelTopology(p, l.id).rooms.map((r) => ({ n: `${r.name} (${l.name})`, r })));
    const inside = s.cameras.filter((c) => /\(/.test(c.name));
    expect(inside.length).toBeGreaterThanOrEqual(3);
    for (const c of inside) expect(pointInPolygon(back(c.at), rooms.find((x) => x.n === c.name)!.r.net), c.name).toBe(true);
    for (const c of s.cameras.slice(0, 3)) expect(fp.some((f) => pointInPolygon(back(c.at), f)), c.name).toBe(false);
  });

  it('opens the inside doors clear of the doorway, and shuts the outside ones', () => {
    const p = make('Single storey 2 bed cabin, 9 x 7 m'), ext = levelTopology(p, p.levels[0].id).exterior;
    const leaves = (open: boolean, name: string) => { const out: THREE.Box3[] = []; buildModel(p, { openDoors: open }).traverse((o) => { if (o.name === name) out.push(new THREE.Box3().setFromObject(o)); }); return out; };
    const doors = p.openings.filter((o) => o.kind === 'door'), outside = doors.filter((o) => ext.has(o.wall));
    expect(outside.length).toBeGreaterThan(0);
    expect(leaves(true, 'Front door')).toHaveLength(outside.length);
    expect(leaves(true, 'Inside door')).toHaveLength(doors.length - outside.length);
    for (const o of doors) {
      const w = p.walls.find((x) => x.id === o.wall)!, L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
      const c = new THREE.Vector3(w.a[0] + ((w.b[0] - w.a[0]) * o.offset) / L, 1, -(w.a[1] + ((w.b[1] - w.a[1]) * o.offset) / L));
      const name = ext.has(o.wall) ? 'Front door' : 'Inside door';
      expect(leaves(false, name).some((b) => b.containsPoint(c))).toBe(true);
      expect(leaves(true, name).some((b) => b.containsPoint(c))).toBe(name === 'Front door');
    }
  });

  it('packs a complete project', () => {
    const f = unrealProjectFiles(unrealScene(make(), null, ''), new Uint8Array([1]), { importer: 'i', init: 'n', license: 'l' });
    expect(Object.keys(f)).toEqual(expect.arrayContaining(['AtriumHouse.uproject', 'Content/Python/init_unreal.py', 'Content/Python/atrium_import.py', 'Atrium/scene.json', 'Atrium/building.glb']));
    const u = JSON.parse(new TextDecoder().decode(f['AtriumHouse.uproject']));
    expect(u.Plugins.map((p: { Name: string }) => p.Name)).toContain('PythonScriptPlugin');
  });
});
