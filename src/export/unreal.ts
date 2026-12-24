// What Unreal Engine needs besides the 3D model: the lot, the sun and good places to
// stand, already in Unreal's axes, so the import script only has to place things.
// Atrium and Unreal stay separate programs that pass files (their licences do not mix).
import { boxAdd, boxValid, emptyBox, norm, perp, pointInPolygon, projectToSegment, sub } from '../model/geometry';
import { ridgeHeight, roofEdge, topOf } from '../model/roof';
import { inRoom, levelTopology } from '../model/topology';
import type { Project, Vec2 } from '../model/types';
import { WATER } from '../drawing/site';
import { buildingCentre, groundFootprint } from '../site/place';
import { sunVector, type Sun } from '../site/sun';
import { materialColours } from '../three/build';
import { PAVING, treeSpots, WOODS } from '../three/woods';

type V3 = [number, number, number];
const r = (v: number) => Math.round(v * 1000) / 1000 || 0;

/** Plan metres (x east, y north, z up) to Unreal centimetres: X is plan x, Y is plan -y, Z is up. */
export const toUnreal = (p: Vec2, z = 0): V3 => [r(p[0] * 100), r(-p[1] * 100), r(z * 100)];

export interface UnrealScene {
  format: 'atrium-unreal';
  version: 1;
  name: string;
  model: string;
  /** Checks for the import: the model's size and middle, cm. */
  bounds: { min: V3; max: V3 };
  ground: number;
  lot: V3[];
  features: { name: string; closed: boolean; water: boolean; points: V3[] }[];
  sun: { towards: V3; azimuth: number; elevation: number; label: string };
  /** Colours for the materials that Unreal keeps, linear 0-1, and how the siding is laid. */
  finish: { pattern: 'lap' | 'board' | 'plain'; colours: Record<string, V3> };
  start: { at: V3; look: V3 };
  cameras: { name: string; at: V3; look: V3; lens: number }[];
}

const EYE = 1.65;

/** Outside the front door, facing it; or south of the building if no door leads out. */
function frontDoor(project: Project): { at: Vec2; look: Vec2 } {
  const g = [...project.levels].sort((a, b) => a.elevation - b.elevation)[0];
  const out = levelTopology(project, g.id).exterior;
  // A hinged door first: nobody calls the garage door or a patio slider the front door.
  for (const o of [...project.openings].sort((a, b) => Number(!!a.style && a.style !== 'swing') - Number(!!b.style && b.style !== 'swing'))) {
    const w = project.walls.find((x) => x.id === o.wall), n = w && w.level === g.id && o.kind === 'door' ? out.get(w.id) : undefined;
    if (!w || !n) continue;
    const d = norm(sub(w.b, w.a)), c: Vec2 = [w.a[0] + d[0] * o.offset, w.a[1] + d[1] * o.offset];
    return { at: [c[0] + n[0] * 4, c[1] + n[1] * 4], look: c };
  }
  const c = buildingCentre(project), b = groundFootprint(project).flat().reduce(boxAdd, emptyBox());
  return { at: [c[0], (boxValid(b) ? b.minY : 0) - 5], look: c };
}

export function unrealScene(project: Project, sun: Sun | null, sunLabel: string): UnrealScene {
  const levels = [...project.levels].sort((a, b) => a.elevation - b.elevation);
  const b = [...groundFootprint(project).flat(), ...roofEdge(project).flat()].reduce(boxAdd, emptyBox());
  const box = boxValid(b) ? b : { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  // With sloped roofs all over, the walls end lower than the storey height says.
  const top = project.roofs?.length ? Math.max(...project.roofs.map(ridgeHeight)) : topOf(project), ground = levels[0].elevation - levels[0].slab;
  const c = buildingCentre(project), half = Math.hypot(box.maxX - box.minX, box.maxY - box.minY) / 2;
  const door = frontDoor(project), face = norm(sub(door.at, door.look));
  // Without a place, afternoon light from over the viewer's left shoulder.
  const s = sun && sun.elevation > 0 ? sun : { azimuth: (Math.atan2(face[0], face[1]) * 180) / Math.PI - project.site.north + 50, elevation: 38 };
  const v = sunVector(s, project.site.north);

  const cameras: UnrealScene['cameras'] = [];
  const side = perp(face), far = half * 2.3 + 4, trees = treeSpots(project);
  /** Outside looking at the house, stepping closer until no tree is in the way. */
  const from = (f: number, g: number): Vec2 => {
    const spot = (k: number): Vec2 => [c[0] + (face[0] * f + side[0] * g) * far * k, c[1] + (face[1] * f + side[1] * g) * far * k];
    for (let k = 1; k > 0.55; k -= 0.05) if (trees.every((t) => projectToSegment(t.at, spot(k), c).d > 3.2)) return spot(k);
    return spot(0.6);
  };
  const mid = (ground + top) / 2;
  cameras.push({ name: 'Front corner', at: toUnreal(from(0.8, 0.6), ground + EYE), look: toUnreal(c, mid), lens: 28 });
  cameras.push({ name: 'Front corner, other side', at: toUnreal(from(0.8, -0.6), ground + EYE), look: toUnreal(c, mid), lens: 28 });
  cameras.push({ name: 'Back corner', at: toUnreal(from(-0.8, 0.6), ground + EYE), look: toUnreal(c, mid), lens: 28 });
  cameras.push({ name: 'From above', at: toUnreal(from(0.9, 0.9), top + half * 1.3), look: toUnreal(c, ground), lens: 35 });
  // Inside the four biggest rooms, from the corner that sees furthest.
  const rooms = levels.flatMap((l) => levelTopology(project, l.id).rooms.map((x) => ({ l, x }))).filter(({ x }) => !/stair|hall/i.test(x.name)).sort((p, q) => q.x.netArea - p.x.netArea).slice(0, 4);
  for (const { l, x } of rooms) {
    const m: Vec2 = [x.net.reduce((a, p) => a + p[0], 0) / x.net.length, x.net.reduce((a, p) => a + p[1], 0) / x.net.length];
    // Not beside a door: they stand open, and would fill the picture.
    const doors = project.openings.flatMap((o) => { const w = o.kind === 'door' ? project.walls.find((q) => q.id === o.wall && q.level === l.id) : undefined; if (!w) return []; const d = norm(sub(w.b, w.a)); return [[w.a[0] + d[0] * o.offset, w.a[1] + d[1] * o.offset] as Vec2]; });
    const corners = [...x.net].sort((p, q) => Math.hypot(q[0] - m[0], q[1] - m[1]) - Math.hypot(p[0] - m[0], p[1] - m[1]));
    const corner = corners.find((p) => doors.every((d) => Math.hypot(d[0] - p[0], d[1] - p[1]) > 1.7)) ?? corners[0];
    const inward = norm(sub(m, corner)), at: Vec2 = [corner[0] + inward[0] * 0.45, corner[1] + inward[1] * 0.45];
    if (!pointInPolygon(at, x.net) || !inRoom(x, at)) continue;
    cameras.push({ name: `${x.name} (${l.name})`, at: toUnreal(at, l.elevation + EYE), look: toUnreal([m[0] + inward[0], m[1] + inward[1]], l.elevation + 1.3), lens: 18 });
  }

  // Standing back from each glass gable, looking out.
  for (const q of project.roofs ?? []) q.glass?.forEach((on, i) => {
    if (!on || q.ends[i] !== 'gable') return;
    const [x0, y0, x1, y1] = q.rect, alongX = q.ridge === 'x', s = i ? -1 : 1;
    const g: Vec2 = alongX ? [i ? x1 : x0, (y0 + y1) / 2] : [(x0 + x1) / 2, i ? y1 : y0];
    const at = [6.5, 5.5, 4.5, 3.5, 2.5].map((d): Vec2 => (alongX ? [g[0] + s * d, g[1]] : [g[0], g[1] + s * d])).find((p) => levels.some((l) => levelTopology(project, l.id).rooms.some((x) => inRoom(x, p))));
    const l = levels[levels.length - 1];
    if (at) cameras.push({ name: `Out through the glass (${q.name})`, at: toUnreal(at, l.elevation + EYE), look: toUnreal(g, l.elevation + 2), lens: 16 });
  });

  return {
    format: 'atrium-unreal', version: 1, name: project.name, model: 'building.glb',
    // Unreal's Y runs the other way, so the smallest Y is the plan's largest.
    bounds: { min: toUnreal([box.minX, box.maxY], ground), max: toUnreal([box.maxX, box.minY], top) },
    ground: r(ground * 100),
    lot: project.site.boundary.map((p) => toUnreal(p, ground)),
    features: (project.site.features ?? []).filter((f) => f.kind !== 'point' && !(f.kind === 'area' && (WOODS.test(f.name) || PAVING.test(f.name)))).map((f) => ({ name: f.name, closed: f.kind === 'area', water: WATER.test(f.name), points: f.points.map((p) => toUnreal(p, ground)) })),
    sun: { towards: [r(v[0]), r(v[2]), r(v[1])], azimuth: r(s.azimuth), elevation: r(s.elevation), label: sun && sun.elevation > 0 ? sunLabel : 'No date and place set: pleasant afternoon light' },
    finish: { pattern: project.finish?.pattern ?? 'plain', colours: materialColours(project) },
    start: { at: toUnreal(door.at, ground + 1), look: toUnreal(door.look, ground + 1) },
    cameras,
  };
}

const UPROJECT = {
  FileVersion: 3,
  EngineAssociation: '5.9',
  Category: '',
  Description: 'Made by Atrium',
  Plugins: ['PythonScriptPlugin', 'EditorScriptingUtilities', 'Interchange', 'InterchangeEditor'].map((Name) => ({ Name, Enabled: true })),
};

const ENGINE_INI = `[/Script/EngineSettings.GameMapsSettings]
EditorStartupMap=/Game/Atrium/House.House
GameDefaultMap=/Game/Atrium/House.House

[/Script/Engine.RendererSettings]
r.DynamicGlobalIlluminationMethod=1
r.ReflectionMethod=1
r.Shadow.Virtual.Enable=1
r.GenerateMeshDistanceFields=True
r.DefaultFeature.AutoExposure.ExtendDefaultLuminanceRange=True
`;

const readme = (s: UnrealScene) => `${s.name}, for Unreal Engine
Made by Atrium

1. Unzip this folder somewhere with a few GB free.
2. Double-click AtriumHouse.uproject. It needs Unreal Engine 5.9. If you have
   5.8 or a newer one, Unreal offers to use that instead.
3. The first time is slow: Unreal prepares its shaders, then the house builds
   itself on its lot. After that it opens quickly.
4. Press Play (Alt+P) to go in. W A S D moves, the mouse looks, Esc stops.
   The cameras are in the Outliner under Atrium > Cameras.

Sun: ${s.sun.label}

Changed the house in Atrium? Export again and unzip over this folder. The next
time you open the project it rebuilds the house, and keeps anything you added
yourself, such as furniture or trees.

The outside doors look shut, but you can walk through them.

The colours and materials are in Content/Atrium/Materials. Change one there
(brick instead of siding, say) and it stays when you export the house again.

Not included yet: stairs and the slope of the ground.
A planning aid, not a construction document or a legal survey.
`;

/** Every file of a ready-to-open Unreal project, as path to bytes. */
export function unrealProjectFiles(scene: UnrealScene, glb: Uint8Array, scripts: { importer: string; init: string; license: string }): Record<string, Uint8Array> {
  const t = (s: string) => new TextEncoder().encode(s);
  return {
    'AtriumHouse.uproject': t(JSON.stringify(UPROJECT, null, 2)),
    'Config/DefaultEngine.ini': t(ENGINE_INI),
    'Content/Python/init_unreal.py': t(scripts.init),
    'Content/Python/atrium_import.py': t(scripts.importer),
    'Content/Python/LICENSE.txt': t(scripts.license),
    'Atrium/scene.json': t(JSON.stringify(scene, null, 1)),
    'Atrium/building.glb': glb,
    'READ ME FIRST.txt': t(readme(scene).replace(/\n/g, '\r\n')),
  };
}
