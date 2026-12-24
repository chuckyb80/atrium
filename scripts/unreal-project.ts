// Writes a ready-to-open Unreal project without a browser:
//   npx tsx scripts/unreal-project.ts <out folder> [project.atrium.json] [YYYY-MM-DD] [minutes after midnight] [time zone]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { unrealProjectFiles, unrealScene } from '../src/export/unreal';
import { parseBrief } from '../src/generate/brief';
import { generateProject } from '../src/generate/layout';
import type { Project } from '../src/model/types';
import { clock, clockToDate, sunPosition } from '../src/site/sun';
import { buildModel } from '../src/three/build';

// The exporter was written for browsers; this is the only piece of one it needs.
(globalThis as { FileReader?: unknown }).FileReader ??= class {
  result: ArrayBuffer | null = null;
  onloadend: (() => void) | null = null;
  readAsArrayBuffer(b: Blob) { void b.arrayBuffer().then((r) => { this.result = r; this.onloadend?.(); }); }
};

const [out, file, day = '2026-06-21', minutes = '960', zone] = process.argv.slice(2);
if (!out) { console.error('Give a folder to write to.'); process.exit(1); }
const brief = 'Three bedroom two storey family house with a study';
const project: Project = file ? JSON.parse(readFileSync(file, 'utf8')) : generateProject(parseBrief(brief), brief);
const { latitude, longitude, timeZone } = project.site;
const sun = latitude !== undefined && longitude !== undefined ? sunPosition(clockToDate(day, Number(minutes), zone ?? timeZone ?? 'UTC'), latitude, longitude) : null;

const model = buildModel(project, { openDoors: true, woods: true });
const lines: THREE.Object3D[] = [];
model.traverse((o) => { if ((o as THREE.LineSegments).isLineSegments) lines.push(o); });
lines.forEach((l) => l.removeFromParent());
const glb = (await new GLTFExporter().parseAsync(model, { binary: true })) as ArrayBuffer;
const read = (f: string) => readFileSync(new URL(`../integrations/unreal/${f}`, import.meta.url), 'utf8');
const files = unrealProjectFiles(unrealScene(project, sun, `${day} at ${clock(Number(minutes))}`), new Uint8Array(glb), { importer: read('atrium_import.py'), init: read('init_unreal.py'), license: read('LICENSE') });
for (const [name, data] of Object.entries(files)) {
  const to = join(out, name);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, data);
}
console.log(`${Object.keys(files).length} files in ${out}, model ${(glb.byteLength / 1024).toFixed(0)} KB, sun ${sun ? `${sun.azimuth.toFixed(1)}° / ${sun.elevation.toFixed(1)}°` : 'default'}`);
