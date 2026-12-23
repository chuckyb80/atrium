// The building model. Everything else (plans, sections, elevations, 3D, exports)
// is derived from this one structure, so the views can never drift apart.
// Units: metres. Plan coordinates: x to the east, y to the north. z is up.

export type Vec2 = [number, number];

export interface Level {
  id: string;
  name: string;
  /** Finished floor level above project zero, metres. */
  elevation: number;
  /** Floor-to-floor height, metres. */
  height: number;
  /** Structural slab thickness under this level, metres. */
  slab: number;
}

export interface Wall {
  id: string;
  level: string;
  a: Vec2;
  b: Vec2;
  thickness: number;
  /** Optional override; defaults to the level's floor-to-floor height. */
  height?: number;
}

export type OpeningKind = 'door' | 'window';

export interface Opening {
  id: string;
  wall: string;
  kind: OpeningKind;
  /** Distance from wall start (a) to the opening's centre, metres. */
  offset: number;
  width: number;
  height: number;
  /** Height of the bottom of the opening above the floor (0 for doors). */
  sill: number;
  /** Door hinge side seen from wall a->b, and which face it swings to. */
  hinge?: 'start' | 'end';
  swingSide?: 'left' | 'right';
  /** Window panels (vertical divisions). */
  panels?: number;
}

/** A name pinned to a point. Rooms themselves are detected from the walls,
 *  and a tag names whichever detected room contains its point. */
export interface RoomTag {
  id: string;
  level: string;
  point: Vec2;
  name: string;
  /** Use class, drives the floor finish hatch. */
  use?: RoomUse;
}

export type RoomUse = 'living' | 'sleeping' | 'wet' | 'service' | 'circulation' | 'work' | 'retail' | 'outdoor';

/** Something on the ground other than the lot line: a brook, a buffer, a well, a spot height. */
export interface SiteFeature {
  id: string;
  kind: 'line' | 'area' | 'point';
  name: string;
  points: Vec2[];
  /** Ground height above sea level, metres (points). */
  elevation?: number;
}

export interface Site {
  /** Plot boundary, counter-clockwise, metres in plan coordinates. */
  boundary: Vec2[];
  /** Degrees clockwise from plan +y to true north. */
  north: number;
  /** Where plan [0, 0] is on the earth, for the sun, IFC and other tools. */
  latitude?: number;
  longitude?: number;
  address?: string;
  /** The boundary is a real lot (deed or map file), so it stays put on the earth: turning
   *  north or moving the house moves the lot round the plan instead. */
  surveyed?: boolean;
  /** One label per side as written in the deed: `at` is the side's first corner in `boundary`, `span` its edge count. */
  sides?: { at: number; span: number; label: string }[];
  /** The deed text the boundary was read from, kept so it can be corrected later. */
  deed?: { text: string; unit: 'ft' | 'm'; turn: number };
  features?: SiteFeature[];
  /** Smallest distance allowed between the building and the lot line, metres. */
  setback?: number;
  /** IANA time zone for the sun study, e.g. America/Halifax. */
  timeZone?: string;
}

export interface Underlay {
  level: string;
  /** data: URL of the image. */
  src: string;
  /** Position of the image's bottom-left corner in plan metres. */
  origin: Vec2;
  /** Size of the image in plan metres. */
  width: number;
  height: number;
  opacity: number;
}

export interface Project {
  format: 'atrium';
  version: 1;
  id: string;
  name: string;
  author?: string;
  levels: Level[];
  walls: Wall[];
  openings: Opening[];
  rooms: RoomTag[];
  site: Site;
  underlays?: Underlay[];
  /** Free text describing the brief the project was generated from. */
  brief?: string;
  updatedAt: string;
}

export const DEFAULTS = {
  exteriorWall: 0.3,
  interiorWall: 0.12,
  levelHeight: 3.0,
  slab: 0.25,
  door: { width: 0.9, height: 2.1 },
  window: { width: 1.4, height: 1.4, sill: 0.9 },
} as const;
