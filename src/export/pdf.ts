// Drawing-set PDF: A3 landscape sheets at a true, standard scale with a title
// block, pen weights in real millimetres and a shared scale per sheet.
import { jsPDF } from 'jspdf';
import { boxValid } from '../model/geometry';
import { bounds, PEN, type Drawing, type Fill } from '../drawing/types';

export interface Sheet { number: string; title: string; drawings: Drawing[] }

const A3 = { w: 420, h: 297 };
const MARGIN = 10;
const TITLE_H = 28;
const SCALES = [20, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000];
const FILL_RGB: Record<Fill, [number, number, number]> = {
  poche: [35, 35, 35], slab: [35, 35, 35], glass: [207, 227, 238], ground: [214, 214, 208], tile: [246, 246, 243],
  wood: [250, 246, 238], white: [255, 255, 255], footprint: [154, 154, 150], site: [238, 243, 234],
};
const clean = (s: string) => s.replace(/[–−]/g, '-').replace(/·/g, '|');

export function sheetsPdf(projectName: string, sheets: Sheet[], opts: { author?: string; date?: string } = {}): jsPDF {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3', compress: true });
  doc.setProperties({ title: projectName, creator: 'Atrium', subject: 'Drawing set' });
  sheets.forEach((sheet, si) => {
    if (si > 0) doc.addPage('a3', 'landscape');
    drawSheet(doc, projectName, sheet, si, sheets.length, opts);
  });
  return doc;
}

/** Grid and shared scale that best fit a sheet's drawings on A3. */
export function sheetLayout(drawings: Drawing[]) {
  const areaW = A3.w - 2 * MARGIN, areaH = A3.h - 2 * MARGIN - TITLE_H;
  const ds = drawings.filter((d) => boxValid(bounds(d)));
  const n = Math.max(1, ds.length);
  // Grid that best fits the drawings' combined aspect ratio.
  let best = { cols: 1, rows: n, scale: SCALES.at(-1)! };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cw = areaW / cols - 8, ch = areaH / rows - 14;
    const needed = Math.max(...ds.map((d) => {
      const b = bounds(d);
      return Math.max(((b.maxX - b.minX) * 1000) / cw, ((b.maxY - b.minY) * 1000) / ch);
    }), 1);
    const scale = SCALES.find((s) => s >= needed) ?? SCALES.at(-1)!;
    if (scale < best.scale || (scale === best.scale && cols * rows < best.cols * best.rows)) best = { cols, rows, scale };
  }
  return { ...best, ds, areaW, areaH };
}

function drawSheet(doc: jsPDF, projectName: string, sheet: Sheet, index: number, total: number, opts: { author?: string; date?: string }) {
  const { cols, rows, scale, ds, areaW, areaH } = sheetLayout(sheet.drawings);
  const cw = areaW / cols, ch = areaH / rows;

  doc.setDrawColor(20, 20, 20);
  doc.setLineWidth(0.5);
  doc.rect(MARGIN / 2, MARGIN / 2, A3.w - MARGIN, A3.h - MARGIN);

  ds.forEach((d, i) => {
    const b = bounds(d);
    const col = i % cols, row = Math.floor(i / cols);
    const k = 1000 / scale;
    const wmm = (b.maxX - b.minX) * k, hmm = (b.maxY - b.minY) * k;
    const ox = MARGIN + col * cw + (cw - wmm) / 2;
    const oy = MARGIN + row * ch + (ch - 12 - hmm) / 2;
    const X = (x: number) => ox + (x - b.minX) * k;
    const Y = (y: number) => oy + (b.maxY - y) * k;
    for (const p of d.prims) {
      if (p.kind === 'text') {
        const capMm = p.size * k;
        doc.setFont('helvetica', p.weight === 'bold' ? 'bold' : 'normal');
        doc.setFontSize((capMm / 0.3528) * 1.35);
        doc.setTextColor(20, 20, 20);
        doc.text(clean(p.text), X(p.p[0]), Y(p.p[1]), { align: p.anchor === 'start' ? 'left' : p.anchor === 'end' ? 'right' : 'center', angle: p.rotate ?? 0, baseline: 'alphabetic' });
        continue;
      }
      const ops: { op: string; c: number[] }[] = [];
      for (const ring of p.rings) {
        ring.forEach((v, j) => ops.push({ op: j === 0 ? 'm' : 'l', c: [X(v[0]), Y(v[1])] }));
        if (p.closed) ops.push({ op: 'h', c: [] });
      }
      const fill = p.closed && p.fill ? FILL_RGB[p.fill] : undefined;
      if (fill) doc.setFillColor(...fill);
      if (p.stroke) {
        doc.setLineWidth(PEN[p.stroke]);
        doc.setLineDashPattern(p.dash === 'dash' ? [3, 2] : p.dash === 'dashdot' ? [6, 1.5, 1, 1.5] : p.dash === 'dot' ? [0.8, 1.2] : [], 0);
      }
      doc.path(ops);
      if (fill && p.stroke) doc.fillStrokeEvenOdd();
      else if (fill) doc.fillEvenOdd();
      else if (p.stroke) doc.stroke();
      else doc.discardPath();
    }
    doc.setLineDashPattern([], 0);
    // Drawing title with its scale, underlined, in the architectural convention.
    const tx = MARGIN + col * cw + 6, ty = MARGIN + row * ch + ch - 5;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(20, 20, 20);
    doc.text(clean(d.title), tx, ty);
    const tw = doc.getTextWidth(clean(d.title));
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
    doc.text(`1:${scale}`, tx + tw + 3, ty);
    doc.setLineWidth(0.35); doc.line(tx, ty + 1.2, tx + tw, ty + 1.2);
  });

  // Title block.
  const tbY = A3.h - MARGIN - TITLE_H + 4;
  doc.setLineWidth(0.35);
  doc.line(MARGIN / 2, tbY, A3.w - MARGIN / 2, tbY);
  const cells: [string, string, number][] = [
    ['Project', projectName, 120],
    ['Drawing', `${sheet.number}  ${sheet.title}`, 110],
    ['Scale (A3)', `1:${scale}`, 40],
    ['Date', opts.date ?? new Date().toISOString().slice(0, 10), 40],
    ['Drawn by', opts.author ?? '', 45],
    ['Sheet', `${index + 1} of ${total}`, 25],
  ];
  let x = MARGIN / 2;
  for (const [label, value, w] of cells) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(110, 110, 110);
    doc.text(label.toUpperCase(), x + 3, tbY + 6);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(label === 'Project' ? 14 : 11); doc.setTextColor(20, 20, 20);
    doc.text(clean(value), x + 3, tbY + 15, { maxWidth: w - 6 });
    x += w;
    doc.line(x, tbY, x, A3.h - MARGIN / 2);
  }
  doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5); doc.setTextColor(120, 120, 120);
  doc.text('Made with Atrium (open source). Check all dimensions on site; not for construction unless issued as such.', x + 3, tbY + 6, { maxWidth: A3.w - MARGIN / 2 - x - 6 });
}
