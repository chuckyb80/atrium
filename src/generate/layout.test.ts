import { describe, expect, it } from 'vitest';
import { parseBrief } from './brief';
import { generateProject } from './layout';
import { levelTopology } from '../model/topology';
import { validate } from '../model/validate';

const PROMPTS = [
  'Three bedroom two storey family house with a study',
  'Single storey 2 bed cabin',
  'Four-storey mixed use building with flexible office and residential spaces',
  'Small office, 2 floors, 300 m2',
  'Five bedroom 3 bath house with garage, 12 x 10 m',
  'Studio apartment one storey',
];

describe('generator', () => {
  for (const prompt of PROMPTS) {
    it(`builds a valid, connected model: "${prompt}"`, () => {
      const brief = parseBrief(prompt);
      const p = generateProject(brief, prompt);
      expect(p.levels.length).toBe(brief.levels.length);
      const issues = validate(p);
      expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
      expect(issues.filter((i) => /reached/.test(i.message))).toEqual([]);
      for (const [i, lvl] of p.levels.entries()) {
        const topo = levelTopology(p, lvl.id);
        // Every programmed room (plus corridor/stair) is detected as a closed face with a tag.
        const tags = p.rooms.filter((r) => r.level === lvl.id);
        expect(topo.rooms.length).toBe(tags.length);
        expect(topo.rooms.every((r) => r.tag)).toBe(true);
        expect(topo.rooms.every((r) => r.netArea > 1)).toBe(true);
        // Stacked: same footprint on every level.
        expect(topo.exterior.size).toBeGreaterThan(3);
        if (i === 0) expect(p.openings.some((o) => o.kind === 'door')).toBe(true);
      }
    });
  }

  it('parses counts and footprints from the prompt', () => {
    const b = parseBrief('Five bedroom 3 bath house with garage, 12 x 10 m, two storeys');
    expect(b.levels).toHaveLength(2);
    expect(b.footprint).toEqual({ width: 12, depth: 10 });
    const rooms = b.levels.flatMap((l) => l.rooms);
    expect(rooms.filter((r) => r.use === 'sleeping')).toHaveLength(5);
    expect(rooms.filter((r) => /bath|en-suite/i.test(r.name))).toHaveLength(3);
    expect(rooms.some((r) => r.name === 'Garage')).toBe(true);
  });
});
