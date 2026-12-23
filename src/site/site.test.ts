import { describe, expect, it } from 'vitest';
import { signedArea } from '../model/geometry';
import type { Vec2 } from '../model/types';
import { azOf, FT, groundToPlan, planToGround, quadrant, SQFT } from './bearings';
import { closure, parseDeed } from './deed';
import { lotCandidates, parseGeoFile, toGround, toLonLat } from './geo';
import reference from './reference.json';
import { clockToDate, guessZone, sunDay, sunPosition } from './sun';

const turnDiff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

describe('bearings', () => {
  it('writes surveyor bearings in every quadrant, without 60" or 60\'', () => {
    expect(quadrant(41.369167)).toBe(`N 41°22'09" E`);
    expect(quadrant(138.630833)).toBe(`S 41°22'09" E`);
    expect(quadrant(221.369167)).toBe(`S 41°22'09" W`);
    expect(quadrant(318.630833)).toBe(`N 41°22'09" W`);
    expect(quadrant(59.99999)).toBe(`N 60°00'00" E`);
    expect(quadrant(359.99999)).toBe(`N 00°00'00" E`);
  });
  it('turns ground directions into plan directions and back', () => {
    // North 30 degrees clockwise from the top of the plan: a due-north line leans right.
    const v = groundToPlan([0, 10], 30);
    expect(v[0]).toBeCloseTo(5, 9); expect(v[1]).toBeCloseTo(10 * Math.cos(Math.PI / 6), 9);
    const b = planToGround(v, 30);
    expect(b[0]).toBeCloseTo(0, 9); expect(b[1]).toBeCloseTo(10, 9);
  });
});

describe('deed reader', () => {
  const square = ['N 0 E 100 ft', 'N 90 E 100 ft', 'S 0 E 100 ft', 'S 90 W 100 ft'].join('\n');

  it('closes a square and measures it', () => {
    const d = parseDeed(square);
    expect(d.problems).toEqual([]);
    expect(d.gap).toBeLessThan(1e-9);
    expect(d.area / SQFT).toBeCloseTo(10000, 6);
    expect(closure(d).grade).toBe('good');
  });

  it.each([
    `N 41°22'09" E 318.46 ft`, `N41°22′09″E, 318.46'`, `N 41-22-09 E 318.46`, `n 41 22 09 e 318.46 feet`,
    `North 41 degrees 22 minutes 9 seconds East 318.46 feet`, `318.46 ft N 41° 22' 09" E`, `N 41.369167° E 318.46 ft`,
    `3) N 41°22’09” E  318.46 ft (97.07 m)`, `Azimuth 41°22'09" 318.46 ft`, `Az 41.369167, 318.46 ft`, `N 41°22'09'' E 4 chains 82.52 links`,
  ])('reads "%s"', (line) => {
    const d = parseDeed(line);
    expect(d.problems).toEqual([]);
    expect(d.courses).toHaveLength(1);
    expect(d.courses[0].azimuth).toBeCloseTo(41.369167, 5);
    expect(d.courses[0].length / FT).toBeCloseTo(318.46, 1);
  });

  it('reads due directions, feet and inches, metres and rods', () => {
    const d = parseDeed(`Due east 66' 6"\nSouth 10 m\nWest 4 rods\nN 5 ft`);
    expect(d.problems).toEqual([]);
    expect(d.courses.map((c) => c.azimuth)).toEqual([90, 180, 270, 0]);
    expect(d.courses.map((c) => +(c.length / FT).toFixed(3))).toEqual([66.5, 32.808, 66, 5]);
  });

  it('reads legal prose: lot numbers are not lengths, and easements after the lot are left out', () => {
    const d = parseDeed(`ALL that lot being Lot 7. BEGINNING at a survey marker, said marker being N 12 degrees E 500 feet from monument 40;
      THENCE N 0 degrees 30 minutes E along the boundary of Lot 10 in Block B, a distance of 200.00 feet to a survey marker;
      THENCE S 89 degrees 30 minutes E along Lot 12, 300 feet to an iron pin;
      THENCE S 0 degrees 30 minutes W 200.00 feet; THENCE N 89 degrees 30 minutes W 300.00 feet to the PLACE OF BEGINNING.
      CONTAINING 60,000 square feet. SUBJECT TO a right of way 20 feet wide; THENCE N 45 degrees E 80 feet.`);
    expect(d.problems).toEqual([]);
    expect(d.courses).toHaveLength(4);
    expect(d.gap).toBeLessThan(1e-6);
    expect(d.area / SQFT).toBeCloseTo(60000, 3);
    expect(d.statedArea! / SQFT).toBeCloseTo(60000, 6);
    expect(d.notes.join()).toMatch(/not used/);
  });

  it('says so when something cannot be read, instead of guessing', () => {
    expect(parseDeed(`N 95 E 100 ft`).problems.join()).toMatch(/not a possible bearing/);
    expect(parseDeed(`N 12 75' E 100 ft`).problems.join()).toMatch(/not a possible bearing/);
    expect(parseDeed(`N 45 E`).problems.join()).toMatch(/No distance/);
    expect(parseDeed(`100 ft along the road`).problems.join()).toMatch(/No bearing/);
    expect(parseDeed(`N 45 E 100 ft, S 45 E 20 ft`).problems.join()).toMatch(/More than one bearing/);
    expect(parseDeed(`curve to the left, arc 20 ft`).problems.join()).toMatch(/needs a radius/);
    expect(parseDeed(`arc 60 ft radius 400 ft\n${square}\narc 60 ft radius 400 ft`).problems.join()).toMatch(/Only one can be worked out/);
  });

  it('catches a typing mistake through the closing error', () => {
    const d = parseDeed(square.replace('N 90 E 100', 'N 90 E 110'));
    expect(d.gap / FT).toBeCloseTo(10, 6);
    expect(closure(d).grade).toBe('poor');
  });

  it('fits one curve that has no direction, and bends it the stated way', () => {
    // A 100 ft square whose west side is a curve: R 200, so arc = 2R asin(50/200)... with a 100 ft chord.
    const arc = 2 * 200 * Math.asin(100 / 400);
    const rest = 'N 90 E 100 ft\nN 0 E 100 ft\nS 90 W 100 ft';
    const segment = (200 * 200 / 2) * (arc / 200 - Math.sin(arc / 200));
    for (const [side, sign] of [['left', 1], ['right', -1]] as const) {
      const d = parseDeed(`${rest}\ncurve to the ${side}, arc ${arc.toFixed(6)} ft, radius 200 ft`);
      expect(d.problems).toEqual([]);
      expect(d.courses[3].fitted).toBe(true);
      expect(d.courses[3].azimuth).toBeCloseTo(180, 4);
      expect(d.gap).toBeLessThan(1e-5);
      // Walking round with the lot on the left, a left-hand curve bulges out and adds the segment.
      expect(d.area / SQFT).toBeCloseTo(10000 + sign * segment, 0);
    }
    const chord = parseDeed(`${rest}\ncurve left radius 200 ft chord S 0 W 100 ft`);
    expect(chord.courses[3].arc!.length / FT).toBeCloseTo(arc, 6);
    expect(chord.notes.join()).not.toMatch(/fitted/);
  });

  it('survives a round trip for 200 random lots in mixed formats', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    for (let k = 0; k < 200; k++) {
      const n = 3 + Math.floor(rnd() * 9);
      const pts: Vec2[] = Array.from({ length: n }, (_, i) => { const a = (i + rnd() * 0.8) * (2 * Math.PI / n), r = 30 + rnd() * 300; return [r * Math.cos(a), r * Math.sin(a)]; });
      const lines = pts.map((p, i) => {
        const q = pts[(i + 1) % n], v: Vec2 = [q[0] - p[0], q[1] - p[1]], L = Math.hypot(...v), b = quadrant(azOf(v));
        const f = Math.floor(rnd() * 4);
        return f === 0 ? `${b} ${(L / FT).toFixed(3)} ft` : f === 1 ? `${b.replace('°', '-').replace("'", '-').replace('"', '')} ${L.toFixed(3)} m` : f === 2 ? `${L.toFixed(3)} metres, ${b}` : `Az ${azOf(v).toFixed(5)} ${(L / FT).toFixed(3)} feet`;
      });
      const d = parseDeed(lines.join('\n'));
      expect(d.problems).toEqual([]);
      expect(d.courses).toHaveLength(n);
      expect(d.gap).toBeLessThan(0.05); // whole seconds and millimetres, rounded
      const area = Math.abs(signedArea(pts));
      expect(Math.abs(d.area - area) / area).toBeLessThan(2e-4);
    }
  });

  it('applies a correction to every bearing without changing the shape', () => {
    const a = parseDeed(square), b = parseDeed(square, 'ft', -17.5);
    expect(b.courses[0].azimuth).toBeCloseTo(342.5, 9);
    expect(b.area).toBeCloseTo(a.area, 6);
  });
});

describe('map files', () => {
  const ring = [[-63.5705, 44.6502], [-63.5695, 44.6502], [-63.5695, 44.6498], [-63.5705, 44.6498], [-63.5705, 44.6502]];
  const kml = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>x</name>
    <Placemark><name>Pin &amp; post</name><description>Elevation 12.5 m.</description><Point><coordinates>-63.57,44.65,0</coordinates></Point></Placemark>
    <Placemark><name>Boundary loop (4 m inside the line)</name><LineString><coordinates>${ring.map((c) => `${c[0] * 1},${c[1]},0`).join(' ')}</coordinates></LineString></Placemark>
    <Placemark><name>Property line (approx.)</name><LineString><coordinates>${ring.map((c) => `${c[0]},${c[1]},0`).join('\n ')}</coordinates></LineString></Placemark>
    <Placemark><name>Brook</name><LineString><coordinates>-63.5700,44.6502 -63.5699,44.6498</coordinates></LineString></Placemark></Document></kml>`;

  it('reads KML, and offers the property line before a walking loop', () => {
    const s = parseGeoFile(kml);
    expect(s.map((x) => [x.name, x.kind, x.closed])).toEqual([['Pin & post', 'point', false], ['Boundary loop (4 m inside the line)', 'line', true], ['Property line (approx.)', 'line', true], ['Brook', 'line', false]]);
    expect(s[0].elevation).toBe(12.5);
    const c = lotCandidates(s);
    expect(c.map((x) => x.shape.name)).toEqual(['Property line (approx.)', 'Boundary loop (4 m inside the line)']);
    expect(c[0].area).toBeGreaterThan(3500); expect(c[0].area).toBeLessThan(3560);
  });
  it('reads GPX, GeoJSON and Lot Mapper the same way', () => {
    const gpx = `<gpx version="1.1"><wpt lat="44.65" lon="-63.57"><ele>3.5</ele><name>B00</name></wpt><trk><name>Lot line</name><trkseg>${ring.map((c, i) => (i % 2 ? `<trkpt lat="${c[1]}" lon="${c[0]}"/>` : `<trkpt lat="${c[1]}" lon="${c[0]}"><ele>1</ele></trkpt>`)).join('')}</trkseg></trk></gpx>`;
    const gj = JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'Lot line' }, geometry: { type: 'Polygon', coordinates: [ring] } }] });
    const lm = JSON.stringify({ schema: 'lot-mapper-project-v1', formatVersion: 1, project: { name: 'North Lot' }, lotOutline: { polygon: ring.slice(0, 4).map(([lng, lat]) => ({ lat, lng })) }, extras: { surveyPoints: [{ label: 'Well', pt: { lat: 44.65, lng: -63.57 } }] } });
    for (const t of [gpx, gj, lm]) {
      const [c] = lotCandidates(parseGeoFile(t));
      expect(c.shape.coords).toHaveLength(4);
      expect(c.area).toBeCloseTo(lotCandidates(parseGeoFile(kml))[0].area, 6);
    }
    expect(parseGeoFile(gpx)[0]).toMatchObject({ name: 'B00', kind: 'point', elevation: 3.5 });
    expect(parseGeoFile(lm)[1]).toMatchObject({ name: 'Well', kind: 'point' });
  });
  it('refuses what it cannot read, in plain words', () => {
    expect(() => parseGeoFile('PK\u0003\u0004')).toThrow(/KMZ/);
    expect(() => parseGeoFile('hello')).toThrow(/can read KML/);
    expect(() => parseGeoFile('<kml></kml>')).toThrow(/No points/);
    expect(() => parseGeoFile(JSON.stringify({ schema: 'lot-mapper-project-v1', formatVersion: 2 }))).toThrow(/newer/);
  });
  it('measures on the ground to within a centimetre of a geodesic (pyproj)', () => {
    for (const [lon0, lat0, lon1, lat1, az, dist] of reference.geo as number[][]) {
      const g = toGround([lon1, lat1], [lon0, lat0]);
      expect(Math.abs(Math.hypot(...g) - dist)).toBeLessThan(0.01);
      expect(turnDiff(azOf(g), az)).toBeLessThan(0.02);
      const back = toLonLat(g, [lon0, lat0]);
      expect(back[0]).toBeCloseTo(lon1, 9); expect(back[1]).toBeCloseTo(lat1, 9);
    }
  });
});

describe('sun', () => {
  type Row = [string, number, number, string, string, number, string, number, number];
  it('matches NREL SPA (pvlib) to 0.02 degrees at 100 places and times, daylight saving included', () => {
    let worst = 0;
    for (const [name, lat, lon, zone, day, min, utc, az, el] of reference.sun as Row[]) {
      const at = clockToDate(day, min, zone);
      expect(at.toISOString().slice(0, 19) + 'Z', `${name} ${day}`).toBe(utc);
      const s = sunPosition(at, lat, lon);
      const off = Math.max(Math.abs(s.elevation - el), turnDiff(s.azimuth, az) * Math.cos((el * Math.PI) / 180));
      worst = Math.max(worst, off);
    }
    expect(worst).toBeLessThan(0.02);
  });
  it('keeps this computer\'s clock when it fits the place, and guesses by longitude when it cannot', () => {
    const at = Date.UTC(2026, 11, 21);
    expect(guessZone(-63.5, 'America/Halifax', at)).toBe('America/Halifax');
    expect(guessZone(76, 'Asia/Shanghai', at)).toBe('Asia/Shanghai'); // far west China, legal time 3 h ahead of the sun
    expect(guessZone(179.5, 'Pacific/Auckland', at)).toBe('Pacific/Auckland');
    expect(guessZone(-176.5, 'Pacific/Chatham', at)).toBe('Pacific/Chatham'); // across the date line
    expect(guessZone(151.2, 'America/Halifax', at)).toBe('Etc/GMT-10');
    expect(sunDay('2026-06-21', -33.87, 151.21, 'Etc/GMT-10').rise).toBeCloseTo(sunDay('2026-06-21', -33.87, 151.21, 'Australia/Sydney').rise!, 3);
  });
  it('matches sunrise and sunset to the minute, and handles polar days', () => {
    for (const [name, lat, lon, zone, day, rise, set] of reference.days as [string, number, number, string, string, number | null, number | null][]) {
      const d = sunDay(day, lat, lon, zone);
      if (rise === null || set === null) { expect(d.always, `${name} ${day}`).toBeDefined(); continue; }
      expect(Math.abs(d.rise! - rise), `${name} ${day} rise`).toBeLessThan(1);
      expect(Math.abs(d.set! - set), `${name} ${day} set`).toBeLessThan(1);
    }
    expect(sunDay('2026-06-21', 69.65, 18.96, 'Europe/Oslo').always).toBe('up');
    expect(sunDay('2026-12-21', 69.65, 18.96, 'Europe/Oslo').always).toBe('down');
  });
});
