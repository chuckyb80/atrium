// Prints target vs achieved net area per room, to tune the generator.
import { parseBrief } from '../src/generate/brief';
import { generateProject } from '../src/generate/layout';
import { levelTopology } from '../src/model/topology';
const prompts = process.argv.slice(2).length ? process.argv.slice(2) : ['Three bedroom two storey family house with a study', 'Single storey 2 bed cabin', 'Four-storey mixed use building with flexible office and residential spaces', 'Five bedroom 3 bath house with garage, 12 x 10 m'];
const errs: number[] = [];
for (const prompt of prompts) {
  const b = parseBrief(prompt); const p = generateProject(b, prompt);
  console.log(`\n## ${prompt}`);
  p.levels.forEach((l, i) => {
    const rooms = levelTopology(p, l.id).rooms;
    const line = b.levels[i].rooms.map((t) => {
      const r = rooms.find((x) => x.name === t.name && !(x as any)._used); if (!r) return `${t.name}:MISSING`;
      (r as any)._used = true; const e = r.netArea / t.area - 1; errs.push(Math.abs(e));
      return `${t.name} ${t.area}->${r.netArea.toFixed(1)}`;
    });
    console.log(`  ${l.name}: ${line.join(' | ')}`);
  });
}
errs.sort((a, b) => a - b);
console.log(`\nmedian |err| ${(errs[Math.floor(errs.length / 2)] * 100).toFixed(0)}%  p90 ${(errs[Math.floor(errs.length * 0.9)] * 100).toFixed(0)}%`);
