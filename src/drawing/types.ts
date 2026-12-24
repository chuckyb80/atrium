// A small, renderer-neutral vector drawing format. Every 2D view (plan, section,
// elevation, site) is derived into this, and every 2D output (screen SVG, DXF,
// PDF sheets) is rendered from it, so what you see is exactly what you export.
import { boxAdd, emptyBox, type Box } from '../model/geometry';
import type { Vec2 } from '../model/types';

/** Pen weights in millimetres on paper, following common ISO 128 practice. */
export const PEN = { cut: 0.5, heavy: 0.35, medium: 0.25, thin: 0.18, hair: 0.1 } as const;
export type Weight = keyof typeof PEN;

export type Fill = 'poche' | 'slab' | 'glass' | 'ground' | 'tile' | 'wood' | 'white' | 'footprint' | 'site';

export interface PolyPrim {
  kind: 'poly';
  /** First ring is the outline, later rings are holes (for filled shapes). */
  rings: Vec2[][];
  closed: boolean;
  fill?: Fill;
  stroke?: Weight;
  dash?: 'dash' | 'dashdot' | 'dot';
  layer: string;
}

export interface TextPrim {
  kind: 'text';
  p: Vec2;
  text: string;
  /** Cap height in drawing units (metres). */
  size: number;
  anchor: 'start' | 'middle' | 'end';
  weight?: 'normal' | 'bold';
  /** Rotation in degrees counter-clockwise. */
  rotate?: number;
  layer: string;
}

export type Prim = PolyPrim | TextPrim;

export interface Drawing {
  id: string;
  title: string;
  /** Suggested print scale denominator (100 => 1:100). */
  scale: number;
  prims: Prim[];
}

export const LAYERS: Record<string, { color: number; label: string }> = {
  'A-WALL': { color: 7, label: 'Walls (cut)' },
  'A-SLAB': { color: 7, label: 'Slabs (cut)' },
  'A-ROOF': { color: 6, label: 'Roof' },
  'A-DOOR': { color: 3, label: 'Doors' },
  'A-GLAZ': { color: 4, label: 'Windows / glazing' },
  'A-FLOR': { color: 8, label: 'Floor finishes' },
  'A-STAIR': { color: 6, label: 'Stairs' },
  'A-ELEV': { color: 7, label: 'Elevation outlines' },
  'A-BEYOND': { color: 8, label: 'Beyond (projected)' },
  'A-ANNO': { color: 2, label: 'Room names and areas' },
  'A-DIMS': { color: 1, label: 'Dimensions' },
  'A-LEVEL': { color: 5, label: 'Level markers' },
  'C-PROP': { color: 1, label: 'Site boundary' },
  'C-TOPO': { color: 8, label: 'Ground' },
  'C-SITE': { color: 4, label: 'Brooks, buffers and other site features' },
};

export function bounds(d: Drawing): Box {
  const b = emptyBox();
  for (const p of d.prims) {
    if (p.kind === 'poly') for (const r of p.rings) for (const v of r) boxAdd(b, v);
    else {
      // Letters are drawn at 1.35 x cap height and average a little over half that wide.
      const w = p.text.length * p.size * 0.74;
      const x0 = p.anchor === 'start' ? p.p[0] : p.anchor === 'end' ? p.p[0] - w : p.p[0] - w / 2;
      boxAdd(b, [x0, p.p[1] - p.size * 0.3]);
      boxAdd(b, [x0 + w, p.p[1] + p.size]);
    }
  }
  return b;
}

export const line = (a: Vec2, b: Vec2, layer: string, stroke: Weight = 'thin', dash?: PolyPrim['dash']): PolyPrim => ({ kind: 'poly', rings: [[a, b]], closed: false, stroke, layer, dash });
export const poly = (pts: Vec2[], layer: string, opts: Partial<PolyPrim> = {}): PolyPrim => ({ kind: 'poly', rings: [pts], closed: true, layer, stroke: 'thin', ...opts });
export const text = (p: Vec2, s: string, layer: string, size = 0.22, anchor: TextPrim['anchor'] = 'middle', extra: Partial<TextPrim> = {}): TextPrim => ({ kind: 'text', p, text: s, size, anchor, layer, ...extra });

/** Polyline approximation of an arc, angles in radians, counter-clockwise from a0 to a1. */
export function arcPts(c: Vec2, r: number, a0: number, a1: number, seg = 16): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i <= seg; i++) {
    const a = a0 + ((a1 - a0) * i) / seg;
    out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
  }
  return out;
}

export const fmt = (m: number, dp = 2) => m.toFixed(dp);
export const fmtLevel = (z: number) => `${z >= 0 ? '+' : '−'}${Math.abs(z).toFixed(2)}`;
