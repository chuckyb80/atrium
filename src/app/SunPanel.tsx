import { useEffect, useMemo, useRef, useState } from 'react';
import type { Project } from '../model/types';
import { wind } from '../site/bearings';
import { clock, clockToDate, guessZone, sunDay, sunPosition, type Sun } from '../site/sun';
import { store, today, useStore, type State } from './store';

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const zoneOf = (p: Project) => p.site.timeZone ?? (p.site.longitude === undefined ? localZone() : guessZone(p.site.longitude, localZone()));

/** Sun at the site for the study's date and time, or null when it is off or the place is unknown. */
export function studySun(project: Project, sun: State['sun']): Sun | null {
  const { latitude, longitude } = project.site;
  if (!sun.on || latitude === undefined || longitude === undefined || !/^\d{4}-\d\d-\d\d$/.test(sun.day)) return null;
  return sunPosition(clockToDate(sun.day, sun.minutes, zoneOf(project)), latitude, longitude);
}

const ZONES = (() => { try { return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone'); } catch { return []; } })();

export function SunPanel() {
  const project = useStore((s) => s.project);
  const sun = useStore((s) => s.sun);
  const { latitude, longitude } = project.site;
  const zone = zoneOf(project);
  const known = latitude !== undefined && longitude !== undefined;
  const valid = /^\d{4}-\d\d-\d\d$/.test(sun.day);
  const day = useMemo(() => (known && valid ? sunDay(sun.day, latitude, longitude, zone) : null), [known, valid, sun.day, latitude, longitude, zone]);
  const now = studySun(project, sun);
  const [playing, setPlaying] = useState(false);
  const [draft, setDraft] = useState({ lat: '', lon: '' });
  const set = (p: Partial<State['sun']>) => store.set({ sun: { ...store.get().sun, ...p } });
  const year = sun.day.slice(0, 4) || today().slice(0, 4);

  const span = useRef({ from: 0, to: 1440 });
  span.current = { from: day?.rise ?? 0, to: day?.set && day.set > (day.rise ?? 0) ? day.set : 1440 };
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const { from, to } = span.current;
    let t = store.get().sun.minutes;
    if (t < from || t >= to - 5) t = from;
    // A whole day in about ten seconds.
    const tick = (at: number) => { t += ((at - last) / 10000) * (to - from); last = at; if (t >= to) { set({ minutes: Math.round(to) }); setPlaying(false); return; } set({ minutes: Math.round(t) }); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  if (!sun.on) return <button className="sun-toggle" onClick={() => set({ on: true })}>☀ Sun study</button>;
  const place = () => {
    const la = Number(draft.lat), lo = Number(draft.lon);
    if (draft.lat === '' || draft.lon === '' || !(Math.abs(la) <= 90) || !(Math.abs(lo) <= 180)) return;
    store.edit((p) => { p.site.latitude = la; p.site.longitude = lo; });
  };
  return (
    <div className="sun-panel">
      <div className="sun-head"><strong>☀ Sun study</strong><span className="spacer" /><button className="link" onClick={() => { setPlaying(false); set({ on: false }); }}>Close</button></div>
      {!known ? (
        <>
          <p>Where is the building? Shadows depend on it.</p>
          <div className="sun-row">
            <input aria-label="Latitude" placeholder="Latitude, e.g. 44.65" value={draft.lat} onChange={(e) => setDraft({ ...draft, lat: e.target.value })} />
            <input aria-label="Longitude" placeholder="Longitude, e.g. -63.57" value={draft.lon} onChange={(e) => setDraft({ ...draft, lon: e.target.value })} />
            <button className="primary" onClick={place}>Set</button>
          </div>
          <p className="muted">Or open a map file of your lot in the Site view. West is negative.</p>
        </>
      ) : (
        <>
          <div className="sun-row">
            <input type="date" aria-label="Date" value={sun.day} onChange={(e) => set({ day: e.target.value })} />
            {([['Jun 21', '06-21'], ['Sep 22', '09-22'], ['Dec 21', '12-21']] as const).map(([n, d]) => <button key={d} className={sun.day.endsWith(d) ? 'on' : ''} onClick={() => set({ day: `${year}-${d}` })}>{n}</button>)}
          </div>
          <div className="sun-row">
            <button aria-label={playing ? 'Pause' : 'Play the day'} title="Play the day" onClick={() => setPlaying(!playing)}>{playing ? '❚❚' : '▶'}</button>
            <input type="range" aria-label="Time of day" min={0} max={1435} step={5} value={sun.minutes} onChange={(e) => { setPlaying(false); set({ minutes: Number(e.target.value) }); }} />
            <output className="mono">{clock(sun.minutes)}</output>
          </div>
          {now && <p>{now.elevation > -0.833 ? `Sun in the ${wind(now.azimuth)}, ${Math.max(0, now.elevation).toFixed(0)}° above the horizon` : 'The sun is down'}</p>}
          {day && <p className="muted">{day.always ? (day.always === 'up' ? 'The sun stays up all day' : 'The sun does not rise') : `Sunrise ${day.rise !== undefined ? clock(day.rise) : 'none'}, sunset ${day.set !== undefined ? clock(day.set) : 'none'}, ${Math.floor(day.hours)} h ${Math.round((day.hours % 1) * 60)} min of daylight`}</p>}
          <label className="sun-row muted">Clock <input list="zones" aria-label="Time zone" defaultValue={zone} key={zone} onBlur={(e) => { const v = e.target.value.trim(); if (v === zone) return; try { new Intl.DateTimeFormat('en', { timeZone: v }); store.edit((p) => { p.site.timeZone = v; }); } catch { e.target.value = zone; } }} /></label>
          <datalist id="zones">{ZONES.map((z) => <option key={z} value={z} />)}</datalist>
          {!project.site.timeZone && zone !== localZone() && <p className="warn">This computer's clock is from another part of the world, so the time zone is a guess from the longitude, without daylight saving. Pick the right one above.</p>}
          <p className="muted">Flat ground, no trees or hills.</p>
        </>
      )}
    </div>
  );
}
