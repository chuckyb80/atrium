import { boxValid } from '../model/geometry';
import { bounds, PEN, type Drawing, type Fill, type Prim } from './types';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = (v: number) => (Math.round(v * 1000) / 1000).toString();

export interface SvgOptions {
  /** 'screen': hairline-stable strokes in CSS px. 'paper': stroke widths in metres for the given scale. */
  mode: 'screen' | 'paper';
  scale?: number;
  /** Blank edge in metres; 10 mm on paper by default. */
  margin?: number;
  /** Highlight prims by layer (e.g. hide floor finishes). */
  hiddenLayers?: Set<string>;
  idPrefix?: string;
}

const FILL_COLOR: Record<Fill, string> = {
  poche: '#232323', slab: '#232323', glass: '#cfe3ee', ground: 'url(#ground)', tile: 'url(#tile)', wood: 'url(#wood)',
  white: '#ffffff', footprint: '#9a9a96', site: '#eef3ea',
};

export function svgDefs(prefix = '') {
  return `<defs>
<pattern id="${prefix}tile" patternUnits="userSpaceOnUse" width="0.3" height="0.3"><rect width="0.3" height="0.3" fill="#fbfbfa"/><path d="M0 0H0.3M0 0V0.3" stroke="#d9d9d4" stroke-width="0.01"/></pattern>
<pattern id="${prefix}wood" patternUnits="userSpaceOnUse" width="1.2" height="0.18"><rect width="1.2" height="0.18" fill="#fbf8f2"/><path d="M0 0H1.2" stroke="#e6dccb" stroke-width="0.008"/><path d="M0.6 0V0.18" stroke="#efe7da" stroke-width="0.006"/></pattern>
<pattern id="${prefix}ground" patternUnits="userSpaceOnUse" width="0.25" height="0.25" patternTransform="rotate(45)"><path d="M0 0V0.25" stroke="#8b8b86" stroke-width="0.015"/></pattern>
</defs>`;
}

function strokeAttrs(p: Prim, o: SvgOptions): string {
  if (p.kind !== 'poly' || !p.stroke) return 'stroke="none"';
  const mm = PEN[p.stroke];
  const scale = o.scale ?? 100;
  const w = o.mode === 'screen' ? Math.max(0.6, mm * 4) : (mm * scale) / 1000;
  const unit = o.mode === 'screen' ? 1 : scale / 1000;
  const dash = p.dash === 'dash' ? `stroke-dasharray="${n(3 * unit)} ${n(2 * unit)}"` : p.dash === 'dashdot' ? `stroke-dasharray="${n(6 * unit)} ${n(1.5 * unit)} ${n(1 * unit)} ${n(1.5 * unit)}"` : p.dash === 'dot' ? `stroke-dasharray="${n(0.8 * unit)} ${n(1.2 * unit)}"` : '';
  const ve = o.mode === 'screen' ? 'vector-effect="non-scaling-stroke"' : '';
  return `stroke="#141414" stroke-width="${n(w)}" stroke-linejoin="miter" stroke-linecap="butt" ${dash} ${ve}`;
}

export function primToSvg(p: Prim, o: SvgOptions): string {
  if (o.hiddenLayers?.has(p.layer)) return '';
  if (p.kind === 'text') {
    const rot = p.rotate ? ` transform="rotate(${-p.rotate} ${n(p.p[0])} ${n(-p.p[1])})"` : '';
    return `<text x="${n(p.p[0])}" y="${n(-p.p[1])}" font-size="${n(p.size * 1.35)}" text-anchor="${p.anchor}" font-weight="${p.weight === 'bold' ? 600 : 400}" data-layer="${p.layer}"${rot}>${esc(p.text)}</text>`;
  }
  const d = p.rings.map((r) => 'M' + r.map((v) => `${n(v[0])} ${n(-v[1])}`).join('L') + (p.closed ? 'Z' : '')).join('');
  const fill = p.fill && p.closed ? FILL_COLOR[p.fill].replace('url(#', `url(#${o.idPrefix ?? ''}`) : 'none';
  return `<path d="${d}" fill="${fill}" fill-rule="evenodd" ${strokeAttrs(p, o)} data-layer="${p.layer}"/>`;
}

export function drawingToSvg(d: Drawing, o: SvgOptions = { mode: 'paper' }): string {
  const b = bounds(d);
  const scale = o.scale ?? d.scale;
  const m = o.margin ?? scale / 100; // 10 mm on paper
  const vb = boxValid(b) ? [b.minX - m, -b.maxY - m, b.maxX - b.minX + 2 * m, b.maxY - b.minY + 2 * m] : [0, 0, 10, 10];
  const size = o.mode === 'paper' ? ` width="${n((vb[2] * 1000) / scale)}mm" height="${n((vb[3] * 1000) / scale)}mm"` : '';
  const body = d.prims.map((p) => primToSvg(p, { ...o, scale })).join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.map(n).join(' ')}"${size} font-family="Inter, 'Helvetica Neue', Arial, sans-serif" fill="#141414">
<title>${esc(d.title)}</title>
${svgDefs(o.idPrefix)}
<rect x="${n(vb[0])}" y="${n(vb[1])}" width="${n(vb[2])}" height="${n(vb[3])}" fill="#ffffff"/>
${body}
</svg>`;
}
