import { zipSync } from 'fflate';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import importer from '../../integrations/unreal/atrium_import.py?raw';
import init from '../../integrations/unreal/init_unreal.py?raw';
import license from '../../integrations/unreal/LICENSE?raw';
import { unrealProjectFiles, unrealScene } from '../export/unreal';
import type { Project } from '../model/types';
import { clock } from '../site/sun';
import { buildModel } from '../three/build';
import { safeName } from './download';
import type { State } from './store';
import { studySun } from './SunPanel';

/** The Unreal project for this house as a zip, with the sun as set in the sun study. */
export async function unrealZip(project: Project, sun: State['sun']): Promise<Uint8Array> {
  const model = buildModel(project, { openDoors: true, woods: true });
  // Outline strokes are for Atrium's own view; Unreal has no use for them.
  const lines: THREE.Object3D[] = [];
  model.traverse((o) => { if ((o as THREE.LineSegments).isLineSegments) lines.push(o); });
  lines.forEach((l) => l.removeFromParent());
  const glb = (await new GLTFExporter().parseAsync(model, { binary: true })) as ArrayBuffer;
  // The date and place count even when the sun study panel is closed.
  const at = studySun(project, { ...sun, on: true });
  const files = unrealProjectFiles(unrealScene(project, at, `${sun.day} at ${clock(sun.minutes)}`), new Uint8Array(glb), { importer, init, license });
  const folder = `${safeName(project.name)}-unreal`;
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [`${folder}/${k}`, v])), { level: 6 });
}
