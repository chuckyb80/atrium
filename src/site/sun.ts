// Where the sun is for a place and time: NOAA's solar equations (after Meeus),
// good to about 0.01 degrees for years 1950-2050. No network, no tables.
import { mod360, RAD } from './bearings';

export interface Sun { azimuth: number; elevation: number }

function solar(date: Date) {
  const T = (date.getTime() / 86400000 + 2440587.5 - 2451545) / 36525;
  const L0 = mod360(280.46646 + T * (36000.76983 + T * 0.0003032));
  const M = (357.52911 + T * (35999.05029 - 0.0001537 * T)) * RAD;
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = Math.sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T)) + Math.sin(2 * M) * (0.019993 - 0.000101 * T) + Math.sin(3 * M) * 0.000289;
  const om = (125.04 - 1934.136 * T) * RAD;
  const lam = (L0 + C - 0.00569 - 0.00478 * Math.sin(om)) * RAD;
  const eps = (23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60 + 0.00256 * Math.cos(om)) * RAD;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const y = Math.tan(eps / 2) ** 2, l = L0 * RAD;
  const eqTime = (4 / RAD) * (y * Math.sin(2 * l) - 2 * e * Math.sin(M) + 4 * e * y * Math.sin(M) * Math.cos(2 * l) - 0.5 * y * y * Math.sin(4 * l) - 1.25 * e * e * Math.sin(2 * M));
  return { dec, eqTime };
}

/** Azimuth clockwise from true north, elevation above a flat horizon (true position, no haze bending). */
export function sunPosition(date: Date, latitude: number, longitude: number): Sun {
  const { dec, eqTime } = solar(date);
  const utc = (date.getTime() % 86400000) / 60000;
  const ha = ((((utc + eqTime + 4 * longitude) / 4 - 180) % 360) * RAD);
  const phi = latitude * RAD;
  const el = Math.asin(Math.max(-1, Math.min(1, Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(ha))));
  const az = Math.atan2(-Math.sin(ha) * Math.cos(dec), Math.sin(dec) * Math.cos(phi) - Math.cos(dec) * Math.sin(phi) * Math.cos(ha));
  return { azimuth: mod360(az / RAD), elevation: el / RAD };
}

/** Unit vector toward the sun in 3D view axes: x east and z south on an unturned plan, y up. `north` is Site.north. */
export function sunVector(sun: Sun, north: number): [number, number, number] {
  const a = (sun.azimuth + north) * RAD, e = sun.elevation * RAD;
  return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)];
}

/** Minutes a time zone is ahead of UTC at an instant (handles daylight saving). */
export function zoneOffset(at: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(at);
  const v = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return Math.round((Date.UTC(v('year'), v('month') - 1, v('day'), v('hour'), v('minute'), v('second')) - Math.floor(at / 1000) * 1000) / 60000);
}

/** The clock to use at a longitude: this computer's, unless it plainly belongs to another part of the
 *  world (legal time is never more than about 3.5 hours off sun time), then whole hours by longitude. */
export function guessZone(longitude: number, local: string, at = Date.now()): string {
  let off = Math.abs(zoneOffset(at, local) - longitude * 4);
  off = Math.min(off, 1440 - off);
  if (off <= 210) return local;
  const h = Math.round(longitude / 15);
  return h === 0 ? 'Etc/GMT' : `Etc/GMT${h > 0 ? '-' : '+'}${Math.abs(h)}`; // these names count the other way
}

/** The instant a clock in `zone` shows this date and time. `day` is YYYY-MM-DD. */
export function clockToDate(day: string, minutes: number, zone: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d) + minutes * 60000;
  let t = wall - zoneOffset(wall, zone) * 60000;
  t = wall - zoneOffset(t, zone) * 60000;
  return new Date(t);
}

export interface SunDay { rise?: number; set?: number; /** Sun never sets or never rises. */ always?: 'up' | 'down'; hours: number }

/** Clock minutes of sunrise and sunset: the sun's top edge on a flat horizon, air bending included (-0.833 degrees). */
export function sunDay(day: string, latitude: number, longitude: number, zone: string): SunDay {
  const up = (m: number) => sunPosition(clockToDate(day, m, zone), latitude, longitude).elevation + 0.833;
  let rise: number | undefined, set: number | undefined;
  const STEP = 10;
  for (let m = 0; m < 1440; m += STEP) {
    const a = up(m), b = up(m + STEP);
    if (a > 0 === b > 0) continue;
    let lo = m, hi = m + STEP;
    for (let i = 0; i < 12; i++) { const mid = (lo + hi) / 2; if (up(mid) > 0 === a > 0) lo = mid; else hi = mid; }
    if (b > 0) rise ??= hi; else set = hi;
  }
  if (rise === undefined && set === undefined) { const always = up(720) > 0 ? 'up' as const : 'down' as const; return { always, hours: always === 'up' ? 24 : 0 }; }
  const hours = rise !== undefined && set !== undefined ? (set > rise ? set - rise : 1440 - rise + set) / 60 : (rise !== undefined ? 1440 - rise : set!) / 60;
  return { rise, set, hours };
}

export const clock = (min: number) => { const m = Math.round(min) % 1440; return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
