# Atrium

An open-source, self-hosted architectural design tool for the browser. Describe a building in
plain words (or trace a plan image), and Atrium generates one connected building model. Plans,
elevations, sections, a site plan, schedules and a 3D model are all derived from that model, so
when you edit a wall, every drawing and export follows.

Licensed under the **GNU AGPL-3.0-or-later** (see `LICENSE`).
Bug reports and ideas are welcome. Outside code can't be accepted yet: see `CONTRIBUTING.md`.

## What it does

- **Brief → building.** Type "Three bedroom two storey family house with a study" and get
  levels, walls, doors, windows, a stair and named rooms. It works offline with a built-in
  planner. With an Anthropic credential, Claude reads freer briefs and can trace walls from a
  plan image.
- **Plan editor.** Draw walls with end, angle, on-wall and grid snapping. Drag walls and nodes
  (joined walls stay attached). Place doors and windows, name rooms, and measure. Undo/redo
  goes 200 steps back, and the project autosaves in the browser.
- **Rooms are found, not drawn.** Rooms come from the wall graph, so splitting a room with a
  wall gives you two rooms with live net areas.
- **Drawings board.** Plans, four elevations, two sections and the site plan, with ISO 128
  line weights, AIA layers, dimension chains, door swings and stairs.
- **Sloped roofs.** Gable and hip roofs, several per house, joined where they meet. Set the pitch,
  overhang, wall height, ridge direction and what each end does, including a **glass gable** over a
  vaulted room. The slopes, gables and ceilings show in every drawing, the 3D view and the exports,
  and a roof plan gives the outline and the pitch of each slope.
- **Your real lot.** Paste the bearings from a deed ("thence N 41 degrees 22 minutes 9 seconds E
  318.46 feet...") or open a KML, GPX, GeoJSON or Lot Mapper file. Atrium draws the lot, says how
  well the deed closes and how its area compares with the one stated, then lets you drag and turn
  the house on it with live distances to the line. Give it both, and it lays the deed's exact shape
  over the mapped position. Nothing is sent to a map service.
- **Sun study.** Real shadows for any date and clock time at the site, with sunrise, sunset and a
  play button. Positions agree with NREL's solar algorithm to 0.02 degrees.
- **Checks.** Flags the building crossing the lot line or your setback, openings outside walls, heads above the ceiling, rooms you can't reach
  through doors, and tiny rooms.
- **Exports.** PDF drawing set (A3 sheets with title blocks), **IFC4** (spaces, storeys,
  walls with voids, doors, windows, slabs and roofs; validated with web-ifc), **DXF R12**
  (validated with ezdxf), SVG and glTF (.glb).
- **Unreal Engine.** Export a ready-to-open Unreal project: the house, its lot, brooks, the sun
  from the sun study, and cameras inside and out. Double-click it and the house builds itself; export
  again after a change and it rebuilds, keeping whatever you added in Unreal. Siding, shingles, gravel
  and trees come along, in materials you can swap for your own.
- **3D.** A three.js model with shadows and a "show up to level" cutaway.

## Run it

Needs Node 20 or later.

```powershell
npm install
npm run build
npm start
```

Then open http://localhost:5180. For development, run `npm start` and `npm run dev` side by
side. Vite serves the UI and sends `/api` requests to port 5180.

With Docker:

```powershell
docker build -t atrium .
docker run -p 127.0.0.1:5180:5180 -v atrium-data:/data atrium
```

### Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `HOST` | `127.0.0.1` | Address to listen on. The default is this computer only. `0.0.0.0` opens it to your network |
| `PORT` | `5180` | HTTP port |
| `ATRIUM_DATA` | `data/projects` | Where server-saved projects are kept (JSON files) |
| `ATRIUM_DIST` | `dist` | Built UI to serve |
| `ATRIUM_MODEL` | `claude-opus-5-5` | Claude model for brief reading and tracing |
| `ATRIUM_AI` | on | Set to `off` to force the offline planner |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_PROFILE` | none | Any of these turns the AI features on |

To use the AI features on your own machine, sign in with `ant auth login` (or set
`ANTHROPIC_API_KEY`) and start the server with `ANTHROPIC_PROFILE=default` set. API calls are billed
to that account. Without a credential, everything except AI brief reading and AI tracing works
offline.

Atrium has no accounts or passwords. Anyone who can reach the port can read and overwrite saved
projects, and use the AI features on your credit. Keep it on `127.0.0.1`, or put it behind a VPN
(such as Tailscale) or a reverse proxy with a login before opening it up.

## Tests

```powershell
npm test
```

The suite covers deeds (200 random lots, round trip), map files, sun positions against 100 values
from pvlib, room detection, sloped roofs (300 random groups of joined roofs), surfaces that would flicker in 3D, the generator across six briefs (every result valid and
reachable), editing, IFC parsing with web-ifc, and a DXF structure check. One test runs an
`ezdxf` audit and needs Python with `pip install ezdxf`.

`npm run test:e2e` builds nothing itself: run `npm run build` first. It starts the server on a spare
port and drives the real app in Chromium (generate, drag, draw, undo, reload, export). It needs
`npx playwright install chromium` once.

GitHub Actions runs all of this on every pull request.

`npx tsx scripts/samples.ts` writes example SVG, PDF, IFC, DXF and JSON files to `samples/`.

## Known limits

- DWG export is not built in. Export DXF and convert it with the free ODA File Converter if
  you need DWG.
- DXF uses R12, so walls appear as outlines without hatch fills.
- No real-time collaboration yet. Projects save to the browser and to the server as files.
- AI was tested live on 2026-12-13 with `claude-opus-5-5`. A brief call took 6 s and produced a
  valid 2-level building. A trace call took 34 s on a rendered plan: 22 walls, 14 openings and
  7 closed, named rooms. How accurate traced dimensions are on real scans has not been measured.
- The offline planner makes double-loaded rectangular layouts. Room areas land within about
  8% of the brief (median), with larger misses on levels that absorb spare area.

- Lots are a planning aid, not a legal survey. Bearings are used as written; old deeds often use
  magnetic north, which you can correct by hand or by adding a map file. Old units (chains, rods,
  links) are read in feet of 0.3048 m.
- Roofs are drawn as shapes, not framing: no trusses, rafters, snow loads or valley flashing. Each roof
  covers one rectangle, so roofs over angled wings are not supported.
- The sun study assumes flat ground with no trees, hills or neighbouring buildings.

## Unreal Engine

Export → **Unreal Engine project (.zip)**, unzip, and double-click `AtriumHouse.uproject`. It needs
Unreal Engine 5.9 (built and tested on 5.9.0; Unreal offers to convert for other versions). Without
a browser: `npx tsx scripts/unreal-project.ts <out folder> [project.atrium.json] [date] [minutes] [zone]`.

Atrium and Unreal stay separate programs that pass files. Epic's licence does not allow its engine to
be combined with copyleft code such as Atrium's, so no Atrium code goes into the Unreal project. The
two scripts that do go in it live in `integrations/unreal` under the **MIT License**. Keep it that way:
contributions to that folder must be MIT, and must not copy from the rest of Atrium.

Areas on the site named *woods*, *forest* or *trees* fill with spruces, and areas named *driveway*,
*patio*, *walk* or *parking* are laid in gravel. The trees are placeholders, not a survey of yours.
Materials live in `Content/Atrium/Materials` and stay as you leave them unless you change that colour
in Atrium.

Not carried over yet: stairs and the slope of the ground.

## Layout

```
src/model      building model, room detection, editing, checks
src/generate   brief parser, layout generator, trace import
src/site       deeds, map files, placing the house, sun position
src/drawing    renderer-neutral drawings: plan, elevation, section, site, SVG
src/export     IFC4, DXF, PDF
src/three      3D model builder
integrations   Unreal Engine import scripts (MIT)
src/app        React UI
server         node:http server: static files, AI endpoints, project storage
```
