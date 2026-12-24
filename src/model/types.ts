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
  /** How a door works: hinged (the default), a glass slider, or an overhead garage door. */
  style?: 'swing' | 'slide' | 'overhead';
}

/** `gable`: a wall runs up to the roof. `hip`: the roof slopes down here too. `join`: it runs on into the roof next door. */
export type RoofEnd = 'gable' | 'hip' | 'join';

/** A sloped roof over one rectangular part of the building. Where roofs overlap, the higher one shows. */
export interface Roof {
  id: string;
  name: string;
  /** The part of the building it covers, to the outside faces of its walls: west, south, east, north. */
  rect: [number, number, number, number];
  /** Top of the walls it sits on, above project zero, metres. */
  eave: number;
  /** Rise over run: 0.5 is 6 in 12. */
  pitch: number;
  overhang: number;
  /** Which way the ridge runs: east-west (x) or north-south (y). */
  ridge: 'x' | 'y';
  /** The two ends of the ridge: west then east, or south then north. */
  ends: [RoofEnd, RoofEnd];
  /** Height of the roof surface above the wall top, at the outside of the wall. Raised-heel trusses have more. */
  heel?: number;
  /** The ceiling follows the roof, instead of lying flat at the wall tops. */
  vaulted?: boolean;
  /** Glass in the gable at that end. */
  glass?: [boolean, boolean];
}

/** Outside colours, as #rrggbb. */
export interface Finish { siding?: string; roof?: string; trim?: string; garageDoor?: string; pattern?: 'lap' | 'board' | 'plain' }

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
  /** Sloped roofs. Anything they leave uncovered keeps a flat roof. */
  roofs?: Roof[];
  finish?: Finish;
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
