// Deterministic plan generator: a double-loaded "band" layout.
// South band = daylight rooms, north band = service rooms, a corridor between,
// a stair stacked in the same place on every floor. Room widths are proportional
// to target areas, so the result honours the brief while staying rectilinear,
// buildable and fully editable afterwards.
import { DEFAULTS, type Level, type Opening, type Project, type RoomTag, type RoomUse, type Vec2, type Wall } from '../model/types';
import { emptyProject, newLevel } from '../model/factory';
import { projectToSegment, uid } from '../model/geometry';
import type { Brief } from './brief';

interface Rect { x: number; y: number; w: number; d: number; name: string; use: RoomUse; band: 'south' | 'north' | 'corridor' | 'single' }

const CORRIDOR = 1.2;
const STAIR_W = 2.6;
const MIN_BAND = 2.6;
const snap = (v: number, s = 0.05) => Math.round(v / s) * s;
const NORTH_USES: RoomUse[] = ['wet', 'service', 'circulation'];

function sizeFootprint(brief: Brief, hasStair: boolean): { W: number; D: number } {
  if (brief.footprint) return { W: snap(brief.footprint.width, 0.1), D: snap(brief.footprint.depth, 0.1) };
  const perLevel = Math.max(
    ...brief.levels.map((l) => l.rooms.reduce((s, r) => s + r.area, 0) * (l.rooms.length > 3 ? 1.28 : 1.12) + (hasStair ? 8 : 0)),
  );
  const W = Math.max(6, snap(Math.sqrt(perLevel * 1.5), 0.1));
  const D = Math.max(6, snap(perLevel / W, 0.1));
  return { W, D };
}

type BriefRoom = Brief['levels'][number]['rooms'][number];
/** Rooms that absorb spare floor area; fixed-size rooms (WCs, stores) keep their target. */
const ELASTIC: RoomUse[] = ['living', 'sleeping', 'work', 'retail'];
const MIN_ROOM_W = 1.2;

/** Room widths for a band of given depth: targets first, spare width to elastic rooms. */
function bandWidths(rooms: BriefRoom[], width: number, d: number): number[] {
  if (!rooms.length) return [];
  // Targets are net areas: allow for half an interior wall on each side of the room.
  const want = rooms.map((r) => Math.max(MIN_ROOM_W, r.area / Math.max(1, d - 0.21) + 0.12));
  const sum = want.reduce((s, w) => s + w, 0);
  let widths: number[];
  if (sum >= width) {
    widths = want.map((w) => (w / sum) * width);
  } else {
    const spare = width - sum;
    const elastic = rooms.map((r) => (ELASTIC.includes(r.use as RoomUse) ? r.area : 0));
    const eSum = elastic.reduce((s, a) => s + a, 0);
    widths = want.map((w, i) => w + spare * (eSum > 0 ? elastic[i] / eSum : 1 / rooms.length));
  }
  // Snap while preserving the total exactly.
  let acc = 0;
  return widths.map((w, i) => {
    if (i === widths.length - 1) return width - acc;
    const s = snap(w);
    acc += s;
    return s;
  });
}

function slice(rooms: BriefRoom[], x0: number, width: number, y: number, d: number, band: Rect['band'], fixed?: Rect): Rect[] {
  const out: Rect[] = [];
  let x = x0;
  if (fixed) { out.push(fixed); x += fixed.w; }
  const ws = bandWidths(rooms, x0 + width - x, d);
  rooms.forEach((r, i) => {
    out.push({ x, y, w: ws[i], d, name: r.name, use: r.use as RoomUse, band });
    x += ws[i];
  });
  return out;
}

/** Sum of squared relative area errors, plus a daylight penalty for habitable rooms on the north side. */
function layoutError(south: BriefRoom[], north: BriefRoom[], W: number, dS: number, dN: number, stair: boolean): number {
  let e = 0;
  const score = (rooms: BriefRoom[], width: number, d: number, northSide: boolean) => {
    bandWidths(rooms, width, d).forEach((w, i) => {
      const r = rooms[i];
      e += ((w * d) / Math.max(1, r.area) - 1) ** 2;
      if (northSide && (r.use === 'living' || r.use === 'sleeping')) e += 0.35;
    });
  };
  score(south, W, dS, false);
  score(north, W - (stair ? STAIR_W : 0), dN, true);
  if (!south.length) e += 10;
  if (!north.length && !stair) e += 10;
  return e;
}

function bandDepths(south: BriefRoom[], north: BriefRoom[], D: number, stair: boolean) {
  const aS = south.reduce((s, r) => s + r.area, 0);
  const aN = north.reduce((s, r) => s + r.area, 0) + (stair ? 8 : 0);
  const usable = D - CORRIDOR;
  let dS = snap(usable * (aS / Math.max(1, aS + aN)));
  dS = Math.min(usable - MIN_BAND, Math.max(MIN_BAND, dS));
  if (stair) dS = Math.min(dS, usable - 2.9);
  return { dS, dN: usable - dS };
}

function layoutLevel(rooms: BriefRoom[], W: number, D: number, stair: boolean): Rect[] {
  if (rooms.length <= 3 && !stair) {
    return slice(rooms, 0, W, 0, D, 'single');
  }
  let south = rooms.filter((r) => !NORTH_USES.includes(r.use as RoomUse));
  let north = rooms.filter((r) => NORTH_USES.includes(r.use as RoomUse));
  // Local search: move single rooms between bands while it reduces the area error.
  const evalBands = (s: BriefRoom[], n: BriefRoom[]) => {
    const { dS, dN } = bandDepths(s, n, D, stair);
    return layoutError(s, n, W, dS, dN, stair);
  };
  let best = evalBands(south, north);
  for (let iter = 0; iter < 30; iter++) {
    let improved = false;
    for (const r of [...south, ...north]) {
      const inSouth = south.includes(r);
      const s2 = inSouth ? south.filter((x) => x !== r) : [...south, r];
      const n2 = inSouth ? [...north, r] : north.filter((x) => x !== r);
      const e = evalBands(s2, n2);
      if (e < best - 1e-9) { best = e; south = s2; north = n2; improved = true; }
    }
    if (!improved) break;
  }
  const { dS, dN } = bandDepths(south, north, D, stair);
  const yC = dS, yN = dS + CORRIDOR;
  // Living rooms first (west, near the entrance), then work, then bedrooms.
  const order: RoomUse[] = ['retail', 'living', 'work', 'sleeping', 'outdoor', 'circulation', 'wet', 'service'];
  const rank = (r: { use: string }) => order.indexOf(r.use as RoomUse);
  south.sort((a, b) => rank(a) - rank(b));
  north.sort((a, b) => rank(a) - rank(b));
  const out: Rect[] = [];
  out.push(...slice(south, 0, W, 0, dS, 'south'));
  out.push({ x: 0, y: yC, w: W, d: CORRIDOR, name: 'Hall', use: 'circulation', band: 'corridor' });
  const stairRect: Rect | undefined = stair ? { x: 0, y: yN, w: STAIR_W, d: dN, name: 'Stair', use: 'circulation', band: 'north' } : undefined;
  if (north.length) out.push(...slice(north, 0, W, yN, dN, 'north', stairRect));
  else if (stairRect) out.push(stairRect, { x: STAIR_W, y: yN, w: W - STAIR_W, d: dN, name: 'Storage', use: 'service', band: 'north' });
  return out;
}

/** Collects rectangle edges and merges collinear overlapping pieces into maximal walls. */
function rectsToWalls(rects: Rect[], level: string, W: number, D: number): Wall[] {
  const h = new Map<number, [number, number][]>();
  const v = new Map<number, [number, number][]>();
  const k = (n: number) => Math.round(n * 1000) / 1000;
  const addH = (y: number, x0: number, x1: number) => { const key = k(y); if (!h.has(key)) h.set(key, []); h.get(key)!.push([Math.min(x0, x1), Math.max(x0, x1)]); };
  const addV = (x: number, y0: number, y1: number) => { const key = k(x); if (!v.has(key)) v.set(key, []); v.get(key)!.push([Math.min(y0, y1), Math.max(y0, y1)]); };
  for (const r of rects) {
    addH(r.y, r.x, r.x + r.w); addH(r.y + r.d, r.x, r.x + r.w);
    addV(r.x, r.y, r.y + r.d); addV(r.x + r.w, r.y, r.y + r.d);
  }
  const merge = (iv: [number, number][]) => {
    iv.sort((a, b) => a[0] - b[0]);
    const out: [number, number][] = [];
    for (const [a, b] of iv) {
      const last = out.at(-1);
      if (last && a <= last[1] + 1e-6) last[1] = Math.max(last[1], b);
      else out.push([a, b]);
    }
    return out;
  };
  const walls: Wall[] = [];
  const ext = (c: number, edge: number) => Math.abs(c - edge) < 1e-6;
  for (const [y, iv] of h) for (const [a, b] of merge(iv)) {
    const t = ext(y, 0) || ext(y, D) ? DEFAULTS.exteriorWall : DEFAULTS.interiorWall;
    walls.push({ id: uid('w'), level, a: [a, y], b: [b, y], thickness: t });
  }
  for (const [x, iv] of v) for (const [a, b] of merge(iv)) {
    const t = ext(x, 0) || ext(x, W) ? DEFAULTS.exteriorWall : DEFAULTS.interiorWall;
    walls.push({ id: uid('w'), level, a: [x, a], b: [x, b], thickness: t });
  }
  return walls;
}

function wallAt(walls: Wall[], p: Vec2): Wall | undefined {
  return walls.find((w) => projectToSegment(p, w.a, w.b).d < 1e-3);
}

function place(walls: Wall[], p: Vec2, o: Omit<Opening, 'id' | 'wall' | 'offset'>): Opening | undefined {
  const w = wallAt(walls, p);
  if (!w) return undefined;
  const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
  const off = projectToSegment(p, w.a, w.b).t * L;
  return { id: uid(o.kind === 'door' ? 'd' : 'win'), wall: w.id, offset: off, ...o };
}

function openingsFor(rects: Rect[], walls: Wall[], W: number, D: number, ground: boolean): Opening[] {
  const out: Opening[] = [];
  const door = (p: Vec2, width: number = DEFAULTS.door.width, extra: Partial<Opening> = {}) => {
    const o = place(walls, p, { kind: 'door', width, height: DEFAULTS.door.height, sill: 0, hinge: 'start', swingSide: 'left', ...extra });
    if (o) out.push(o);
  };
  const corridor = rects.find((r) => r.band === 'corridor');
  for (const r of rects) {
    if (r.band === 'corridor') continue;
    const dw = Math.min(DEFAULTS.door.width, r.w - 0.4);
    const cx = r.x + Math.min(r.w / 2, 0.25 + dw / 2 + 0.1);
    if (r.band === 'south' && corridor) door([cx, r.y + r.d], dw, { swingSide: 'right' });
    else if (r.band === 'north' && corridor) door([cx, r.y], r.name === 'Stair' ? 1.0 : dw, { swingSide: 'left' });
  }
  if (!corridor) {
    // Rooms in a row: connect neighbours through the shared wall.
    for (let i = 1; i < rects.length; i++) door([rects[i].x, Math.min(rects[i].d / 2, 1.2)]);
  }
  if (ground) {
    const entry: Vec2 = corridor ? [0, corridor.y + corridor.d / 2] : [rects[0].x + Math.min(rects[0].w / 2, 1.5), 0];
    door(entry, 1.0, { swingSide: corridor ? 'right' : 'left', hinge: 'start' });
  }
  // Windows on every exterior side of each habitable room.
  for (const r of rects) {
    if (r.band === 'corridor' || r.name === 'Stair') continue;
    const sides: { a: Vec2; b: Vec2; L: number }[] = [];
    if (Math.abs(r.y) < 1e-6) sides.push({ a: [r.x, 0], b: [r.x + r.w, 0], L: r.w });
    if (Math.abs(r.y + r.d - D) < 1e-6) sides.push({ a: [r.x, D], b: [r.x + r.w, D], L: r.w });
    if (Math.abs(r.x) < 1e-6) sides.push({ a: [0, r.y], b: [0, r.y + r.d], L: r.d });
    if (Math.abs(r.x + r.w - W) < 1e-6) sides.push({ a: [W, r.y], b: [W, r.y + r.d], L: r.d });
    for (const s of sides) {
      if (r.use === 'service' && r.name !== 'Garage') continue;
      const wet = r.use === 'wet';
      const retail = r.use === 'retail';
      const n = wet ? 1 : Math.max(1, Math.floor(s.L / 3.2));
      const width = wet ? 0.6 : retail ? Math.min(2.8, s.L / n - 0.6) : Math.min(1.6, s.L / n - 0.6);
      if (width < 0.5) continue;
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n;
        const p: Vec2 = [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t];
        // Skip if this collides with the entrance door.
        const w = wallAt(walls, p);
        if (!w) continue;
        const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
        const off = projectToSegment(p, w.a, w.b).t * L;
        if (out.some((o) => o.wall === w.id && Math.abs(o.offset - off) < (o.width + width) / 2 + 0.2)) continue;
        out.push({
          id: uid('win'), wall: w.id, kind: 'window', offset: off, width,
          height: wet ? 0.6 : retail ? 2.4 : DEFAULTS.window.height,
          sill: wet ? 1.5 : retail ? 0.3 : DEFAULTS.window.sill,
          panels: width > 1.2 ? 2 : 1,
        });
      }
    }
  }
  return out;
}

export function generateProject(brief: Brief, text?: string): Project {
  const stair = brief.levels.length > 1;
  const { W, D } = sizeFootprint(brief, stair);
  const p = emptyProject(brief.name);
  p.brief = text;
  p.levels = brief.levels.map((l, i): Level => ({ ...newLevel(i), name: l.name || newLevel(i).name }));
  for (let i = 0; i < brief.levels.length; i++) {
    const L = p.levels[i].id;
    const rects = layoutLevel(brief.levels[i].rooms, W, D, stair);
    const walls = rectsToWalls(rects, L, W, D);
    p.walls.push(...walls);
    p.openings.push(...openingsFor(rects, walls, W, D, i === 0));
    p.rooms.push(...rects.map((r): RoomTag => ({ id: uid('room'), level: L, point: [r.x + r.w / 2, r.y + r.d / 2], name: r.name, use: r.use })));
  }
  const s = { front: 5, side: 3, back: 6 };
  p.site = { boundary: [[-s.side, -s.front], [W + s.side, -s.front], [W + s.side, D + s.back], [-s.side, D + s.back]], north: 0 };
  return p;
}
