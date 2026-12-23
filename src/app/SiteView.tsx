import { useEffect, useMemo, useRef, useState } from 'react';
import { boxAdd, boxValid, dist, emptyBox, pointInPolygon } from '../model/geometry';
import type { Vec2 } from '../model/types';
import { azOf, azVec, groundToPlan, mod360, planToGround, wind } from '../site/bearings';
import { buildingCentre, faceDistances, groundFootprint, moveHouse, nearestLotLine, setNorth, sideLabels } from '../site/place';
import { WATER } from '../drawing/site';
import { store, useStore } from './store';

interface Viewport { cx: number; cy: number; s: number }
type Drag = { kind: 'pan'; start: Vec2; vp: Viewport } | { kind: 'house'; last: Vec2 } | { kind: 'turn' } | null;

const niceBar = (m: number) => { const p = 10 ** Math.floor(Math.log10(m)); return [5, 2, 1].map((k) => k * p).find((v) => v <= m) ?? p; };

/** The lot from above, north up. The lot stays still; drag the house, or turn it by its handle. */
export function SiteView({ onEdit }: { onEdit: () => void }) {
  const project = useStore((s) => s.project);
  const { site } = project;
  const ref = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [vp, setVp] = useState<Viewport>({ cx: 0, cy: 0, s: 4 });
  const drag = useRef<Drag>(null);

  // Ground coordinates: metres east and north of the lot's first corner, which never moves.
  const anchor = site.boundary[0] ?? ([0, 0] as Vec2);
  const G = (p: Vec2): Vec2 => planToGround([p[0] - anchor[0], p[1] - anchor[1]], site.north);
  const lot = site.boundary.map(G);
  const house = useMemo(() => groundFootprint(project), [project]).map((r) => r.map(G));
  const centre = G(buildingCentre(project));
  const reach = Math.max(6, ...house.flat().map((p) => dist(p, centre)));
  const near = useMemo(() => nearestLotLine(project), [project]);
  const faces = useMemo(() => faceDistances(project), [project]);
  const labels = useMemo(() => sideLabels(site), [site]);
  const heading = mod360(-site.north);
  const px = 1 / vp.s;
  const knob: Vec2 = [centre[0] + azVec(heading)[0] * (reach + 26 * px), centre[1] + azVec(heading)[1] * (reach + 26 * px)];

  useEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  function fit(pts: Vec2[], pad: number) {
    const b = pts.reduce(boxAdd, emptyBox());
    if (!boxValid(b)) return;
    setVp({ cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2, s: Math.min(size.w / (b.maxX - b.minX + pad), size.h / (b.maxY - b.minY + pad)) });
  }
  const fitLot = () => { const b = lot.reduce(boxAdd, emptyBox()); fit([...lot, ...house.flat()], Math.max(8, (b.maxX - b.minX) * 0.15)); };
  const fitHouse = () => fit(house.flat(), 70);
  // Fit again whenever a different lot is put in, but not when the house moves.
  const lotKey = `${project.id}/${lot.length}/${lot.map((p) => Math.round(p[0] + p[1])).join()}`;
  const fitted = useRef('');
  useEffect(() => { if (size.w < 50 || fitted.current === lotKey) return; fitted.current = lotKey; fitLot(); });
  useEffect(() => { window.addEventListener('atrium:fit', fitLot); return () => window.removeEventListener('atrium:fit', fitLot); });

  const vb = { x: vp.cx - size.w / (2 * vp.s), y: -vp.cy - size.h / (2 * vp.s), w: size.w / vp.s, h: size.h / vp.s };
  const at = (e: { clientX: number; clientY: number }): Vec2 => { const r = ref.current!.getBoundingClientRect(); return [vb.x + (e.clientX - r.left) * px, -(vb.y + (e.clientY - r.top) * px)]; };

  function down(e: React.PointerEvent) {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const p = at(e);
    if (e.button === 0 && dist(p, knob) < 14 * px) { store.checkpoint(); drag.current = { kind: 'turn' }; return; }
    // On a big lot the house can be a few pixels wide, so allow some slack.
    if (e.button === 0 && (house.some((h) => pointInPolygon(p, h)) || dist(p, centre) < 12 * px)) { store.checkpoint(); drag.current = { kind: 'house', last: p }; return; }
    drag.current = { kind: 'pan', start: [e.clientX, e.clientY], vp };
  }
  function move(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'pan') { setVp({ ...d.vp, cx: d.vp.cx - (e.clientX - d.start[0]) / d.vp.s, cy: d.vp.cy + (e.clientY - d.start[1]) / d.vp.s }); return; }
    const p = at(e);
    if (d.kind === 'house') {
      const by = groundToPlan([p[0] - d.last[0], p[1] - d.last[1]], site.north);
      store.edit((pr) => moveHouse(pr, by), { coalesce: true });
      d.last = p;
      return;
    }
    let az = azOf([p[0] - centre[0], p[1] - centre[1]]);
    // Hold square to north or to a long side of the lot when close; Shift turns freely.
    const holds = [0, ...labels.filter((l) => dist(l.a, l.b) > 15).map((l) => azOf(planToGround([l.b[0] - l.a[0], l.b[1] - l.a[1]], site.north)))].flatMap((a) => [a, a + 90, a + 180, a + 270]);
    const hold = holds.find((h) => Math.abs(((az - h + 540) % 360) - 180) < 2);
    az = e.shiftKey ? az : hold !== undefined ? mod360(hold) : Math.round(az);
    store.edit((pr) => setNorth(pr, -az), { coalesce: true });
  }
  function wheel(e: React.WheelEvent) {
    const p = at(e), s = Math.min(200, Math.max(0.2, vp.s * Math.exp(-e.deltaY * 0.0015)));
    setVp({ s, cx: p[0] - (p[0] - vp.cx) * (vp.s / s), cy: p[1] - (p[1] - vp.cy) * (vp.s / s) });
  }

  const path = (pts: Vec2[], close = true) => `M${pts.map((v) => `${v[0]} ${-v[1]}`).join('L')}${close ? 'Z' : ''}`;
  const T = ({ p, children, color = '#55534e', size: fs = 12, bold = false, anchor: a = 'middle' as 'start' | 'middle', rot = 0 }: { p: Vec2; children: React.ReactNode; color?: string; size?: number; bold?: boolean; anchor?: 'start' | 'middle'; rot?: number }) => (
    <text x={p[0]} y={-p[1]} fontSize={fs * px} fill={color} textAnchor={a} fontWeight={bold ? 600 : 400} transform={rot ? `rotate(${rot} ${p[0]} ${-p[1]})` : undefined} stroke="#fcfbf8" strokeWidth={3 * px} paintOrder="stroke" pointerEvents="none">{children}</text>
  );
  const min = site.setback ?? 0;
  const bad = near && near.distance < min;
  const bar = niceBar(160 * px);
  const sides = labels.map((l) => ({ ...l, a: G(l.a), b: G(l.b) }));

  return (
    <>
      <svg ref={ref} className="plan siteview" width={size.w} height={size.h} viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
        onPointerDown={down} onPointerMove={move} onPointerUp={() => (drag.current = null)} onWheel={wheel} fontFamily="Inter, system-ui, sans-serif">
        {lot.length > 2 && <path d={path(lot)} fill="#eef3ea" stroke="#b3261e" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeDasharray="14 4 3 4" />}
        {site.features?.filter((f) => f.kind !== 'point').map((f) => {
          const pts = f.points.map(G), wet = WATER.test(f.name), mid = pts[Math.floor(pts.length / 2)];
          return (
            <g key={f.id}>
              <path d={path(pts, f.kind === 'area')} fill={f.kind === 'area' ? (wet ? 'rgba(63,127,191,0.10)' : 'rgba(120,120,110,0.08)') : 'none'} stroke={wet ? '#3f7fbf' : '#8b877e'} strokeWidth={f.kind === 'area' ? 1 : 2} strokeDasharray={f.kind === 'area' ? '5 4' : undefined} vectorEffect="non-scaling-stroke" />
              {vp.s > 0.6 && <T p={[mid[0] + 8 * px, mid[1]]} color={wet ? '#2d669f' : '#75726a'} size={11} anchor="start">{f.name}</T>}
            </g>
          );
        })}
        {site.features?.filter((f) => f.kind === 'point').map((f) => {
          const p = G(f.points[0]);
          return (
            <g key={f.id}>
              <circle cx={p[0]} cy={-p[1]} r={3 * px} fill="#fff" stroke="#75726a" strokeWidth={1.2} vectorEffect="non-scaling-stroke"><title>{f.name}{f.elevation !== undefined ? `, ground ${f.elevation.toFixed(1)} m` : ''}</title></circle>
              {vp.s > 2.6 && <T p={[p[0] + 6 * px, p[1] + 3 * px]} size={10} anchor="start" color="#75726a">{f.name}{f.elevation !== undefined ? ` ${f.elevation.toFixed(1)} m` : ''}</T>}
            </g>
          );
        })}
        {sides.map((l, i) => {
          const L = dist(l.a, l.b) * vp.s;
          if (L < l.label.length * 6.6) return null;
          const dx = l.b[0] - l.a[0], dy = l.b[1] - l.a[1], n = Math.hypot(dx, dy);
          let r = (-Math.atan2(dy, dx) * 180) / Math.PI;
          const flip = r > 90 || r <= -90;
          if (flip) r += r > 0 ? -180 : 180;
          const off = (flip ? 7 : 16) * px;
          return <T key={i} p={[(l.a[0] + l.b[0]) / 2 + (dy / n) * off, (l.a[1] + l.b[1]) / 2 - (dx / n) * off]} rot={r} color="#b3261e" size={11}>{l.label}</T>;
        })}
        {faces.map((f, i) => {
          const a = G(f.from), b = G(f.to);
          if (f.distance * vp.s < 26) return null;
          return <g key={i} pointerEvents="none"><path d={path([a, b], false)} stroke="#9a968c" strokeWidth={1} vectorEffect="non-scaling-stroke" strokeDasharray="4 3" /><T p={[a[0] + (b[0] - a[0]) * 0.65, a[1] + (b[1] - a[1]) * 0.65]} size={11}>{f.distance.toFixed(1)} m</T></g>;
        })}
        {house.map((h, i) => <path key={i} d={path(h)} className="house" fill="#232323" stroke="#d1492e" strokeWidth={2} vectorEffect="non-scaling-stroke" />)}
        {house.length > 0 && (
          <g>
            <path d={path([centre, knob], false)} stroke="#d1492e" strokeWidth={1.5} vectorEffect="non-scaling-stroke" pointerEvents="none" />
            <circle className="knob" cx={knob[0]} cy={-knob[1]} r={7 * px} fill="#fff" stroke="#d1492e" strokeWidth={2} vectorEffect="non-scaling-stroke"><title>Drag to turn the house (Shift: any angle)</title></circle>
          </g>
        )}
        {near && bad && <path d={path([G(near.from), G(near.to)], false)} stroke="#b3261e" strokeWidth={2.5} vectorEffect="non-scaling-stroke" pointerEvents="none" />}
      </svg>
      <div className="site-card">
        <div className="btns" style={{ marginTop: 0 }}>
          <button className="primary" onClick={onEdit}>{site.surveyed ? 'Change the lot…' : 'Use your real lot…'}</button>
          <button onClick={fitLot}>Whole lot</button>
          <button onClick={fitHouse} disabled={!house.length}>Zoom to house</button>
        </div>
        <p className="muted">Drag the house to move it. Drag the round handle to turn it.</p>
        {near && <p className={bad ? 'warn' : ''}>{near.distance < 0 ? 'The house crosses the lot line.' : `Closest to the lot line: ${near.distance.toFixed(2)} m (${(near.distance / 0.3048).toFixed(1)} ft)`}</p>}
        {site.surveyed && <p className="muted">Top of the plan faces {wind(heading)} ({heading.toFixed(1)}°)</p>}
      </div>
      <svg className="compass" viewBox="-12 -14 24 28" width="48" height="56"><path d="M0-9L4 6L0 3L-4 6Z" fill="#232323" /><text y="-10" textAnchor="middle" fontSize="5" fontWeight="700" fill="#232323">N</text></svg>
      <div className="scalebar"><div style={{ width: bar * vp.s }} />{bar} m</div>
    </>
  );
}
