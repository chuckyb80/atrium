import { useEffect, useMemo, useRef, useState } from 'react';
import { planDrawing } from '../drawing/plan';
import { primToSvg, svgDefs } from '../drawing/svg';
import { add, dist, dot, eq, lineIntersection, mul, norm, perp, pointInPolygon, projectToSegment, round, sub } from '../model/geometry';
import { addOpening, addWall, moveNode, moveWall, wallsAtNode } from '../model/edit';
import { clampOffset, levelTopology, openingRect } from '../model/topology';
import type { Vec2, Wall } from '../model/types';
import { store, useStore } from './store';

interface Viewport { cx: number; cy: number; s: number }
type Drag =
  | { kind: 'pan'; start: Vec2; vp: Viewport }
  | { kind: 'node'; from: Vec2; level: string }
  | { kind: 'wall'; id: string; last: Vec2; n: Vec2 }
  | { kind: 'opening'; id: string }
  | { kind: 'tag'; id: string }
  | null;

const HIDE_FINISHES = new Set(['A-FLOR']);

export function PlanEditor() {
  const project = useStore((s) => s.project);
  const levelId = useStore((s) => s.levelId);
  const tool = useStore((s) => s.tool);
  const selection = useStore((s) => s.selection);
  const snapStep = useStore((s) => s.snap);
  const thickness = useStore((s) => s.wallThickness);
  const showFinishes = useStore((s) => s.showFinishes);
  const ref = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [vp, setVp] = useState<Viewport>({ cx: 6, cy: 4, s: 50 });
  const [cursor, setCursor] = useState<Vec2 | null>(null);
  const [chain, setChain] = useState<Vec2[]>([]);
  const [measure, setMeasure] = useState<Vec2[]>([]);
  const drag = useRef<Drag>(null);
  const fitted = useRef<string>('');

  const walls = useMemo(() => project.walls.filter((w) => w.level === levelId), [project, levelId]);
  const drawing = useMemo(() => planDrawing(project, levelId), [project, levelId]);
  const topo = useMemo(() => levelTopology(project, levelId), [project, levelId]);
  const svgBody = useMemo(
    () => drawing.prims.map((p) => primToSvg(p, { mode: 'screen', hiddenLayers: showFinishes ? undefined : HIDE_FINISHES })).join(''),
    [drawing, showFinishes],
  );
  const underlay = project.underlays?.find((u) => u.level === levelId);
  const below = useMemo(() => {
    // Ghost of the level below, as architects trace upper floors over lower ones.
    const levels = [...project.levels].sort((a, b) => a.elevation - b.elevation);
    const i = levels.findIndex((l) => l.id === levelId);
    return i > 0 ? project.walls.filter((w) => w.level === levels[i - 1].id) : [];
  }, [project, levelId]);

  useEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Zoom to fit when a different project is opened.
  useEffect(() => {
    if (fitted.current === project.id || size.w < 50) return;
    fitted.current = project.id;
    zoomToFit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, size.w]);

  function zoomToFit() {
    const pts = project.walls.flatMap((w) => [w.a, w.b]);
    if (!pts.length) { setVp({ cx: 6, cy: 4, s: 50 }); return; }
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const w = Math.max(...xs) - Math.min(...xs) + 6, h = Math.max(...ys) - Math.min(...ys) + 6;
    setVp({ cx: (Math.max(...xs) + Math.min(...xs)) / 2, cy: (Math.max(...ys) + Math.min(...ys)) / 2, s: Math.min(size.w / w, size.h / h) });
  }
  useEffect(() => {
    const onFit = () => zoomToFit();
    window.addEventListener('atrium:fit', onFit);
    return () => window.removeEventListener('atrium:fit', onFit);
  });

  const vb = { x: vp.cx - size.w / (2 * vp.s), y: -vp.cy - size.h / (2 * vp.s), w: size.w / vp.s, h: size.h / vp.s };
  const px = 1 / vp.s; // one screen pixel in metres

  function toPlan(e: { clientX: number; clientY: number }): Vec2 {
    const r = ref.current!.getBoundingClientRect();
    return [vb.x + (e.clientX - r.left) * px, -(vb.y + (e.clientY - r.top) * px)];
  }

  /** Snaps to wall ends, then onto walls (anywhere across their thickness), then the grid;
   *  keeps angles tidy relative to `from`, cutting a snapped angle at the wall it lands on. */
  function snap(p: Vec2, from?: Vec2, free = false): { p: Vec2; kind: string } {
    let best: Vec2 | null = null, bd = 12 * px;
    for (const w of walls) for (const e of [w.a, w.b]) { const d = dist(e, p); if (d < bd) { bd = d; best = e; } }
    if (best) return { p: [best[0], best[1]], kind: 'end' };
    // Nearest wall whose body (half thickness + a few pixels) holds the pointer.
    let host: Wall | undefined, hd = Infinity, hp: Vec2 = p;
    for (const w of walls) {
      const pr = projectToSegment(p, w.a, w.b);
      if (pr.d < w.thickness / 2 + 8 * px && pr.d < hd) { hd = pr.d; host = w; hp = pr.point; }
    }
    if (from && !free) {
      const v = sub(p, from), L = Math.hypot(v[0], v[1]);
      const ang = Math.atan2(v[1], v[0]);
      const step = Math.PI / 4;
      const snapped = Math.round(ang / step) * step;
      if (L > 1e-9 && Math.abs(snapped - ang) < (6 * Math.PI) / 180) {
        const dir: Vec2 = [Math.cos(snapped), Math.sin(snapped)];
        if (host) {
          const x = lineIntersection(from, dir, host.a, sub(host.b, host.a));
          if (x && projectToSegment(x, host.a, host.b).d < 1e-6 && dist(x, p) < host.thickness + 12 * px)
            return { p: [round(x[0], 1e-4), round(x[1], 1e-4)], kind: 'on' };
        }
        const Lr = round(L, snapStep);
        const q: Vec2 = add(from, mul(dir, Lr));
        return { p: [round(q[0], 1e-4), round(q[1], 1e-4)], kind: 'angle' };
      }
    }
    if (host) return { p: hp, kind: 'on' };
    return { p: [round(p[0], snapStep), round(p[1], snapStep)], kind: 'grid' };
  }

  function hitOpening(p: Vec2) {
    for (const o of project.openings) {
      const w = walls.find((x) => x.id === o.wall);
      if (w && pointInPolygon(p, openingRect(o, w, 4 * px))) return o;
    }
    return undefined;
  }
  function hitWall(p: Vec2, slack = 5 * px): Wall | undefined {
    let best: Wall | undefined, bd = Infinity;
    for (const w of walls) {
      const d = projectToSegment(p, w.a, w.b).d;
      if (d < w.thickness / 2 + slack && d < bd) { bd = d; best = w; }
    }
    return best;
  }
  function hitHandle(p: Vec2): Vec2 | undefined {
    if (selection?.kind !== 'wall') return undefined;
    const w = walls.find((x) => x.id === selection.id);
    if (!w) return undefined;
    return [w.a, w.b].find((e) => dist(e, p) < 9 * px);
  }
  function hitTag(p: Vec2) {
    return project.rooms.find((r) => r.level === levelId && Math.abs(r.point[0] - p[0]) < 1.0 && Math.abs(r.point[1] - p[1]) < 0.35);
  }

  function onPointerDown(e: React.PointerEvent) {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const p = toPlan(e);
    if (e.button === 1 || e.button === 2 || tool === 'pan' || (e.button === 0 && e.altKey && tool === 'select')) {
      if (e.button === 2 && tool === 'wall') { setChain([]); return; }
      drag.current = { kind: 'pan', start: [e.clientX, e.clientY], vp };
      return;
    }
    if (tool === 'select') {
      const h = hitHandle(p);
      if (h) { store.checkpoint(); drag.current = { kind: 'node', from: h, level: levelId }; return; }
      const o = hitOpening(p);
      if (o) { store.set({ selection: { kind: 'opening', id: o.id } }); store.checkpoint(); drag.current = { kind: 'opening', id: o.id }; return; }
      // A pointer on the wall itself beats a room label whose box overlaps it.
      const t = hitWall(p, 0) ? undefined : hitTag(p);
      if (t) { store.set({ selection: { kind: 'room', id: t.id } }); store.checkpoint(); drag.current = { kind: 'tag', id: t.id }; return; }
      const w = hitWall(p);
      if (w) {
        store.set({ selection: { kind: 'wall', id: w.id } });
        store.checkpoint();
        drag.current = { kind: 'wall', id: w.id, last: p, n: perp(norm(sub(w.b, w.a))) };
        return;
      }
      const room = topo.rooms.find((r) => pointInPolygon(p, r.outline));
      store.set({ selection: room ? { kind: 'room', id: room.id, point: room.label } : null });
      if (!room) drag.current = { kind: 'pan', start: [e.clientX, e.clientY], vp };
      return;
    }
    if (tool === 'wall') {
      const s = snap(p, chain.at(-1), e.shiftKey).p;
      if (chain.length) {
        const a = chain.at(-1)!;
        let id: string | undefined;
        store.edit((pr) => { id = addWall(pr, levelId, a, s, thickness); });
        if (id) store.set({ status: `Wall ${dist(a, s).toFixed(2)} m` });
        // Closing a loop ends the chain.
        if (chain.some((c, i) => i < chain.length - 1 && eq(c, s))) { setChain([]); return; }
      }
      setChain([...chain, s]);
      return;
    }
    if (tool === 'door' || tool === 'window') {
      const w = hitWall(p);
      if (!w) return;
      const off = round(dot(sub(p, w.a), norm(sub(w.b, w.a))), snapStep);
      let id: string | undefined;
      store.edit((pr) => { id = addOpening(pr, w.id, tool, off); });
      if (id) store.set({ selection: { kind: 'opening', id } });
      return;
    }
    if (tool === 'room') {
      const room = topo.rooms.find((r) => pointInPolygon(p, r.outline));
      const name = window.prompt('Room name', room?.tag?.name ?? '');
      if (!name) return;
      store.edit((pr) => {
        const existing = room?.tag ? pr.rooms.find((r) => r.id === room.tag!.id) : undefined;
        if (existing) existing.name = name;
        else pr.rooms.push({ id: `room_${Date.now().toString(36)}`, level: levelId, point: room ? room.label : p, name });
      });
      return;
    }
    if (tool === 'measure') {
      const s = snap(p).p;
      setMeasure(measure.length === 1 ? [measure[0], s] : [s]);
    }
  }

  function onPointerMove(e: React.PointerEvent) {
    const p = toPlan(e);
    setCursor(p);
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'pan') {
      setVp({ ...d.vp, cx: d.vp.cx - (e.clientX - d.start[0]) / d.vp.s, cy: d.vp.cy + (e.clientY - d.start[1]) / d.vp.s });
      return;
    }
    if (d.kind === 'node') {
      // Snap against everything except the walls being moved.
      const moving = new Set(wallsAtNode(project, levelId, d.from).map((w) => w.id));
      const other = walls.filter((w) => !moving.has(w.id));
      let target: Vec2 = [round(p[0], snapStep), round(p[1], snapStep)];
      for (const w of other) for (const end of [w.a, w.b]) if (dist(end, p) < 10 * px) target = end;
      if (eq(target, d.from)) return;
      store.edit((pr) => moveNode(pr, levelId, d.from, target), { coalesce: true });
      d.from = target;
      return;
    }
    if (d.kind === 'wall') {
      const along = dot(sub(p, d.last), d.n);
      const step = round(along, snapStep);
      if (Math.abs(step) < 1e-9) return;
      const delta = mul(d.n, step);
      store.edit((pr) => moveWall(pr, d.id, delta), { coalesce: true });
      d.last = add(d.last, delta);
      return;
    }
    if (d.kind === 'opening') {
      store.edit((pr) => {
        const o = pr.openings.find((x) => x.id === d.id);
        const w = o && pr.walls.find((x) => x.id === o.wall);
        if (o && w) o.offset = clampOffset(o, w, round(dot(sub(p, w.a), norm(sub(w.b, w.a))), snapStep));
      }, { coalesce: true });
      return;
    }
    if (d.kind === 'tag') {
      store.edit((pr) => { const t = pr.rooms.find((r) => r.id === d.id); if (t) t.point = [round(p[0], 0.05), round(p[1], 0.05)]; }, { coalesce: true });
    }
  }

  function onPointerUp() { drag.current = null; }

  function onWheel(e: React.WheelEvent) {
    const p = toPlan(e);
    const k = Math.exp(-e.deltaY * 0.0015);
    const s = Math.min(800, Math.max(4, vp.s * k));
    // Keep the point under the cursor fixed.
    setVp({ s, cx: p[0] - (p[0] - vp.cx) * (vp.s / s), cy: p[1] - (p[1] - vp.cy) * (vp.s / s) });
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setChain([]); setMeasure([]); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => { if (tool !== 'wall') setChain([]); if (tool !== 'measure') setMeasure([]); }, [tool]);

  // Grid lines within the view.
  const grid = useMemo(() => {
    const minor = vp.s > 25 ? 1 : 5, major = minor * 5;
    const lines: { d: string; major: boolean }[] = [];
    const x0 = Math.floor(vb.x / minor) * minor, x1 = vb.x + vb.w;
    const y0 = Math.floor(-vb.y - vb.h) / minor * minor, y1 = -vb.y;
    for (let x = x0; x <= x1; x += minor) lines.push({ d: `M${x} ${-y1}V${-y0 + minor}`, major: Math.abs(x / major - Math.round(x / major)) < 1e-6 });
    for (let y = Math.floor(y0 / minor) * minor; y <= y1; y += minor) lines.push({ d: `M${x0} ${-y}H${x1}`, major: Math.abs(y / major - Math.round(y / major)) < 1e-6 });
    return lines;
  }, [vb.x, vb.y, vb.w, vb.h, vp.s]);

  const selWall = selection?.kind === 'wall' ? walls.find((w) => w.id === selection.id) : undefined;
  const selOpening = selection?.kind === 'opening' ? project.openings.find((o) => o.id === selection.id) : undefined;
  const selOpeningWall = selOpening && walls.find((w) => w.id === selOpening.wall);
  const selRoom = selection?.kind === 'room' ? topo.rooms.find((r) => r.id === selection.id || r.tag?.id === selection.id) : undefined;
  const snapped = cursor && tool === 'wall' ? snap(cursor, chain.at(-1)) : null;
  const ghostWall = cursor && (tool === 'door' || tool === 'window') ? hitWall(cursor) : undefined;
  const path = (pts: Vec2[], close = true) => 'M' + pts.map((v) => `${v[0]} ${-v[1]}`).join('L') + (close ? 'Z' : '');

  return (
    <svg
      ref={ref}
      className={`plan tool-${tool}`}
      width={size.w}
      height={size.h}
      viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={() => setCursor(null)}
      onWheel={onWheel}
      onContextMenu={(e) => e.preventDefault()}
      onDoubleClick={() => setChain([])}
      fontFamily="Inter, system-ui, sans-serif"
    >
      <g dangerouslySetInnerHTML={{ __html: svgDefs('') }} />
      <g className="grid">
        {grid.map((l, i) => <path key={i} d={l.d} stroke={l.major ? '#d9d6ce' : '#ebe8e1'} strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
      </g>
      {underlay && (
        <image href={underlay.src} x={underlay.origin[0]} y={-underlay.origin[1] - underlay.height}
          opacity={underlay.opacity} preserveAspectRatio="none" width={underlay.width} height={underlay.height} pointerEvents="none" />
      )}
      {below.map((w) => <path key={w.id} d={`M${w.a[0]} ${-w.a[1]}L${w.b[0]} ${-w.b[1]}`} stroke="#c9c3b6" strokeWidth={w.thickness} strokeDasharray="0.2 0.12" fill="none" />)}
      <g dangerouslySetInnerHTML={{ __html: svgBody }} />

      {/* Selection and tool feedback */}
      {selRoom && <path d={path(selRoom.outline)} fill="rgba(209,73,46,0.07)" stroke="#d1492e" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeDasharray="6 4" pointerEvents="none" />}
      {selWall && (
        <g pointerEvents="none">
          <path d={`M${selWall.a[0]} ${-selWall.a[1]}L${selWall.b[0]} ${-selWall.b[1]}`} stroke="#d1492e" strokeWidth={selWall.thickness + 6 * px} strokeOpacity={0.35} />
          {[selWall.a, selWall.b].map((e, i) => <circle key={i} cx={e[0]} cy={-e[1]} r={6 * px} fill="#fff" stroke="#d1492e" strokeWidth={2} vectorEffect="non-scaling-stroke" />)}
          <text x={(selWall.a[0] + selWall.b[0]) / 2} y={-(selWall.a[1] + selWall.b[1]) / 2 - 10 * px} fontSize={12 * px} textAnchor="middle" fill="#d1492e" fontWeight={600}>
            {dist(selWall.a, selWall.b).toFixed(2)} m
          </text>
        </g>
      )}
      {selOpening && selOpeningWall && <path d={path(openingRect(selOpening, selOpeningWall, 3 * px))} fill="rgba(209,73,46,0.25)" stroke="#d1492e" strokeWidth={2} vectorEffect="non-scaling-stroke" pointerEvents="none" />}
      {tool === 'wall' && snapped && (
        <g pointerEvents="none">
          {chain.length > 0 && (
            <>
              <path d={`M${chain.at(-1)![0]} ${-chain.at(-1)![1]}L${snapped.p[0]} ${-snapped.p[1]}`} stroke="#d1492e" strokeWidth={thickness} strokeOpacity={0.45} />
              <text x={snapped.p[0] + 10 * px} y={-snapped.p[1] - 10 * px} fontSize={12 * px} fill="#d1492e" fontWeight={600}>{dist(chain.at(-1)!, snapped.p).toFixed(2)} m</text>
            </>
          )}
          <circle cx={snapped.p[0]} cy={-snapped.p[1]} r={(snapped.kind === 'end' ? 6 : 4) * px} fill={snapped.kind === 'end' ? '#d1492e' : '#fff'} stroke="#d1492e" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        </g>
      )}
      {ghostWall && cursor && (() => {
        const d = norm(sub(ghostWall.b, ghostWall.a));
        const w = tool === 'door' ? 0.9 : 1.4;
        const off = clampOffset({ width: w }, ghostWall, round(dot(sub(cursor, ghostWall.a), d), snapStep));
        return <path d={path(openingRect({ id: '', wall: ghostWall.id, kind: tool as 'door', offset: off, width: w, height: 2, sill: 0 }, ghostWall, 2 * px))} fill="rgba(209,73,46,0.3)" stroke="#d1492e" strokeWidth={1.5} vectorEffect="non-scaling-stroke" pointerEvents="none" />;
      })()}
      {measure.length > 0 && cursor && (() => {
        const b = measure[1] ?? snap(cursor).p;
        return (
          <g pointerEvents="none">
            <path d={`M${measure[0][0]} ${-measure[0][1]}L${b[0]} ${-b[1]}`} stroke="#2f5bea" strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeDasharray="5 3" />
            <text x={(measure[0][0] + b[0]) / 2} y={-(measure[0][1] + b[1]) / 2 - 8 * px} fontSize={13 * px} fill="#2f5bea" fontWeight={600} textAnchor="middle">{dist(measure[0], b).toFixed(3)} m</text>
          </g>
        );
      })()}
    </svg>
  );
}

