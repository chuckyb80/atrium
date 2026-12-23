// Opens map files: KML (Google Earth), GPX (GPS and drone apps), GeoJSON (GIS) and
// Lot Mapper projects. Everything stays on this computer; no map service is contacted.
import type { Vec2 } from '../model/types';

export type LonLat = [number, number];
export interface GeoShape {
  name: string;
  kind: 'area' | 'line' | 'point';
  coords: LonLat[];
  /** The line ends where it starts, so it could be a lot line. */
  closed: boolean;
  /** Ground height above sea level, metres (points). */
  elevation?: number;
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e: string) =>
  e[0] === '#' ? String.fromCodePoint(Number(e[1] === 'x' || e[1] === 'X' ? `0${e.slice(1)}` : e.slice(1)) || 0xfffd) : entities[e.toLowerCase()] ?? m).trim();
const tag = (s: string, t: string) => { const m = new RegExp(`<(?:\\w+:)?${t}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${t}>`, 'i').exec(s); return m ? m[1] : undefined; };
const blocks = (s: string, t: string) => [...s.matchAll(new RegExp(`<(?:\\w+:)?${t}(\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${t}>`, 'gi'))].map((m) => ({ attrs: m[1] ?? '', body: m[2] }));

const ok = (c: number[]) => c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90;
const same = (a: LonLat, b: LonLat) => Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;

function shape(name: string, kind: GeoShape['kind'], raw: number[][], elevation?: number): GeoShape | null {
  const coords = raw.filter(ok).map((c) => [c[0], c[1]] as LonLat).filter((c, i, a) => i === 0 || !same(c, a[i - 1]));
  if (!coords.length || (kind !== 'point' && coords.length < 2)) return null;
  const closed = kind === 'area' || (coords.length > 3 && same(coords[0], coords.at(-1)!));
  if (closed && coords.length > 1 && same(coords[0], coords.at(-1)!)) coords.pop();
  return { name: name || (kind === 'area' ? 'Area' : kind === 'line' ? 'Line' : 'Point'), kind, coords, closed, ...(elevation !== undefined && Number.isFinite(elevation) ? { elevation } : {}) };
}

function kml(text: string): GeoShape[] {
  const out: (GeoShape | null)[] = [];
  const tuples = (s: string) => s.trim().split(/\s+/).map((c) => c.split(',').map(Number));
  for (const { body } of blocks(text, 'Placemark')) {
    const name = decode(tag(body, 'name') ?? '');
    // Several phone apps put the ground height in the description and leave the third coordinate at 0.
    const said = /elevation\s*:?\s*(-?\d+(?:\.\d+)?)\s*m\b/i.exec(tag(body, 'description') ?? '');
    for (const p of blocks(body, 'Polygon')) out.push(shape(name, 'area', tuples(tag(tag(p.body, 'outerBoundaryIs') ?? p.body, 'coordinates') ?? '')));
    for (const l of blocks(body, 'LineString')) out.push(shape(name, 'line', tuples(tag(l.body, 'coordinates') ?? '')));
    for (const p of blocks(body, 'Point')) {
      const c = tuples(tag(p.body, 'coordinates') ?? '');
      out.push(shape(name, 'point', c.slice(0, 1), said ? Number(said[1]) : c[0]?.[2] || undefined));
    }
  }
  return out.filter((s): s is GeoShape => !!s);
}

function gpx(text: string): GeoShape[] {
  const at = (attrs: string) => ['lon', 'lat'].map((k) => Number(new RegExp(`\\b${k}\\s*=\\s*["']([^"']+)["']`, 'i').exec(attrs)?.[1]));
  // A point may be written <trkpt .../> with nothing inside.
  const pts = (s: string, t: string) => [...s.matchAll(new RegExp(`<${t}(\\s[^>]*?)(?:/>|>([\\s\\S]*?)</${t}>)`, 'gi'))].map((m) => ({ c: at(m[1]), body: m[2] ?? '' }));
  const out: (GeoShape | null)[] = [];
  for (const p of pts(text, 'wpt')) { const e = tag(p.body, 'ele'); out.push(shape(decode(tag(p.body, 'name') ?? ''), 'point', [p.c], e === undefined ? undefined : Number(e))); }
  for (const r of blocks(text, 'rte')) out.push(shape(decode(tag(r.body.replace(/<rtept[\s\S]*$/i, ''), 'name') ?? 'Route'), 'line', pts(r.body, 'rtept').map((p) => p.c)));
  for (const t of blocks(text, 'trk')) {
    const name = decode(tag(t.body.replace(/<trkseg[\s\S]*$/i, ''), 'name') ?? 'Track');
    for (const seg of blocks(t.body, 'trkseg')) out.push(shape(name, 'line', pts(seg.body, 'trkpt').map((p) => p.c)));
  }
  return out.filter((s): s is GeoShape => !!s);
}

interface Json { [k: string]: unknown }
function geojson(root: Json): GeoShape[] {
  const out: (GeoShape | null)[] = [];
  const walk = (g: Json | null | undefined, name: string) => {
    if (!g) return;
    const c = g.coordinates as never;
    switch (g.type) {
      case 'FeatureCollection': for (const f of (g.features as Json[]) ?? []) walk(f, name); break;
      case 'Feature': { const p = (g.properties ?? {}) as Json; walk(g.geometry as Json, String(p.name ?? p.Name ?? p.NAME ?? p.title ?? p.id ?? name)); break; }
      case 'GeometryCollection': for (const x of (g.geometries as Json[]) ?? []) walk(x, name); break;
      case 'Point': out.push(shape(name, 'point', [c], (c as number[])[2])); break;
      case 'MultiPoint': for (const p of c as number[][]) out.push(shape(name, 'point', [p], p[2])); break;
      case 'LineString': out.push(shape(name, 'line', c)); break;
      case 'MultiLineString': for (const l of c as number[][][]) out.push(shape(name, 'line', l)); break;
      case 'Polygon': out.push(shape(name, 'area', (c as number[][][])[0] ?? [])); break;
      case 'MultiPolygon': for (const p of c as number[][][][]) out.push(shape(name, 'area', p[0] ?? [])); break;
    }
  };
  walk(root, '');
  return out.filter((s): s is GeoShape => !!s);
}

function lotMapper(j: Json): GeoShape[] {
  if (Number(j.formatVersion ?? 1) > 1) throw new Error('This Lot Mapper file is newer than Atrium knows how to read. Update Atrium.');
  const ll = (p: { lat: number; lng: number }) => [p.lng, p.lat];
  const extras = (j.extras ?? {}) as { surveyPoints?: { label?: string; pt: { lat: number; lng: number } }[] };
  const outline = (j.lotOutline as { polygon?: { lat: number; lng: number }[] })?.polygon ?? [];
  return [
    shape(`${(j.project as Json)?.name ?? 'Lot'} (lot outline)`, 'area', outline.map(ll)),
    ...(extras.surveyPoints ?? []).map((p) => shape(p.label ?? '', 'point', [ll(p.pt)])),
  ].filter((s): s is GeoShape => !!s && (s.kind === 'point' || s.coords.length >= 3));
}

export function parseGeoFile(text: string): GeoShape[] {
  const t = text.replace(/^\uFEFF/, '').trimStart();
  let shapes: GeoShape[];
  if (t.startsWith('{')) {
    const j = JSON.parse(t) as Json;
    shapes = j.schema === 'lot-mapper-project-v1' ? lotMapper(j) : geojson(j);
  } else if (/<kml[\s>]/i.test(t)) shapes = kml(t);
  else if (/<gpx[\s>]/i.test(t)) shapes = gpx(t);
  else if (t.startsWith('PK')) throw new Error('This is a zipped KMZ file. In Google Earth, save the place as KML instead.');
  else throw new Error('Atrium can read KML, GPX, GeoJSON and Lot Mapper (.lotmapper.json) files.');
  if (!shapes.length) throw new Error('No points, lines or areas were found in this file.');
  return shapes;
}

// WGS84 ellipsoid.
const A = 6378137, E2 = 0.00669437999014;
/** Metres per degree of latitude and longitude. Flat-ground error across a 1 km lot is about a centimetre. */
function degreeSize(lat: number) {
  const p = (lat * Math.PI) / 180, w = Math.sqrt(1 - E2 * Math.sin(p) ** 2);
  return { lat: ((A * (1 - E2)) / w ** 3) * (Math.PI / 180), lon: (A / w) * Math.cos(p) * (Math.PI / 180) };
}
export function toGround(c: LonLat, ref: LonLat): Vec2 {
  const d = degreeSize((c[1] + ref[1]) / 2);
  return [(c[0] - ref[0]) * d.lon, (c[1] - ref[1]) * d.lat];
}
export function toLonLat(p: Vec2, ref: LonLat): LonLat {
  let lat = ref[1];
  for (let i = 0; i < 3; i++) lat = ref[1] + p[1] / degreeSize((lat + ref[1]) / 2).lat;
  return [ref[0] + p[0] / degreeSize((lat + ref[1]) / 2).lon, lat];
}

/** Shapes that could be the lot line, likeliest first: named like a lot line, then by size. */
export function lotCandidates(shapes: GeoShape[]): { shape: GeoShape; area: number }[] {
  const score = (n: string) => (/\b(?:property|parcel|lot)\b.*\b(?:line|boundary|outline)\b|\bproperty\b|\bparcel\b|\bboundary\b|\blot\b/i.test(n) ? 1 : 0) - (/\b(?:inside|loop|walk|trail|path|buffer|setback|offset|easement)\b/i.test(n) ? 2 : 0);
  return shapes.filter((s) => s.closed && s.coords.length >= 3).map((s) => {
    const g = s.coords.map((c) => toGround(c, s.coords[0]));
    const area = Math.abs(g.reduce((a, p, i) => { const q = g[(i + 1) % g.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
    return { shape: s, area };
  }).filter((c) => c.area > 1).sort((a, b) => score(b.shape.name) - score(a.shape.name) || b.area - a.area);
}
