// Compass bearings and the turn between the ground (east, north) and the plan (x, y).
// Azimuths are degrees clockwise from north. `north` is Site.north: how far true
// north sits clockwise from plan +y, so azimuth A points along plan angle A + north.
import type { Vec2 } from '../model/types';

export const RAD = Math.PI / 180;
export const mod360 = (a: number) => ((a % 360) + 360) % 360;

/** Unit vector (east, north) of an azimuth. */
export const azVec = (az: number): Vec2 => [Math.sin(az * RAD), Math.cos(az * RAD)];
/** Azimuth of a vector (east, north). */
export const azOf = (v: Vec2) => mod360(Math.atan2(v[0], v[1]) / RAD);

/** Turns a vector clockwise. */
export const turnCw = (v: Vec2, deg: number): Vec2 => {
  const c = Math.cos(deg * RAD), s = Math.sin(deg * RAD);
  return [v[0] * c + v[1] * s, -v[0] * s + v[1] * c];
};
export const groundToPlan = (v: Vec2, north: number) => turnCw(v, north);
export const planToGround = (v: Vec2, north: number) => turnCw(v, -north);

/** Surveyor's bearing, e.g. N 41°22'09" E. */
export function quadrant(az: number): string {
  let a = mod360(az);
  // Round to whole seconds first, so 59.9999" never prints as 60".
  a = mod360(Math.round(a * 3600) / 3600);
  const [ns, ew, q] = a <= 90 ? ['N', 'E', a] : a <= 180 ? ['S', 'E', 180 - a] : a < 270 ? ['S', 'W', a - 180] : ['N', 'W', 360 - a];
  const secs = Math.round((q as number) * 3600);
  const d = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  const two = (v: number) => String(v).padStart(2, '0');
  return `${ns} ${two(d)}°${two(m)}'${two(s)}" ${ew}`;
}

const WINDS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const wind = (az: number) => WINDS[Math.round(mod360(az) / 22.5) % 16];

export const ACRE = 4046.8564224;
export const SQFT = 0.09290304;
export const FT = 0.3048;
export const fmtArea = (m2: number) => `${Math.round(m2).toLocaleString('en-CA')} m² · ${m2 >= ACRE / 4 ? `${(m2 / ACRE).toFixed(2)} acres` : `${Math.round(m2 / SQFT).toLocaleString('en-CA')} sq ft`}`;
