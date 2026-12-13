import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as WebIFC from 'web-ifc';
import { parseBrief } from '../generate/brief';
import { generateProject } from '../generate/layout';
import { planDrawing } from '../drawing/plan';
import { elevationDrawing } from '../drawing/projection';
import { toDxf } from './dxf';
import { ifcGuid, toIfc } from './ifc';

const project = generateProject(parseBrief('Three bedroom two storey family house'), 'test');

describe('IFC export', () => {
  it('produces stable, unique 22-character GlobalIds', () => {
    expect(ifcGuid('a')).toBe(ifcGuid('a'));
    expect(ifcGuid('a')).not.toBe(ifcGuid('b'));
    expect(ifcGuid('a')).toMatch(/^[0-3][0-9A-Za-z_$]{21}$/);
  });

  it('is parsed by web-ifc with the expected element counts and geometry', async () => {
    const ifc = toIfc(project, { timestamp: '2026-01-01T00:00:00' });
    const api = new WebIFC.IfcAPI();
    await api.Init();
    const model = api.OpenModel(new TextEncoder().encode(ifc));
    const count = (t: number) => api.GetLineIDsWithType(model, t).size();
    expect(count(WebIFC.IFCBUILDINGSTOREY)).toBe(project.levels.length);
    expect(count(WebIFC.IFCWALL)).toBe(project.walls.length);
    expect(count(WebIFC.IFCDOOR)).toBe(project.openings.filter((o) => o.kind === 'door').length);
    expect(count(WebIFC.IFCWINDOW)).toBe(project.openings.filter((o) => o.kind === 'window').length);
    expect(count(WebIFC.IFCOPENINGELEMENT)).toBe(project.openings.length);
    expect(count(WebIFC.IFCSPACE)).toBe(project.rooms.length);
    expect(count(WebIFC.IFCSLAB)).toBe(project.levels.length + 1);
    // Every wall must produce real triangulated geometry (with openings subtracted).
    let meshes = 0;
    api.StreamAllMeshes(model, (m) => { if (m.geometries.size() > 0) meshes++; });
    expect(meshes).toBeGreaterThanOrEqual(project.walls.length + project.levels.length);
    api.CloseModel(model);
  });
});

describe('DXF export', () => {
  const dxf = toDxf([{ drawing: planDrawing(project, project.levels[0].id), offset: [0, 0] }, { drawing: elevationDrawing(project, 'south'), offset: [30, 0] }]);
  it('has the R12 structure', () => {
    expect(dxf.startsWith('0\r\nSECTION\r\n2\r\nHEADER')).toBe(true);
    expect(dxf.trimEnd().endsWith('EOF')).toBe(true);
    expect(dxf).toContain('A-WALL');
  });
  it('passes an ezdxf audit (if Python + ezdxf are available)', () => {
    let hasEzdxf = true;
    try { execFileSync('python', ['-c', 'import ezdxf'], { stdio: 'ignore' }); } catch { hasEzdxf = false; }
    if (!hasEzdxf) return;
    const dir = mkdtempSync(join(tmpdir(), 'atrium-'));
    const f = join(dir, 'plan.dxf');
    writeFileSync(f, dxf);
    const out = execFileSync('python', ['-c', `
import sys, ezdxf
doc = ezdxf.readfile(sys.argv[1])
auditor = doc.audit()
msp = doc.modelspace()
print(len(auditor.errors), len(msp), doc.dxfversion)
`, f]).toString().trim().split(' ');
    expect(Number(out[0])).toBe(0);
    expect(Number(out[1])).toBeGreaterThan(50);
    expect(out[2]).toBe('AC1009');
  }, 60_000);
});
