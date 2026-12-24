import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { parseBrief } from '../generate/brief';
import { generateProject } from '../generate/layout';
import { unrealScene } from '../export/unreal';
import { pointInPolygon, projectToSegment } from '../model/geometry';
import { autoRoofs } from '../model/roof';
import { flicker, house } from '../model/testing';
import type { Project, Vec2 } from '../model/types';
import { buildModel } from './build';
import { treeSpots } from './woods';

/** An L with a garage in one leg, inside walls that meet the outside ones, and every kind of door. */
function sample(roofs: 'none' | 'gable' | 'hip'): Project {
  const p = house([[0, 0], [18, 0], [18, 7], [8, 7], [8, 16], [0, 16]]);
  p.walls.push({ id: 'i1', level: 'l', a: [0.1, 6.9], b: [7.9, 6.9], thickness: 0.2 }, { id: 'i2', level: 'l', a: [12, 0.1], b: [12, 6.9], thickness: 0.12 }, { id: 'i3', level: 'l', a: [7.9, 0.1], b: [7.9, 6.9], thickness: 0.2 });
  p.openings.push(
    { id: 'g', wall: 'w4', kind: 'door', offset: 4, width: 4.8, sill: 0, height: 2.1, style: 'overhead' } as never,
    { id: 's', wall: 'w0', kind: 'door', offset: 14.5, width: 2.4, sill: 0, height: 2.1, style: 'slide', panels: 2 } as never,
    { id: 'f', wall: 'w0', kind: 'door', offset: 10, width: 0.9, sill: 0, height: 2.1 } as never,
    { id: 'n', wall: 'w1', kind: 'window', offset: 3, width: 1.8, sill: 0.9, height: 1.2, panels: 2 } as never,
    { id: 'd', wall: 'i1', kind: 'door', offset: 2, width: 0.8, sill: 0, height: 2.05 } as never,
  );
  p.finish = { siding: '#54565a', roof: '#333333', trim: '#111111', garageDoor: '#aaaaaa', pattern: 'lap' };
  if (roofs !== 'none') {
    p.roofs = autoRoofs(p, roofs)!;
    // The garage leg stands taller, as they do.
    const leg = p.roofs.find((r) => r.rect[3] > 10)!;
    leg.eave += 0.9;
    for (const id of ['w3', 'w4', 'w5', 'i1']) p.walls.find((w) => w.id === id)!.height = leg.eave;
  }
  return p;
}

describe('3D model', () => {
  it.each(['none', 'gable', 'hip'] as const)('has no two materials flickering in one plane: %s roof', (kind) => {
    expect(flicker(buildModel(sample(kind), { openDoors: true }))).toEqual([]);
  });

  it('has none in a generated two storey house either', () => {
    const brief = 'Three bedroom two storey family house with a study';
    expect(flicker(buildModel(generateProject(parseBrief(brief), brief)))).toEqual([]);
  });

  it('shows the garage door itself from outside, not its backing', () => {
    const root = buildModel(sample('none'));
    root.updateWorldMatrix(true, true);
    const c = new THREE.Vector3(4, 1, -30), hit = new THREE.Raycaster(c, new THREE.Vector3(0, 0, 1)).intersectObject(root).filter((h) => (h.object as THREE.Mesh).isMesh);
    expect(hit[0].object.name).toBe('Garage door');
  });

  it('keeps trees off the drive, and cameras clear of trees', () => {
    const p = sample('gable'), drive: Vec2[] = [[2, 16], [6, 16], [6, 80], [2, 80]];
    p.site.features = [{ id: 'w', kind: 'area', name: 'Woods', points: [[-90, -90], [110, -90], [110, 110], [-90, 110]] }, { id: 'd', kind: 'area', name: 'Driveway', points: drive }];
    const spots = treeSpots(p);
    expect(spots.length).toBeGreaterThan(200);
    for (const { at } of spots) expect(pointInPolygon(at, drive)).toBe(false);
    const s = unrealScene(p, null, '');
    // In thick woods no spot is ever clear all the way; at least none is inside a tree.
    for (const c of s.cameras.slice(0, 3)) for (const t of spots) expect(Math.hypot(t.at[0] - c.at[0] / 100, -t.at[1] - c.at[1] / 100)).toBeGreaterThan(1);
    p.site.features[0].points = [[-90, 45], [110, 45], [110, 110], [-90, 110]];
    const open = unrealScene(p, null, ''), near = treeSpots(p);
    for (const c of open.cameras.slice(0, 3)) for (const t of near) expect(projectToSegment(t.at, [c.at[0] / 100, -c.at[1] / 100], [c.look[0] / 100, -c.look[1] / 100]).d).toBeGreaterThan(3);
  });
});
