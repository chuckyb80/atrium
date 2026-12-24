import { useEffect, useMemo, useState } from 'react';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { generateProject } from '../generate/layout';
import { applyTrace } from '../generate/trace';
import { emptyProject } from '../model/factory';
import { deleteWall } from '../model/edit';
import { levelTopology } from '../model/topology';
import type { Project } from '../model/types';
import { drawingToSvg } from '../drawing/svg';
import { toDxf } from '../export/dxf';
import { toIfc } from '../export/ifc';
import { sheetsPdf } from '../export/pdf';
import { briefFrom, health, saveProject, traceImage } from './api';
import { Board } from './Board';
import { allDrawings, drawingSheets } from './drawings';
import { download, pickFile, safeName } from './download';
import { Inspector } from './Inspector';
import { currentModelGroup, Model3D } from './Model3D';
import { LotDialog } from './LotDialog';
import { PlanEditor } from './PlanEditor';
import { SiteView } from './SiteView';
import { store, useStore, type Tool } from './store';

const TOOLS: { id: Tool; label: string; key: string; icon: string }[] = [
  { id: 'select', label: 'Select / move', key: 'V', icon: 'M4 3l12 7-5 1.5L8.5 17z' },
  { id: 'wall', label: 'Wall', key: 'W', icon: 'M3 6h14v3H3zM3 12h14v3H3z' },
  { id: 'door', label: 'Door', key: 'D', icon: 'M4 16h12M5 16V4h1M6 4a12 12 0 0 1 10 12' },
  { id: 'window', label: 'Window', key: 'N', icon: 'M3 8h14v4H3zM3 10h14' },
  { id: 'room', label: 'Name room', key: 'R', icon: 'M4 4h12v12H4zM7 9h6M7 12h4' },
  { id: 'measure', label: 'Measure', key: 'M', icon: 'M3 14L14 3l3 3L6 17zM7 10l2 2M10 7l2 2' },
  { id: 'pan', label: 'Pan', key: 'H', icon: 'M10 2v16M2 10h16M10 2l-2 2M10 2l2 2M10 18l-2-2M10 18l2-2' },
];

const EXAMPLES = [
  'Three bedroom two storey family house with a study',
  'Four-storey mixed use building with flexible office and residential spaces',
  'Single storey 2 bed cabin, 9 x 7 m',
  'Five bedroom 3 bath house with garage, 12 x 10 m',
];

function readDataUrl(f: File): Promise<string> {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(f); });
}
function imageSize(src: string): Promise<{ w: number; h: number }> {
  return new Promise((res) => { const i = new Image(); i.onload = () => res({ w: i.naturalWidth, h: i.naturalHeight }); i.src = src; });
}

function Generate({ onClose }: { onClose: () => void }) {
  const ai = useStore((s) => s.ai);
  const [text, setText] = useState('');
  const [useAi, setUseAi] = useState(ai.available);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  async function go(prompt = text) {
    if (!prompt.trim()) return;
    setBusy(true); setNote('');
    const { brief, engine, note: n } = await briefFrom(prompt, useAi && ai.available);
    const p = generateProject(brief, prompt);
    store.replace(p, true);
    store.set({ view: 'board', selection: null, sectionCuts: null, status: `Generated ${p.levels.length} level${p.levels.length > 1 ? 's' : ''} with ${engine === 'ai' ? 'the AI brief writer' : 'the offline planner'}${n ? ` (${n})` : ''}` });
    window.dispatchEvent(new Event('atrium:fit'));
    setBusy(false);
    onClose();
  }
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Describe your building</h2>
        <p className="muted">Atrium turns the brief into an editable model: plans, sections, elevations, site plan and 3D, all connected. Everything it makes can be edited after.</p>
        <textarea autoFocus rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. A three bedroom, two storey house with a home office, 11 x 8 m"
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) go(); }} />
        <div className="examples">
          {EXAMPLES.map((x) => <button key={x} className="chip" onClick={() => { setText(x); go(x); }}>{x}</button>)}
        </div>
        <div className="modal-foot">
          <label className={`toggle ${ai.available ? '' : 'disabled'}`} title={ai.available ? `Uses ${ai.model} on your server` : 'Set ANTHROPIC_API_KEY on the server to enable'}>
            <input type="checkbox" checked={useAi && ai.available} disabled={!ai.available} onChange={(e) => setUseAi(e.target.checked)} />
            AI brief writer {ai.available ? '' : '(not configured)'}
          </label>
          <span className="spacer" />
          {note && <span className="warn">{note}</span>}
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy || !text.trim()} onClick={() => go()}>{busy ? 'Generating…' : 'Generate'}</button>
        </div>
      </div>
    </div>
  );
}

function Menu({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="menu" onMouseLeave={() => setOpen(false)}>
      <button onClick={() => setOpen(!open)}>{label} ▾</button>
      {open && <div className="menu-items" onClick={() => setOpen(false)}>{children}</div>}
    </div>
  );
}

export function App() {
  const project = useStore((s) => s.project);
  const view = useStore((s) => s.view);
  const tool = useStore((s) => s.tool);
  const levelId = useStore((s) => s.levelId);
  const status = useStore((s) => s.status);
  const ai = useStore((s) => s.ai);
  const cuts = useStore((s) => s.sectionCuts);
  const showFinishes = useStore((s) => s.showFinishes);
  const thickness = useStore((s) => s.wallThickness);
  const [gen, setGen] = useState(!project.walls.length);
  const [server, setServer] = useState(false);
  const [lot, setLot] = useState(false);
  const levels = useMemo(() => [...project.levels].sort((a, b) => a.elevation - b.elevation), [project.levels]);
  const nia = useMemo(() => project.levels.reduce((s, l) => s + levelTopology(project, l.id).rooms.reduce((a, r) => a + r.netArea, 0), 0), [project]);

  useEffect(() => { health().then((h) => { store.set({ ai: { available: h.ai, model: h.model } }); setServer(h.storage); }); }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) store.redo(); else store.undo(); return; }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); store.redo(); return; }
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveJson(); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const sel = store.get().selection;
        if (sel?.kind === 'wall') store.edit((p) => deleteWall(p, sel.id));
        if (sel?.kind === 'opening') store.edit((p) => { p.openings = p.openings.filter((o) => o.id !== sel.id); });
        if (sel?.kind === 'room') store.edit((p) => { p.rooms = p.rooms.filter((r) => r.id !== sel.id); });
        store.set({ selection: null });
        return;
      }
      if (e.key === 'Escape') { setLot(false); store.set({ selection: null, tool: 'select' }); return; }
      if (e.key === 'f' || e.key === 'F') { window.dispatchEvent(new Event('atrium:fit')); return; }
      const tl = TOOLS.find((x) => x.key.toLowerCase() === e.key.toLowerCase());
      if (tl && !mod) store.set({ tool: tl.id, view: 'plan' });
      if (e.key === '1') store.set({ view: 'plan' });
      if (e.key === '2') store.set({ view: 'board' });
      if (e.key === '3') store.set({ view: '3d' });
      if (e.key === '4') store.set({ view: 'site' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const base = safeName(project.name);
  function saveJson() { download(`${base}.atrium.json`, JSON.stringify(project, null, 2), 'application/json'); }
  async function openJson() {
    const f = await pickFile('.json,application/json');
    if (!f) return;
    try {
      const p = JSON.parse(await f.text()) as Project;
      if (p.format !== 'atrium') throw new Error('Not an Atrium project');
      store.replace(p, true);
      store.set({ selection: null, sectionCuts: null, status: `Opened ${p.name}` });
      window.dispatchEvent(new Event('atrium:fit'));
    } catch (e) { alert(String(e)); }
  }
  function exportPdf() {
    const set = allDrawings(project, cuts);
    const doc = sheetsPdf(project.name, drawingSheets(set), { author: project.author });
    download(`${base}-drawings.pdf`, doc.output('arraybuffer'), 'application/pdf');
  }
  function exportDxfAll() {
    const set = allDrawings(project, cuts);
    const ds = [...set.plans, ...(set.roof ? [set.roof] : []), ...set.elevations, ...set.sections, set.site];
    let x = 0;
    const items = ds.map((d) => {
      const xs = d.prims.flatMap((p) => (p.kind === 'poly' ? p.rings.flat().map((v) => v[0]) : [p.p[0]]));
      const minX = Math.min(...xs), maxX = Math.max(...xs);
      const it = { drawing: d, offset: [x - minX, 0] as [number, number] };
      x += maxX - minX + 8;
      return it;
    });
    download(`${base}-drawings.dxf`, toDxf(items, 'mm', 100), 'application/dxf');
  }
  function exportGltf() {
    if (!currentModelGroup) { store.set({ view: '3d', status: 'Open the 3D view once, then export again' }); return; }
    new GLTFExporter().parse(currentModelGroup, (res) => download(`${base}.glb`, res as ArrayBuffer, 'model/gltf-binary'), (err) => alert(String(err)), { binary: true });
  }
  async function exportUnreal() {
    if (!project.walls.length) { store.set({ status: 'Draw or generate a building first' }); return; }
    store.set({ status: 'Packing the Unreal project…' });
    try {
      const { unrealZip } = await import('./unreal');
      download(`${base}-unreal.zip`, (await unrealZip(project, store.get().sun)) as BlobPart, 'application/zip');
      store.set({ status: 'Unreal project saved. Unzip it and double-click AtriumHouse.uproject.' });
    } catch (e) { store.set({ status: `Could not make the Unreal project: ${(e as Error).message}` }); }
  }
  async function importUnderlay() {
    const f = await pickFile('image/*');
    if (!f) return;
    const src = await readDataUrl(f);
    const { w, h } = await imageSize(src);
    const width = Number(prompt('How wide is this drawing in real life, in metres? (overall width of the image)', '12'));
    if (!width) return;
    store.edit((p) => {
      p.underlays = [...(p.underlays ?? []).filter((u) => u.level !== levelId), { level: levelId, src, origin: [0, 0], width, height: (width * h) / w, opacity: 0.45 }];
    });
    store.set({ view: 'plan', tool: 'wall', status: 'Image placed under the plan: trace over it with the Wall tool (W)' });
  }
  async function aiTrace() {
    const f = await pickFile('image/*');
    if (!f) return;
    const src = await readDataUrl(f);
    const { w, h } = await imageSize(src);
    const width = Number(prompt('Overall width of the drawn building/image in metres?', '12'));
    if (!width) return;
    store.set({ status: 'Tracing with AI…' });
    try {
      const t = await traceImage(src, width);
      store.edit((p) => {
        applyTrace(p, levelId, t);
        p.underlays = [...(p.underlays ?? []).filter((u) => u.level !== levelId), { level: levelId, src, origin: [0, 0], width, height: (width * h) / w, opacity: 0.3 }];
      });
      store.set({ view: 'plan', status: `Traced ${t.walls.length} walls, ${t.doors.length} doors, ${t.windows.length} windows. Check them against the image.` });
      window.dispatchEvent(new Event('atrium:fit'));
    } catch (e) { store.set({ status: String(e) }); }
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><svg viewBox="0 0 20 20" width="20" height="20"><path d="M2 18V8l8-6 8 6v10H2z" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M7 18v-6h6v6" fill="none" stroke="#d1492e" strokeWidth="1.6" /></svg>Atrium</div>
        <input className="project-name" value={project.name} onChange={(e) => store.edit((p) => { p.name = e.target.value; }, { coalesce: true })} />
        <button className="primary" onClick={() => setGen(true)}>✦ New from brief</button>
        <Menu label="File">
          <button onClick={() => { store.replace(emptyProject(), true); store.set({ selection: null, view: 'plan', tool: 'wall' }); }}>Blank project</button>
          <button onClick={openJson}>Open project…</button>
          <button onClick={saveJson}>Save project (.json)</button>
          {server && <button onClick={async () => store.set({ status: (await saveProject(project)) ? 'Saved to server' : 'Server save failed' })}>Save to server</button>}
          <hr />
          <button onClick={importUnderlay}>Trace over an image…</button>
          <button onClick={() => setLot(true)}>Your lot (deed, KML, GPX)…</button>
          <button onClick={aiTrace} disabled={!ai.available} title={ai.available ? '' : 'Needs ANTHROPIC_API_KEY on the server'}>AI: trace a floor plan image…</button>
        </Menu>
        <Menu label="Export">
          <button onClick={exportPdf}>PDF drawing set (A3)</button>
          <button onClick={() => download(`${base}.ifc`, toIfc(project), 'application/x-step')}>IFC4 model (Revit, Archicad, BIM)</button>
          <button onClick={exportDxfAll}>DXF, all drawings (AutoCAD, mm)</button>
          <button onClick={() => { const set = allDrawings(project, cuts); const d = set.plans[levels.findIndex((l) => l.id === levelId)]; download(`${base}-${d.id}.dxf`, toDxf([{ drawing: d, offset: [0, 0] }]), 'application/dxf'); }}>DXF, current plan</button>
          <button onClick={() => { const set = allDrawings(project, cuts); const d = set.plans[levels.findIndex((l) => l.id === levelId)]; download(`${base}-${d.id}.svg`, drawingToSvg(d, { mode: 'paper' }), 'image/svg+xml'); }}>SVG, current plan</button>
          <button onClick={exportGltf}>glTF 3D model (.glb)</button>
          <button onClick={exportUnreal}>Unreal Engine project (.zip)</button>
        </Menu>
        <span className="spacer" />
        <div className="views">
          {(['plan', 'board', '3d', 'site'] as const).map((v, i) => (
            <button key={v} className={view === v ? 'on' : ''} onClick={() => store.set({ view: v })} title={`${i + 1}`}>{v === 'plan' ? 'Plan' : v === 'board' ? 'Drawings' : v === '3d' ? '3D' : 'Site'}</button>
          ))}
        </div>
        <button onClick={() => store.undo()} title="Undo (Ctrl+Z)">↶</button>
        <button onClick={() => store.redo()} title="Redo (Ctrl+Y)">↷</button>
      </header>

      <div className="main">
        <aside className="toolbar">
          {TOOLS.map((t) => (
            <button key={t.id} className={tool === t.id && view === 'plan' ? 'on' : ''} title={`${t.label} (${t.key})`} onClick={() => store.set({ tool: t.id, view: 'plan' })}>
              <svg viewBox="0 0 20 20" width="20" height="20"><path d={t.icon} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>
              <span>{t.key}</span>
            </button>
          ))}
        </aside>
        <section className="canvas">
          {view === 'plan' && (
            <>
              <div className="levelbar">
                {levels.slice().reverse().map((l) => (
                  <button key={l.id} className={l.id === levelId ? 'on' : ''} onClick={() => store.set({ levelId: l.id, selection: null })}>{l.name}</button>
                ))}
              </div>
              {tool === 'wall' && (
                <div className="tooloptions">
                  Wall
                  {[['Exterior', 0.3], ['Interior', 0.12], ['Partition', 0.1]].map(([n, t]) => (
                    <button key={n} className={thickness === t ? 'on' : ''} onClick={() => store.set({ wallThickness: t as number })}>{n} {Math.round((t as number) * 1000)}</button>
                  ))}
                  <span className="muted">click to start, click to add, Esc or right-click to finish · Shift: free angle</span>
                </div>
              )}
              <PlanEditor />
              <label className="finishes"><input type="checkbox" checked={showFinishes} onChange={(e) => store.set({ showFinishes: e.target.checked })} /> Floor finishes</label>
            </>
          )}
          {view === 'board' && <Board />}
          {view === '3d' && <Model3D />}
          {view === 'site' && <SiteView onEdit={() => setLot(true)} />}
        </section>
        <Inspector onLot={() => setLot(true)} />
      </div>
      <footer className="statusbar">
        <span>{status || 'Ready'}</span>
        <span className="spacer" />
        <span className="mono">{project.levels.length} level{project.levels.length === 1 ? '' : 's'} · {project.walls.length} walls · {project.openings.length} openings · NIA {nia.toFixed(1)} m²</span>
        <span className="muted">{ai.available ? `AI: ${ai.model}` : 'AI off (offline planner)'}</span>
      </footer>
      {lot && <LotDialog onClose={() => setLot(false)} />}
      {gen && <Generate onClose={() => setGen(false)} />}
    </div>
  );
}
