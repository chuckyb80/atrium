// Reads the legal description of a lot ("thence N 41 degrees 22 minutes 9 seconds E
// a distance of 318.46 feet...") or a plain list of bearings and distances, walks the
// boundary, and reports how well it closes. Nothing is dropped silently: anything
// that looked like a call but could not be read comes back in `problems`.
import { signedArea } from '../model/geometry';
import type { Vec2 } from '../model/types';
import { ACRE, azOf, azVec, FT, mod360, quadrant } from './bearings';

export type LengthUnit = 'ft' | 'm';

export interface Course {
  /** 1-based position in the description. */
  n: number;
  azimuth: number;
  /** Straight-line length from corner to corner, metres (the chord for a curve). */
  length: number;
  arc?: { radius: number; length: number; side?: 'left' | 'right' };
  /** The direction was not stated and was worked out from the gap in the boundary. */
  fitted?: boolean;
  text: string;
}

export interface Deed {
  courses: Course[];
  /** Corners in metres east and north of the first one; curves are split into short chords. */
  points: Vec2[];
  /** Index in `points` where each course starts. */
  starts: number[];
  /** Distance between the last corner and the first, metres. */
  gap: number;
  perimeter: number;
  area: number;
  /** Area written in the text, m². */
  statedArea?: number;
  problems: string[];
  notes: string[];
}

const NUM = String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)`;
const toNum = (s: string) => Number(s.replace(/,/g, ''));

const UNITS: [RegExp, number][] = [
  [/^(?:feet|foot|ft|')$/i, FT],
  [/^(?:met(?:er|re)s?|m)$/i, 1],
  [/^(?:chains?|ch)$/i, 66 * FT],
  [/^(?:links?|lks?)$/i, 0.66 * FT],
  [/^(?:rods?|poles?|perch(?:es)?)$/i, 16.5 * FT],
  [/^(?:yards?|yds?)$/i, 3 * FT],
  [/^(?:inch(?:es)?|in|")$/i, FT / 12],
];
const WORDS = String.raw`feet|foot|ft|met(?:er|re)s?|m|chains?|ch|links?|lks?|rods?|poles?|perch(?:es)?|yards?|yds?`;
const UNIT = String.raw`((?:${WORDS})(?![a-z0-9])|')\.?`;
// Inches only ever follow feet; on their own, "Lot 10 in Block B" would read as ten inches.
const SMALLER = String.raw`((?:${WORDS}|inch(?:es)?|in)(?![a-z0-9])|'|")\.?`;
const unitSize = (u: string) => UNITS.find(([re]) => re.test(u))?.[1] ?? 1;

const QUADRANT = /(?<![a-z])(north|south|n|s)\.?\s*(\d+(?:\.\d+)?)\s*(?:°|-|\s)?\s*(?:(\d+(?:\.\d+)?)\s*(?:'|-|\s)?\s*(?:(\d+(?:\.\d+)?)\s*"?\s*)?)?(east|west|e|w)(?![a-z])\.?/i;
const AZIMUTH = /(?<![a-z])az(?:imuth)?\.?\s*(?:of|=|:)?\s*(\d+(?:\.\d+)?)\s*°?(?:\s*(\d+(?:\.\d+)?)\s*'(?:\s*(\d+(?:\.\d+)?)\s*")?)?/i;
const DUE = /(?<![a-z])(?:due\s+(north|south|east|west)|^\s*(north|south|east|west|n|s|e|w)(?=[\s,]+[\d.]))(?![a-z])/i;

interface Bearing { az: number; rest: string; error?: string }

function readBearing(s: string): Bearing | null {
  let m = QUADRANT.exec(s);
  const rest = (x: RegExpExecArray) => `${s.slice(0, x.index)} ¦ ${s.slice(x.index + x[0].length)}`;
  if (m) {
    const [d, mi, se] = [m[2], m[3], m[4]].map((v) => Number(v ?? 0));
    const a = d + mi / 60 + se / 3600;
    const error = a > 90 || mi >= 60 || se >= 60 ? `"${m[0].trim()}" is not a possible bearing` : undefined;
    const north = /^n/i.test(m[1]), east = /^e/i.test(m[5]);
    return { az: mod360(north ? (east ? a : -a) : east ? 180 - a : 180 + a), rest: rest(m), error };
  }
  m = AZIMUTH.exec(s);
  if (m) {
    const a = Number(m[1]) + Number(m[2] ?? 0) / 60 + Number(m[3] ?? 0) / 3600;
    return { az: mod360(a), rest: rest(m), error: a > 360 ? `"${m[0].trim()}" is not a possible azimuth` : undefined };
  }
  m = DUE.exec(s);
  if (m) return { az: { n: 0, e: 90, s: 180, w: 270 }[(m[1] ?? m[2])[0].toLowerCase()]!, rest: rest(m) };
  return null;
}

/** First length in the text, metres. Adds a second smaller unit ("5 chains 20 links", "66 ft 4 in"). */
function readLength(s: string, unit: LengthUnit, strict = false): { m: number; at: number; end: number } | null {
  // "a distance of 40 feet" beats any other number ("along Lot 7, a distance of...").
  const lead = /\bdistance\s*(?:of|=|:)\s*/i.exec(s);
  if (lead) {
    const from = lead.index + lead[0].length;
    const v = readLength(s.slice(from), unit);
    if (v && v.at < 25) return { m: v.m, at: v.at + from, end: v.end + from };
  }
  const withUnit = new RegExp(`${NUM}\\s*${UNIT}`, 'i').exec(s);
  if (withUnit) {
    const size = unitSize(withUnit[2]);
    let m = toNum(withUnit[1]) * size, end = withUnit.index + withUnit[0].length;
    const more = new RegExp(`^\\s*(?:and\\s+|,\\s*)?${NUM}\\s*${SMALLER}`, 'i').exec(s.slice(end));
    if (more && unitSize(more[2]) < size && size !== 1) { m += toNum(more[1]) * unitSize(more[2]); end += more[0].length; }
    return { m, at: withUnit.index, end };
  }
  if (strict) return null;
  const bare = new RegExp(`(?<![a-z\\d.])${NUM}(?![a-z\\d])`, 'i').exec(s);
  return bare ? { m: toNum(bare[1]) * (unit === 'ft' ? FT : 1), at: bare.index, end: bare.index + bare[0].length } : null;
}

const CURVE = /\b(?:arc|curve[ds]?|curving|radius|chord)\b/i;

interface Call { text: string; az?: number; length: number; arc?: Course['arc'] }

function readCurve(s: string, unit: LengthUnit): Call | string {
  const side = /\bleft\b/i.test(s) ? 'left' as const : /\bright\b/i.test(s) ? 'right' as const : undefined;
  let text = s;
  const take = (re: RegExp): number | undefined => {
    const m = re.exec(text);
    if (!m) return undefined;
    const from = m.index + m[0].length;
    const v = readLength(text.slice(from), unit);
    if (!v || v.at > 25) return undefined;
    text = `${text.slice(0, m.index)} ${text.slice(from + v.end)}`;
    return v.m;
  };
  const radius = take(/\bradius\b|\br\s*[=:]/i);
  let chord: number | undefined, az: number | undefined;
  const c = /\bchord\b/i.exec(text);
  if (c) {
    const tail = text.slice(c.index);
    const b = readBearing(tail);
    if (b?.error) return b.error;
    az = b?.az;
    const v = readLength((b?.rest ?? tail).replace(/^\s*chord\b/i, ''), unit);
    chord = v?.m;
    text = text.slice(0, c.index);
  }
  if (az === undefined) {
    const b = readBearing(text);
    if (b?.error) return b.error;
    if (b) { az = b.az; text = b.rest; }
  }
  let arc = readLength(text, unit)?.m;
  if (radius === undefined && (chord === undefined || az === undefined)) return 'the curve needs a radius, or a chord bearing and distance';
  if (radius !== undefined) {
    if (arc === undefined && chord === undefined) return 'the curve needs an arc length or a chord distance';
    if (arc === undefined) { if (chord! > 2 * radius) return 'the chord is longer than the curve is wide'; arc = 2 * radius * Math.asin(chord! / (2 * radius)); }
    if (chord === undefined) chord = 2 * radius * Math.sin(arc / (2 * radius));
  }
  return { text: s, az, length: chord!, arc: radius !== undefined ? { radius, length: arc!, side } : undefined };
}

function arcPoints(from: Vec2, to: Vec2, radius: number, length: number, side: 'left' | 'right'): Vec2[] {
  const dx = to[0] - from[0], dy = to[1] - from[1], c = Math.hypot(dx, dy);
  if (c < 1e-9 || c > 2 * radius) return [];
  const s = side === 'left' ? 1 : -1;
  const sweep = length / radius;
  const h = Math.sqrt(Math.max(0, radius * radius - (c * c) / 4)) * (sweep > Math.PI ? -1 : 1);
  const centre: Vec2 = [(from[0] + to[0]) / 2 - (dy / c) * h * s, (from[1] + to[1]) / 2 + (dx / c) * h * s];
  const a0 = Math.atan2(from[1] - centre[1], from[0] - centre[0]);
  // Enough chords that none strays more than 1 mm from the true curve.
  const n = Math.max(2, Math.min(180, Math.ceil(sweep / (2 * Math.acos(Math.max(0, 1 - 0.001 / radius))))));
  return Array.from({ length: n - 1 }, (_, i) => {
    const a = a0 + (s * sweep * (i + 1)) / n;
    return [centre[0] + radius * Math.cos(a), centre[1] + radius * Math.sin(a)];
  });
}

const clip = (s: string) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > 70 ? `${t.slice(0, 67)}…` : t; };

function statedArea(s: string): number | undefined {
  const m = new RegExp(`${NUM}\\s*(square\\s+feet|sq\\.?\\s*ft|square\\s+met(?:er|re)s?|sq\\.?\\s*m|m²|m2|acres?|hectares?|ha)(?![a-z])`, 'i').exec(s);
  if (!m) return undefined;
  const v = toNum(m[1]);
  return /acre/i.test(m[2]) ? v * ACRE : /hectare|ha/i.test(m[2]) ? v * 1e4 : /f/i.test(m[2]) ? v * FT * FT : v;
}

/** `turn` is added to every bearing (degrees clockwise), for deeds written to magnetic or another north. */
export function parseDeed(input: string, unit: LengthUnit = 'ft', turn = 0): Deed {
  const problems: string[] = [], notes: string[] = [];
  const text = input
    .replace(/[\u2018\u2019\u2032\u00b4`]/g, "'").replace(/[\u201c\u201d\u2033]|''/g, '"').replace(/[º˚]/g, '°').replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\bdeg(?:rees?|s)?\b\.?/gi, '°').replace(/\bmin(?:utes?|s)?\b\.?/gi, "'").replace(/\bsec(?:onds?|s)?\b\.?/gi, '"');

  const prose = /\bthence\b/i.test(text);
  let parts = prose ? text.split(/\bthence\b/i).slice(1) : text.split(/[\n;]+/);
  if (prose) {
    // Later paragraphs (easements, exceptions) also use bearings; the lot ends where it began.
    const end = parts.findIndex((p) => /\bto\s+(?:the\s+)?(?:said\s+)?(?:place|point)\s+of\s+(?:beginning|commencement)\b/i.test(p));
    if (end >= 0 && end < parts.length - 1) { notes.push(`Text after "place of beginning" was not used (${parts.length - 1 - end} more "thence").`); parts = parts.slice(0, end + 1); }
    if (end >= 0) parts[end] = parts[end].replace(/(\bto\s+(?:the\s+)?(?:said\s+)?(?:place|point)\s+of\s+(?:beginning|commencement)\b)[\s\S]*/i, '$1');
  }

  const calls: Call[] = [];
  for (const raw of parts) {
    // A leading "1." or "2)" is a line number, not a length.
    const part = prose ? raw : raw.replace(/^\s*\d{1,3}\s*[.):]\s+/, '');
    if (!part.trim()) continue;
    if (CURVE.test(part)) {
      const c = readCurve(part, unit);
      if (typeof c === 'string') problems.push(`"${clip(part)}": ${c}.`); else calls.push(c);
      continue;
    }
    const b = readBearing(part);
    if (!b) {
      if (/\d/.test(part) && !statedArea(part)) (prose ? notes : problems).push(`No bearing found in "${clip(part)}", so it was skipped.`);
      continue;
    }
    if (b.error) { problems.push(`${b.error}.`); continue; }
    const after = b.rest.slice(b.rest.indexOf('¦') + 1);
    const v = readLength(after, unit, prose) ?? readLength(b.rest, unit, prose);
    if (!v || v.m <= 0) { problems.push(`No distance found in "${clip(part)}".`); continue; }
    if (!prose && readBearing(after)) problems.push(`More than one bearing in "${clip(part)}". Put each one on its own line.`);
    calls.push({ text: part, az: b.az, length: v.m });
  }

  const loose = calls.filter((c) => c.az === undefined);
  if (loose.length > 1) problems.push(`${loose.length} curves have no direction. Only one can be worked out, so add a chord bearing to the others.`);
  let fitGap: number | undefined;
  if (loose.length === 1 && calls.length > 2) {
    const sum = calls.reduce<Vec2>((s, c) => { if (c.az === undefined) return s; const v = azVec(c.az); return [s[0] + v[0] * c.length, s[1] + v[1] * c.length]; }, [0, 0]);
    loose[0].az = azOf([-sum[0], -sum[1]]);
    fitGap = Math.abs(Math.hypot(sum[0], sum[1]) - loose[0].length);
    notes.push('One curve has no direction in the text, so it was fitted to close the shape. That means the closing error only checks its length.');
  }

  const usable = calls.filter((c) => c.az !== undefined);
  const courses: Course[] = usable.map((c, i) => ({ n: i + 1, azimuth: mod360(c.az! + turn), length: c.length, arc: c.arc, fitted: c === loose[0] || undefined, text: clip(c.text) }));
  const points: Vec2[] = [], starts: number[] = [];
  let at: Vec2 = [0, 0], perimeter = 0;
  for (const c of courses) {
    const v = azVec(c.azimuth);
    const to: Vec2 = [at[0] + v[0] * c.length, at[1] + v[1] * c.length];
    starts.push(points.length);
    points.push(at);
    if (c.arc?.side) points.push(...arcPoints(at, to, c.arc.radius, c.arc.length, c.arc.side));
    perimeter += c.arc?.length ?? c.length;
    at = to;
  }
  const gap = Math.hypot(at[0], at[1]);
  if (courses.some((c) => c.arc && !c.arc.side)) notes.push('A curve does not say left or right, so it is drawn as a straight line. Add the word if you know it.');
  return { courses, points, starts, gap: Math.max(gap, fitGap ?? 0), perimeter, area: Math.abs(signedArea(points)), statedArea: statedArea(text), problems, notes };
}

export type Closure = 'good' | 'fair' | 'poor';
/** Surveyors judge closure as a ratio: 1 in 5,000 or better is ordinary land-survey quality. */
export function closure(d: Pick<Deed, 'gap' | 'perimeter'>): { grade: Closure; ratio: number } {
  const ratio = d.gap < 1e-4 ? Infinity : d.perimeter / d.gap;
  return { grade: ratio >= 5000 || d.gap < 0.01 ? 'good' : ratio >= 1000 ? 'fair' : 'poor', ratio };
}

export const courseLabel = (c: Pick<Course, 'azimuth' | 'length' | 'arc'>) =>
  c.arc ? `Curve R ${c.arc.radius.toFixed(2)} m, ${c.arc.length.toFixed(2)} m` : `${quadrant(c.azimuth)}  ${c.length.toFixed(2)} m`;
