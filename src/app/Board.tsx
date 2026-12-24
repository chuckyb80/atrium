import { useMemo, useRef, useState } from 'react';
import { drawingToSvg } from '../drawing/svg';
import type { Drawing } from '../drawing/types';
import { toDxf } from '../export/dxf';
import { allDrawings } from './drawings';
import { download, safeName } from './download';
import { store, useStore } from './store';

/** Every derived drawing on one zoomable board. They update live as the model changes. */
export function Board() {
  const project = useStore((s) => s.project);
  const cuts = useStore((s) => s.sectionCuts);
  const set = useMemo(() => allDrawings(project, cuts), [project, cuts]);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<[number, number]>([0, 0]);
  const drag = useRef<{ x: number; y: number; pan: [number, number] } | null>(null);
  const levels = useMemo(() => [...project.levels].sort((a, b) => a.elevation - b.elevation), [project.levels]);

  const card = (d: Drawing, onOpen?: () => void) => (
    <figure key={d.id} className="sheet-card">
      <div className="sheet-svg" onDoubleClick={onOpen} dangerouslySetInnerHTML={{ __html: drawingToSvg(d, { mode: 'screen', margin: (1.5 * d.scale) / 100, idPrefix: `${d.id}-` }).replace('<svg ', '<svg preserveAspectRatio="xMidYMid meet" ') }} />
      <figcaption>
        <strong>{d.title}</strong>
        <span className="muted">1:{d.scale}</span>
        <span className="spacer" />
        {onOpen && <button className="link" onClick={onOpen}>Edit</button>}
        <button className="link" onClick={() => download(`${safeName(project.name)}-${d.id}.svg`, drawingToSvg(d, { mode: 'paper' }), 'image/svg+xml')}>SVG</button>
        <button className="link" onClick={() => download(`${safeName(project.name)}-${d.id}.dxf`, toDxf([{ drawing: d, offset: [0, 0] }], 'mm', d.scale), 'application/dxf')}>DXF</button>
      </figcaption>
    </figure>
  );

  return (
    <div
      className="board"
      onWheel={(e) => setZoom((z) => Math.min(4, Math.max(0.25, z * Math.exp(-e.deltaY * 0.0012))))}
      onPointerDown={(e) => { if ((e.target as HTMLElement).closest('button')) return; drag.current = { x: e.clientX, y: e.clientY, pan }; }}
      onPointerMove={(e) => { const d = drag.current; if (d) setPan([d.pan[0] + e.clientX - d.x, d.pan[1] + e.clientY - d.y]); }}
      onPointerUp={() => (drag.current = null)}
      onPointerLeave={() => (drag.current = null)}
    >
      <div className="board-inner" style={{ transform: `translate(${pan[0]}px, ${pan[1]}px) scale(${zoom})` }}>
        <section>
          <h3>Plans</h3>
          <div className="row">{set.plans.map((d, i) => card(d, () => store.set({ view: 'plan', levelId: levels[i].id })))}{set.roof && card(set.roof)}</div>
        </section>
        <section>
          <h3>Elevations</h3>
          <div className="row">{set.elevations.map((d) => card(d))}</div>
        </section>
        <section>
          <h3>Sections</h3>
          <div className="row">{set.sections.map((d) => card(d))}</div>
        </section>
        <section>
          <h3>Site</h3>
          <div className="row">{card(set.site)}</div>
        </section>
      </div>
      <div className="board-hint">Drag to pan · scroll to zoom · double-click a plan to edit it</div>
    </div>
  );
}
