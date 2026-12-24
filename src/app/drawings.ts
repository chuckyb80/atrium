import { planDrawing, roofPlanDrawing } from '../drawing/plan';
import { defaultSections, elevationDrawing, sectionDrawing, type Facing } from '../drawing/projection';
import { siteDrawing } from '../drawing/site';
import type { Drawing } from '../drawing/types';
import type { Sheet } from '../export/pdf';
import type { Project } from '../model/types';
import type { SectionCut } from '../drawing/projection';

export const FACINGS: Facing[] = ['south', 'east', 'north', 'west'];

export interface DrawingSet { plans: Drawing[]; roof: Drawing | null; elevations: Drawing[]; sections: Drawing[]; site: Drawing; cuts: SectionCut[] }

export function allDrawings(project: Project, cuts?: SectionCut[] | null): DrawingSet {
  const levels = [...project.levels].sort((a, b) => a.elevation - b.elevation);
  const c = cuts && cuts.length ? cuts : defaultSections(project);
  return {
    plans: levels.map((l) => planDrawing(project, l.id)),
    roof: roofPlanDrawing(project),
    elevations: FACINGS.map((f) => elevationDrawing(project, f)),
    sections: c.map((cut) => sectionDrawing(project, cut)),
    site: siteDrawing(project),
    cuts: c,
  };
}

/** Standard architectural sheet numbering: A-1xx plans, A-2xx elevations, A-3xx sections, A-0xx site. */
export function drawingSheets(set: DrawingSet): Sheet[] {
  const sheets: Sheet[] = [{ number: 'A-001', title: 'Site plan', drawings: [set.site] }];
  // Two plans per sheet keeps 1:100 on A3 for most houses.
  for (let i = 0; i < set.plans.length; i += 2) sheets.push({ number: `A-${101 + i / 2}`, title: 'Plans', drawings: set.plans.slice(i, i + 2) });
  if (set.roof) sheets.push({ number: 'A-151', title: 'Roof plan', drawings: [set.roof] });
  sheets.push({ number: 'A-201', title: 'Elevations', drawings: set.elevations });
  if (set.sections.length) sheets.push({ number: 'A-301', title: 'Sections', drawings: set.sections });
  return sheets;
}
