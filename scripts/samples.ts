// Writes sample drawings for visual review: npx tsx scripts/samples.ts [prompt]
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseBrief } from '../src/generate/brief';
import { generateProject } from '../src/generate/layout';
import { planDrawing } from '../src/drawing/plan';
import { elevationDrawing, sectionDrawing, defaultSections } from '../src/drawing/projection';
import { siteDrawing } from '../src/drawing/site';
import { drawingToSvg } from '../src/drawing/svg';

const prompt = process.argv[2] ?? 'Three bedroom two storey family house with a study';
const p = generateProject(parseBrief(prompt), prompt);
const out = 'samples';
mkdirSync(out, { recursive: true });
const ds = [
  ...p.levels.map((l) => planDrawing(p, l.id)),
  elevationDrawing(p, 'south'), elevationDrawing(p, 'east'),
  ...defaultSections(p).map((c) => sectionDrawing(p, c)),
  siteDrawing(p),
];
for (const d of ds) writeFileSync(`${out}/${d.id}.svg`, drawingToSvg(d, { mode: 'paper' }));
writeFileSync(`${out}/project.json`, JSON.stringify(p, null, 2));
console.log(ds.map((d) => `${d.id} (${d.prims.length} prims)`).join('\n'));

// Drawing-set PDF and model exports.
import { sheetsPdf } from '../src/export/pdf';
import { toIfc } from '../src/export/ifc';
import { toDxf } from '../src/export/dxf';
const pdf = sheetsPdf(p.name, [
  { number: 'A-100', title: 'Plans', drawings: p.levels.map((l) => planDrawing(p, l.id)) },
  { number: 'A-200', title: 'Elevations', drawings: (['south', 'north', 'east', 'west'] as const).map((f) => elevationDrawing(p, f)) },
  { number: 'A-300', title: 'Sections and site', drawings: [...defaultSections(p).map((c) => sectionDrawing(p, c)), siteDrawing(p)] },
], { author: 'Atrium sample' });
writeFileSync(`${out}/drawings.pdf`, Buffer.from(pdf.output('arraybuffer')));
writeFileSync(`${out}/model.ifc`, toIfc(p));
writeFileSync(`${out}/plans.dxf`, toDxf(p.levels.map((l, i) => ({ drawing: planDrawing(p, l.id), offset: [i * 25, 0] as [number, number] }))));
