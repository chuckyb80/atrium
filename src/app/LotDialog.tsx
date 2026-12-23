import { useMemo, useState } from 'react';
import { boxAdd, emptyBox, signedArea } from '../model/geometry';
import type { Vec2 } from '../model/types';
import { WATER } from '../drawing/site';
import { fmtArea, FT, SQFT } from '../site/bearings';
import { closure, parseDeed, type LengthUnit } from '../site/deed';
import { lotCandidates, parseGeoFile, type GeoShape } from '../site/geo';
import { combineLots, lotFromDeed, lotFromShapes, placeLot, type Lot } from '../site/place';
import { pickFile } from './download';
import { store, useStore } from './store';

const SAMPLE = `N 12°30'00" E  150.00 ft
S 77°30'00" E  90.00 ft
S 12°30'00" W  150.00 ft
N 77°30'00" W  90.00 ft`;

function Preview({ lot }: { lot: Lot }) {
  const W = 330, H = 250, b = lot.ring.reduce(boxAdd, emptyBox());
  const s = Math.min((W - 60) / Math.max(1, b.maxX - b.minX), (H - 30) / Math.max(1, b.maxY - b.minY));
  const X = (p: Vec2) => `${(W - 30 - (b.maxX - b.minX) * s) / 2 + (p[0] - b.minX) * s} ${(H + (b.maxY - b.minY) * s) / 2 - (p[1] - b.minY) * s}`;
  const d = (pts: Vec2[], close: boolean) => `M${pts.map(X).join('L')}${close ? 'Z' : ''}`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="lot-preview" role="img" aria-label="Shape of the lot, north up">
      <path d={d(lot.ring, true)} fill="#eef3ea" stroke="#b3261e" strokeWidth="1.6" strokeLinejoin="round" />
      {lot.features?.filter((f) => f.kind !== 'point').map((f) => <path key={f.id} d={d(f.points, f.kind === 'area')} fill="none" stroke={WATER.test(f.name) ? '#3f7fbf' : '#8b877e'} strokeWidth="1.2" />)}
      <path d="M314 12l5 13-5-3-5 3z" fill="#232323" /><text x="314" y="36" fontSize="10" textAnchor="middle" fontWeight="700">N</text>
    </svg>
  );
}

/** Reads the real lot from a deed, a map file, or both (shape from the deed, position from the file). */
export function LotDialog({ onClose }: { onClose: () => void }) {
  const project = useStore((s) => s.project);
  const was = project.site.deed;
  const [text, setText] = useState(was?.text ?? '');
  const [unit, setUnit] = useState<LengthUnit>(was?.unit ?? 'ft');
  const [turn, setTurn] = useState(was?.turn ?? 0);
  const [file, setFile] = useState<{ name: string; shapes: GeoShape[] } | null>(null);
  const [pick, setPick] = useState(0);
  const [extras, setExtras] = useState(true);
  const [error, setError] = useState('');

  const deed = useMemo(() => (text.trim() ? parseDeed(text, unit, turn) : null), [text, unit, turn]);
  const options = useMemo(() => (file ? lotCandidates(file.shapes) : []), [file]);
  const deedOk = !!deed && deed.courses.length >= 3 && deed.problems.length === 0;
  const others = file ? file.shapes.filter((s) => s !== options[pick]?.shape) : [];

  const lot = useMemo<(Lot & { turn?: number; worst?: number }) | null>(() => {
    const fromDeed = deedOk ? lotFromDeed(deed, { text, unit, turn }) : null;
    const mapped = options[pick] ? lotFromShapes(options[pick].shape, extras ? others : []) : null;
    return fromDeed && mapped ? combineLots(fromDeed, mapped) : fromDeed ?? mapped;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deed, options, pick, extras]);

  async function open() {
    const f = await pickFile('.kml,.gpx,.geojson,.json');
    if (!f) return;
    try {
      const shapes = parseGeoFile(await f.text());
      if (!lotCandidates(shapes).length) throw new Error('This file has no closed line or area that could be a lot.');
      setFile({ name: f.name, shapes }); setPick(0); setError('');
    } catch (e) { setFile(null); setError(e instanceof SyntaxError ? 'This file is damaged or not a map file.' : (e as Error).message); }
  }
  function use() {
    if (!lot) return;
    store.edit((p) => placeLot(p, lot));
    store.set({ view: 'site', selection: null, status: `Lot set: ${fmtArea(Math.abs(signedArea(lot.ring)))}` });
    window.dispatchEvent(new Event('atrium:fit'));
    onClose();
  }

  const c = deed && closure(deed);
  const stated = deed?.statedArea, off = stated ? Math.abs(deed.area - stated) / stated : 0;
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal lot-modal" role="dialog" aria-label="Your lot" onClick={(e) => e.stopPropagation()}>
        <h2>Your lot</h2>
        <p className="muted">Use the deed for the exact shape, a map file for where it is, or both. Nothing leaves this computer.</p>
        <div className="lot-cols">
          <div>
            <label className="lot-label" htmlFor="deed">Deed or survey bearings</label>
            <textarea id="deed" rows={9} value={text} spellCheck={false} onChange={(e) => setText(e.target.value)} placeholder={`Paste the legal description, or one line per side:\n\n${SAMPLE}`} />
            <div className="lot-row">
              <label>Lengths without a unit are <select value={unit} onChange={(e) => setUnit(e.target.value as LengthUnit)}><option value="ft">feet</option><option value="m">metres</option></select></label>
              <label title="Old deeds often use magnetic north. Leave this at 0 if you add a map file: Atrium then works it out.">Turn bearings by <input type="number" step={0.1} value={turn} onChange={(e) => setTurn(Number(e.target.value) || 0)} />°</label>
              {!text && <button className="link" onClick={() => setText(SAMPLE)}>Try an example</button>}
            </div>
            <label className="lot-label">Map file <span className="muted">(optional)</span></label>
            <div className="lot-row">
              <button onClick={open}>{file ? 'Open another…' : 'Open a map file…'}</button>
              <span className="muted">{file ? file.name : 'KML, GPX, GeoJSON or Lot Mapper'}</span>
            </div>
            {options.length > 0 && (
              <fieldset className="lot-options">
                <legend>Which one is the lot line?</legend>
                {options.slice(0, 8).map((o, i) => <label key={i}><input type="radio" name="lot" checked={pick === i} onChange={() => setPick(i)} /> {o.shape.name} <span className="muted">{fmtArea(o.area)}</span></label>)}
              </fieldset>
            )}
            {others.length > 0 && <label className="lot-row"><input type="checkbox" checked={extras} onChange={(e) => setExtras(e.target.checked)} /> Bring in the other {others.length} lines, areas and points too</label>}
            {error && <p className="bad">{error}</p>}
          </div>
          <div aria-live="polite">
            {lot ? <Preview lot={lot} /> : <div className="lot-preview empty">The lot will be drawn here</div>}
            {lot && <p className="lot-area">{fmtArea(Math.abs(signedArea(lot.ring)))}</p>}
            {deed && c && deed.courses.length > 0 && (
              <ul className="lot-notes">
                <li>{deed.courses.length} sides, {deed.perimeter.toFixed(1)} m round</li>
                {deed.courses.length > 2 && <li className={c.grade === 'good' ? 'ok' : c.grade === 'fair' ? 'warn' : 'bad'}>
                  {c.grade === 'good' ? `Closes: the ends meet within ${(deed.gap * 1000).toFixed(0)} mm` : `The ends miss by ${deed.gap.toFixed(2)} m (${(deed.gap / FT).toFixed(1)} ft)${c.grade === 'poor' ? '. Check for a mistyped or missing side.' : ', about 1 in ' + Math.round(c.ratio).toLocaleString('en-CA')}`}
                </li>}
                {stated && <li className={off < 0.002 ? 'ok' : off < 0.02 ? 'warn' : 'bad'}>The deed says {Math.round(stated / SQFT).toLocaleString('en-CA')} sq ft; these bearings give {Math.round(deed.area / SQFT).toLocaleString('en-CA')}</li>}
                {lot?.worst !== undefined && <li className={lot.worst < 1 ? 'ok' : lot.worst < 5 ? 'warn' : 'bad'}>
                  {lot.worst < 5 ? `Deed and map file agree within ${lot.worst.toFixed(2)} m` : `Deed and map file differ by up to ${lot.worst.toFixed(1)} m. Is that the right shape?`}
                  {Math.abs(lot.turn ?? 0) > 0.05 && ` after turning the deed ${Math.abs(lot.turn!).toFixed(1)}° ${lot.turn! > 0 ? 'clockwise' : 'counter-clockwise'}`}
                </li>}
                {deed.problems.map((p, i) => <li key={`p${i}`} className="bad">{p}</li>)}
                {deed.notes.map((p, i) => <li key={`n${i}`} className="muted">{p}</li>)}
              </ul>
            )}
            {file && deed && !deedOk && <p className="warn">The deed isn't complete yet, so this is the map file's shape.</p>}
          </div>
        </div>
        <div className="modal-foot">
          <span className="muted">A planning aid, not a legal survey.</span>
          <span className="spacer" />
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!lot} onClick={use}>Use this lot</button>
        </div>
      </div>
    </div>
  );
}
