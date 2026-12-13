// DXF R12 (AC1009) writer. R12 is the most widely readable DXF flavour: AutoCAD,
// BricsCAD, Revit, Archicad, Vectorworks, SketchUp, QCAD and LibreCAD all open it.
// Fills are left to the CAD side (R12 has no HATCH); every element sits on an
// AIA-style layer so it can be restyled in one click.
import { bounds, LAYERS, type Drawing, type Prim } from '../drawing/types';
import { boxValid } from '../model/geometry';

export type DxfUnits = 'mm' | 'm';

class Writer {
  out: string[] = [];
  g(code: number, value: string | number) {
    this.out.push(String(code), typeof value === 'number' ? fmt(value) : value);
  }
}
const fmt = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : (Math.round(v * 1e6) / 1e6).toString());

const LTYPES: Record<string, { desc: string; pattern: number[] }> = {
  DASHED: { desc: 'Dashed __ __ __', pattern: [3, -2] },
  DASHDOT: { desc: 'Dash dot __ . __ .', pattern: [6, -1.5, 0, -1.5] },
  DOT: { desc: 'Dotted . . . .', pattern: [0, -1.5] },
};
const DASH_TO_LTYPE = { dash: 'DASHED', dashdot: 'DASHDOT', dot: 'DOT' } as const;

export interface DxfPlacement { drawing: Drawing; offset: [number, number] }

/** Writes one or more drawings into a single DXF, each translated by its offset (drawing units, metres). */
export function toDxf(items: DxfPlacement[], units: DxfUnits = 'mm', printScale = 100): string {
  const k = units === 'mm' ? 1000 : 1;
  // Linetype patterns are in paper mm; scale them to model units at the print scale.
  const ltScale = (printScale / 1000) * k;
  const w = new Writer();
  const layers = new Set<string>(['0']);
  for (const it of items) for (const p of it.drawing.prims) layers.add(p.layer);

  w.g(0, 'SECTION'); w.g(2, 'HEADER');
  w.g(9, '$ACADVER'); w.g(1, 'AC1009');
  w.g(9, '$LTSCALE'); w.g(40, 1);
  const all = items.map((i) => ({ b: bounds(i.drawing), o: i.offset })).filter((x) => boxValid(x.b));
  if (all.length) {
    w.g(9, '$EXTMIN'); w.g(10, Math.min(...all.map((x) => x.b.minX + x.o[0])) * k); w.g(20, Math.min(...all.map((x) => x.b.minY + x.o[1])) * k); w.g(30, 0);
    w.g(9, '$EXTMAX'); w.g(10, Math.max(...all.map((x) => x.b.maxX + x.o[0])) * k); w.g(20, Math.max(...all.map((x) => x.b.maxY + x.o[1])) * k); w.g(30, 0);
  }
  w.g(0, 'ENDSEC');

  w.g(0, 'SECTION'); w.g(2, 'TABLES');
  w.g(0, 'TABLE'); w.g(2, 'LTYPE'); w.g(70, Object.keys(LTYPES).length + 1);
  w.g(0, 'LTYPE'); w.g(2, 'CONTINUOUS'); w.g(70, 0); w.g(3, 'Solid line'); w.g(72, 65); w.g(73, 0); w.g(40, 0);
  for (const [name, lt] of Object.entries(LTYPES)) {
    const pat = lt.pattern.map((v) => v * ltScale);
    w.g(0, 'LTYPE'); w.g(2, name); w.g(70, 0); w.g(3, lt.desc); w.g(72, 65); w.g(73, pat.length);
    w.g(40, pat.reduce((s, v) => s + Math.abs(v), 0));
    for (const v of pat) w.g(49, v);
  }
  w.g(0, 'ENDTAB');
  w.g(0, 'TABLE'); w.g(2, 'LAYER'); w.g(70, layers.size);
  for (const name of layers) {
    w.g(0, 'LAYER'); w.g(2, name); w.g(70, 0); w.g(62, LAYERS[name]?.color ?? 7); w.g(6, 'CONTINUOUS');
  }
  w.g(0, 'ENDTAB');
  w.g(0, 'TABLE'); w.g(2, 'STYLE'); w.g(70, 1);
  w.g(0, 'STYLE'); w.g(2, 'STANDARD'); w.g(70, 0); w.g(40, 0); w.g(41, 1); w.g(50, 0); w.g(71, 0); w.g(42, 2.5); w.g(3, 'txt'); w.g(4, '');
  w.g(0, 'ENDTAB');
  w.g(0, 'ENDSEC');

  w.g(0, 'SECTION'); w.g(2, 'ENTITIES');
  for (const { drawing, offset } of items) {
    const X = (x: number) => (x + offset[0]) * k, Y = (y: number) => (y + offset[1]) * k;
    for (const p of drawing.prims) writePrim(w, p, X, Y, k);
  }
  w.g(0, 'ENDSEC');
  w.g(0, 'EOF');
  return w.out.join('\r\n') + '\r\n';
}

function writePrim(w: Writer, p: Prim, X: (x: number) => number, Y: (y: number) => number, k: number) {
  if (p.kind === 'text') {
    const t = p.text.replace(/²/g, '%%178').replace(/[–−]/g, '-');
    w.g(0, 'TEXT'); w.g(8, p.layer);
    w.g(10, X(p.p[0])); w.g(20, Y(p.p[1])); w.g(30, 0);
    w.g(40, p.size * k); w.g(1, t);
    if (p.rotate) w.g(50, p.rotate);
    const h = p.anchor === 'start' ? 0 : p.anchor === 'middle' ? 1 : 2;
    if (h) { w.g(72, h); w.g(11, X(p.p[0])); w.g(21, Y(p.p[1])); w.g(31, 0); }
    return;
  }
  const lt = p.dash ? DASH_TO_LTYPE[p.dash] : undefined;
  for (const ring of p.rings) {
    if (ring.length < 2) continue;
    if (ring.length === 2 && !p.closed) {
      w.g(0, 'LINE'); w.g(8, p.layer); if (lt) w.g(6, lt);
      w.g(10, X(ring[0][0])); w.g(20, Y(ring[0][1])); w.g(30, 0);
      w.g(11, X(ring[1][0])); w.g(21, Y(ring[1][1])); w.g(31, 0);
      continue;
    }
    w.g(0, 'POLYLINE'); w.g(8, p.layer); if (lt) w.g(6, lt);
    w.g(66, 1); w.g(10, 0); w.g(20, 0); w.g(30, 0); w.g(70, p.closed ? 1 : 0);
    for (const v of ring) { w.g(0, 'VERTEX'); w.g(8, p.layer); w.g(10, X(v[0])); w.g(20, Y(v[1])); w.g(30, 0); }
    w.g(0, 'SEQEND'); w.g(8, p.layer);
  }
}
