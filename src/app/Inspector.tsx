import { useMemo, useState } from 'react';
import { addLevelAbove, deleteLevel, deleteWall, moveNode, restack } from '../model/edit';
import { add, dist, mul, norm, signedArea, sub } from '../model/geometry';
import { clampOffset, guessUse, levelTopology } from '../model/topology';
import { validate } from '../model/validate';
import { autoRoofs, topOf } from '../model/roof';
import type { Roof, RoofEnd, RoomUse } from '../model/types';
import { defaultSections, type SectionCut } from '../drawing/projection';
import { fmtArea } from '../site/bearings';
import { setNorth } from '../site/place';
import { store, useStore } from './store';

const USES: RoomUse[] = ['living', 'sleeping', 'wet', 'service', 'circulation', 'work', 'retail', 'outdoor'];

function Num({ label, value, onChange, step = 0.05, min, unit = 'm', dp = 3 }: { label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; unit?: string; dp?: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="number" step={step} min={min}
        value={draft ?? Number(value.toFixed(dp))}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => { if (draft !== null && draft !== '' && Number.isFinite(Number(draft))) onChange(Number(draft)); setDraft(null); }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      />
      <em>{unit}</em>
    </label>
  );
}

function Properties() {
  const project = useStore((s) => s.project);
  const sel = useStore((s) => s.selection);
  const levelId = useStore((s) => s.levelId);
  const topo = useMemo(() => levelTopology(project, levelId), [project, levelId]);
  if (!sel) return <p className="muted">Select a wall, door, window or room. Pick a tool on the left to draw.</p>;

  if (sel.kind === 'wall') {
    const w = project.walls.find((x) => x.id === sel.id);
    if (!w) return null;
    const L = dist(w.a, w.b);
    const lvl = project.levels.find((l) => l.id === w.level)!;
    return (
      <div className="props">
        <h4>Wall {topo.exterior.has(w.id) ? '· exterior' : '· interior'}</h4>
        <Num label="Length" value={L} onChange={(v) => store.edit((p) => moveNode(p, w.level, w.b, add(w.a, mul(norm(sub(w.b, w.a)), Math.max(0.1, v)))))} />
        <Num label="Thickness" value={w.thickness} step={0.01} min={0.05} onChange={(v) => store.edit((p) => { p.walls.find((x) => x.id === w.id)!.thickness = Math.max(0.05, v); })} />
        <Num label="Height" value={w.height ?? lvl.height} onChange={(v) => store.edit((p) => { p.walls.find((x) => x.id === w.id)!.height = v; })} />
        <div className="btns">
          <button onClick={() => store.edit((p) => { const x = p.walls.find((q) => q.id === w.id)!; [x.a, x.b] = [x.b, x.a]; for (const o of p.openings) if (o.wall === x.id) o.offset = L - o.offset; })}>Reverse</button>
          <button className="danger" onClick={() => { store.edit((p) => deleteWall(p, w.id)); store.set({ selection: null }); }}>Delete</button>
        </div>
      </div>
    );
  }
  if (sel.kind === 'opening') {
    const o = project.openings.find((x) => x.id === sel.id);
    const w = o && project.walls.find((x) => x.id === o.wall);
    if (!o || !w) return null;
    const set = (patch: Partial<typeof o>) => store.edit((p) => {
      const x = p.openings.find((q) => q.id === o.id)!;
      Object.assign(x, patch);
      x.offset = clampOffset(x, w, x.offset);
    });
    return (
      <div className="props">
        <h4>{o.kind === 'door' ? 'Door' : 'Window'}</h4>
        <Num label="Width" value={o.width} onChange={(v) => set({ width: Math.max(0.3, v) })} />
        <Num label="Height" value={o.height} onChange={(v) => set({ height: Math.max(0.3, v) })} />
        <Num label="Sill" value={o.sill} onChange={(v) => set({ sill: Math.max(0, v) })} />
        <Num label="From wall start" value={o.offset - o.width / 2} onChange={(v) => set({ offset: v + o.width / 2 })} />
        {o.kind === 'window' && <Num label="Panels" value={o.panels ?? 1} step={1} min={1} unit="" onChange={(v) => set({ panels: Math.max(1, Math.round(v)) })} />}
        <div className="btns">
          {o.kind === 'door' && <select aria-label="Kind of door" value={o.style ?? 'swing'} onChange={(e) => { const style = e.target.value as 'swing' | 'slide' | 'overhead'; set(style === 'overhead' ? { style, width: Math.max(o.width, 2.44) } : { style, width: style === 'slide' ? Math.max(o.width, 1.8) : Math.min(o.width, 1.8) }); }}><option value="swing">Hinged</option><option value="slide">Glass slider</option><option value="overhead">Garage door</option></select>}
          {o.kind === 'door' && <button onClick={() => set({ hinge: o.hinge === 'end' ? 'start' : 'end' })}>Flip hinge</button>}
          {o.kind === 'door' && <button onClick={() => set({ swingSide: o.swingSide === 'right' ? 'left' : 'right' })}>Flip swing</button>}
          <button onClick={() => set({ kind: o.kind === 'door' ? 'window' : 'door', sill: o.kind === 'door' ? 0.9 : 0, height: o.kind === 'door' ? 1.4 : 2.1 })}>Make {o.kind === 'door' ? 'window' : 'door'}</button>
          <button className="danger" onClick={() => { store.edit((p) => { p.openings = p.openings.filter((x) => x.id !== o.id); }); store.set({ selection: null }); }}>Delete</button>
        </div>
      </div>
    );
  }
  const room = topo.rooms.find((r) => r.id === sel.id || r.tag?.id === sel.id);
  if (!room) return null;
  const ensureTag = (patch: { name?: string; use?: RoomUse }) => store.edit((p) => {
    let t = room.tag ? p.rooms.find((r) => r.id === room.tag!.id) : undefined;
    if (!t) { t = { id: `room_${Date.now().toString(36)}`, level: levelId, point: room.label, name: room.name }; p.rooms.push(t); }
    Object.assign(t, patch);
  });
  return (
    <div className="props">
      <h4>Room</h4>
      <label className="field"><span>Name</span><input defaultValue={room.name} key={room.id + room.name} onBlur={(e) => e.target.value && e.target.value !== room.name && ensureTag({ name: e.target.value })} /></label>
      <label className="field"><span>Use</span>
        <select value={room.use ?? guessUse(room.name)} onChange={(e) => ensureTag({ use: e.target.value as RoomUse })}>{USES.map((u) => <option key={u}>{u}</option>)}</select>
      </label>
      <dl className="facts">
        <dt>Net area</dt><dd>{room.netArea.toFixed(2)} m²</dd>
        <dt>Centre-line area</dt><dd>{room.area.toFixed(2)} m²</dd>
        <dt>Perimeter</dt><dd>{room.net.reduce((s, p, i) => s + dist(p, room.net[(i + 1) % room.net.length]), 0).toFixed(2)} m</dd>
      </dl>
      {room.tag && <div className="btns"><button className="danger" onClick={() => { store.edit((p) => { p.rooms = p.rooms.filter((r) => r.id !== room.tag!.id); }); store.set({ selection: null }); }}>Remove name</button></div>}
    </div>
  );
}

function Levels() {
  const project = useStore((s) => s.project);
  const levelId = useStore((s) => s.levelId);
  const levels = [...project.levels].sort((a, b) => b.elevation - a.elevation);
  return (
    <div className="levels">
      {levels.map((l) => (
        <div key={l.id} className={`level ${l.id === levelId ? 'on' : ''}`} onClick={() => store.set({ levelId: l.id, selection: null })}>
          <input value={l.name} onChange={(e) => store.edit((p) => { p.levels.find((x) => x.id === l.id)!.name = e.target.value; }, { coalesce: true })} onClick={(e) => e.stopPropagation()} />
          <span className="muted mono">{l.elevation >= 0 ? '+' : ''}{l.elevation.toFixed(2)}</span>
          <Num label="Floor to floor" value={l.height} onChange={(v) => store.edit((p) => { p.levels.find((x) => x.id === l.id)!.height = Math.max(2.2, v); restack(p); })} />
          {project.levels.length > 1 && <button className="link danger" onClick={(e) => { e.stopPropagation(); if (confirm(`Delete ${l.name} and everything on it?`)) store.edit((p) => deleteLevel(p, l.id)); }}>Delete</button>}
        </div>
      ))}
      <div className="btns">
        <button onClick={() => { let id = ''; store.edit((p) => { id = addLevelAbove(p, levelId, 'exterior'); }); store.set({ levelId: id }); }}>+ Level above (copy facade)</button>
        <button onClick={() => { let id = ''; store.edit((p) => { id = addLevelAbove(p, levelId, 'all'); }); store.set({ levelId: id }); }}>+ Duplicate level</button>
      </div>
    </div>
  );
}

function Schedule() {
  const project = useStore((s) => s.project);
  const levels = [...project.levels].sort((a, b) => a.elevation - b.elevation);
  let total = 0;
  const rows = levels.map((l) => {
    const rooms = levelTopology(project, l.id).rooms;
    const sum = rooms.reduce((s, r) => s + r.netArea, 0);
    total += sum;
    return { l, rooms, sum };
  });
  return (
    <div className="schedule">
      {rows.map(({ l, rooms, sum }) => (
        <table key={l.id}>
          <thead><tr><th>{l.name}</th><th className="num">{sum.toFixed(1)} m²</th></tr></thead>
          <tbody>
            {rooms.map((r) => (
              <tr key={r.id} onClick={() => store.set({ levelId: l.id, view: 'plan', selection: { kind: 'room', id: r.id } })}>
                <td>{r.name}</td><td className="num">{r.netArea.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ))}
      <p className="total">Total net internal area <strong>{total.toFixed(1)} m²</strong></p>
    </div>
  );
}

function Checks() {
  const project = useStore((s) => s.project);
  const issues = useMemo(() => validate(project), [project]);
  if (!issues.length) return <p className="ok">✓ No problems found: every room is reachable and all openings fit their walls.</p>;
  return (
    <ul className="issues">
      {issues.map((i, k) => (
        <li key={k} className={i.severity} onClick={() => store.set(i.level ? { levelId: i.level, view: 'plan' } : { view: 'site' })}>{i.message}</li>
      ))}
    </ul>
  );
}

function SiteAndSections({ onLot }: { onLot: () => void }) {
  const project = useStore((s) => s.project);
  const cuts = useStore((s) => s.sectionCuts) ?? defaultSections(project);
  const b = project.site.boundary;
  const xs = b.map((p) => p[0]), ys = b.map((p) => p[1]);
  const setCut = (i: number, patch: Partial<SectionCut>) => store.set({ sectionCuts: cuts.map((c, k) => (k === i ? { ...c, ...patch } : c)) });
  return (
    <div className="props">
      <h4>Site</h4>
      <div className="btns" style={{ margin: '0 0 10px' }}>
        <button onClick={onLot}>{project.site.surveyed ? 'Change the lot…' : 'Use your real lot…'}</button>
        <button onClick={() => store.set({ view: 'site' })}>Site view</button>
      </div>
      {project.site.surveyed && <p className="muted">{fmtArea(Math.abs(signedArea(b)))}</p>}
      {!project.site.surveyed && <Num label="Plot width" value={Math.max(...xs) - Math.min(...xs)} onChange={(v) => store.edit((p) => { const x0 = Math.min(...xs); p.site.boundary = p.site.boundary.map(([x, y]) => [x > x0 + 1e-6 ? x0 + v : x, y]); })} />}
      {!project.site.surveyed && <Num label="Plot depth" value={Math.max(...ys) - Math.min(...ys)} onChange={(v) => store.edit((p) => { const y0 = Math.min(...ys); p.site.boundary = p.site.boundary.map(([x, y]) => [x, y > y0 + 1e-6 ? y0 + v : y]); })} />}
      <Num label="North (clockwise)" value={project.site.north} step={1} unit="°" onChange={(v) => store.edit((p) => setNorth(p, v))} />
      <Num label="Setback" value={project.site.setback ?? 0} step={0.1} min={0} onChange={(v) => store.edit((p) => { p.site.setback = Math.max(0, v) || undefined; })} />
      <Num label="Latitude" value={project.site.latitude ?? 0} step={0.0001} dp={6} unit="°" onChange={(v) => store.edit((p) => { p.site.latitude = v; })} />
      <Num label="Longitude" value={project.site.longitude ?? 0} step={0.0001} dp={6} unit="°" onChange={(v) => store.edit((p) => { p.site.longitude = v; })} />
      <h4>Section cuts</h4>
      {cuts.map((c, i) => (
        <div key={c.id} className="cut">
          <strong>{c.name}</strong>
          <select value={c.axis} onChange={(e) => setCut(i, { axis: e.target.value as 'x' | 'y' })}><option value="y">East–west</option><option value="x">North–south</option></select>
          <Num label="Position" value={c.at} onChange={(v) => setCut(i, { at: v })} />
          <button className="link" onClick={() => setCut(i, { look: c.look === 1 ? -1 : 1 })}>Look {c.axis === 'y' ? (c.look === 1 ? 'north' : 'south') : c.look === 1 ? 'east' : 'west'}</button>
        </div>
      ))}
    </div>
  );
}

const ENDS: Record<RoofEnd, string> = { gable: 'Gable', hip: 'Hip', join: 'Runs into next roof' };

function RoofTab() {
  const project = useStore((s) => s.project);
  const roofs = project.roofs ?? [], first = roofs[0], f = project.finish ?? {};
  const [note, setNote] = useState('');
  const kind = !roofs.length ? 'flat' : roofs.every((r) => !r.ends.includes('gable')) ? 'hip' : roofs.every((r) => !r.ends.includes('hip')) ? 'gable' : 'mixed';
  const cover = (end: 'gable' | 'hip') => {
    const made = autoRoofs(project, end, first?.pitch, first?.overhang);
    if (!made?.length) { setNote(project.walls.length ? 'Sloped roofs need square corners for now. This building has a slanted or loose outside wall.' : 'Draw or generate a building first.'); return; }
    setNote('');
    store.edit((p) => { p.roofs = made; });
  };
  const set = (id: string, patch: Partial<Roof>) => store.edit((p) => { Object.assign(p.roofs!.find((r) => r.id === id)!, patch); });
  const all = (patch: Partial<Roof>) => store.edit((p) => { for (const r of p.roofs ?? []) Object.assign(r, patch); });
  const colour = (key: 'siding' | 'roof' | 'trim' | 'garageDoor', label: string, now: string) => (
    <label className="field"><span>{label}</span><input type="color" value={f[key] ?? now} onChange={(e) => store.edit((p) => { p.finish = { ...p.finish, [key]: e.target.value }; }, { coalesce: true })} /></label>
  );
  return (
    <div className="props">
      <h4>Roof</h4>
      <div className="btns" style={{ margin: '0 0 10px' }}>
        <button className={kind === 'flat' ? 'on' : ''} onClick={() => { setNote(''); store.edit((p) => { delete p.roofs; }); }}>Flat</button>
        <button className={kind === 'gable' ? 'on' : ''} onClick={() => cover('gable')}>Gable</button>
        <button className={kind === 'hip' ? 'on' : ''} onClick={() => cover('hip')}>Hip</button>
      </div>
      {note && <p className="muted" role="alert">{note}</p>}
      {first && <>
        <Num label="Pitch, all" value={first.pitch * 12} step={0.5} min={0.5} unit="in 12" dp={1} onChange={(v) => all({ pitch: Math.min(24, Math.max(0.5, v)) / 12 })} />
        <Num label="Overhang, all" value={first.overhang} step={0.05} min={0} onChange={(v) => all({ overhang: Math.max(0, v) })} />
        <p className="muted">Highest ridge {topOf(project).toFixed(2)} m above the floor. Moved a wall? Press Gable or Hip again to fit the roof to it.</p>
        {roofs.map((r) => {
          const names = r.ridge === 'x' ? ['West end', 'East end'] : ['South end', 'North end'];
          return (
            <div key={r.id} className="roof">
              <h4>{r.name}</h4>
              <Num label="Pitch" value={r.pitch * 12} step={0.5} min={0.5} unit="in 12" dp={1} onChange={(v) => set(r.id, { pitch: Math.min(24, Math.max(0.5, v)) / 12 })} />
              <Num label="Wall top" value={r.eave} step={0.05} min={1} onChange={(v) => set(r.id, { eave: Math.max(1, v) })} />
              <label className="field"><span>Ridge runs</span><select value={r.ridge} onChange={(e) => set(r.id, { ridge: e.target.value as 'x' | 'y' })}><option value="x">East–west</option><option value="y">North–south</option></select></label>
              {([0, 1] as const).map((i) => (
                <label className="field" key={i}><span>{names[i]}</span>
                  <select value={r.ends[i] === 'gable' && r.glass?.[i] ? 'glass' : r.ends[i]} onChange={(e) => {
                    const ends = [...r.ends] as Roof['ends'], glass = [...(r.glass ?? [false, false])] as [boolean, boolean], v = e.target.value;
                    glass[i] = v === 'glass'; ends[i] = v === 'glass' ? 'gable' : (v as RoofEnd);
                    set(r.id, { ends, glass });
                  }}>{(Object.keys(ENDS) as RoofEnd[]).map((k) => <option key={k} value={k}>{ENDS[k]}</option>)}<option value="glass">Glass gable</option></select>
                </label>
              ))}
              <label className="field"><span>Vaulted ceiling</span><input type="checkbox" checked={!!r.vaulted} onChange={(e) => set(r.id, { vaulted: e.target.checked || undefined })} /></label>
            </div>
          );
        })}
      </>}
      <h4>Outside colours</h4>
      {colour('siding', 'Siding', '#e9e4da')}
      {colour('roof', 'Roof', '#4a4d50')}
      {colour('trim', 'Windows and trim', '#3c3f42')}
      {colour('garageDoor', 'Garage door', '#d9d6cf')}
      <label className="field"><span>Siding pattern</span><select value={f.pattern ?? 'plain'} onChange={(e) => store.edit((p) => { p.finish = { ...p.finish, pattern: e.target.value as 'lap' | 'board' | 'plain' }; })}><option value="plain">Plain</option><option value="lap">Clapboard</option><option value="board">Board and batten</option></select></label>
      <p className="muted">The pattern shows in Unreal.</p>
    </div>
  );
}

const TABS = { Properties, Levels, Roof: RoofTab, Schedule, Checks, Site: SiteAndSections } as const;

export function Inspector({ onLot }: { onLot: () => void }) {
  const [tab, setTab] = useState<keyof typeof TABS>('Properties');
  const project = useStore((s) => s.project);
  const count = useMemo(() => validate(project).length, [project]);
  const Body: React.ComponentType<{ onLot: () => void }> = TABS[tab];
  return (
    <aside className="inspector">
      <nav>
        {(Object.keys(TABS) as (keyof typeof TABS)[]).map((t) => (
          <button key={t} className={t === tab ? 'on' : ''} onClick={() => setTab(t)}>
            {t}{t === 'Checks' && count > 0 ? <span className="badge">{count}</span> : null}
          </button>
        ))}
      </nav>
      <div className="inspector-body"><Body onLot={onLot} /></div>
    </aside>
  );
}
