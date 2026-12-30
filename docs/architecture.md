# Architecture

A static web app: TypeScript, [Vite](https://vite.dev), [MapLibre GL JS](https://maplibre.org)
for the map, [Three.js](https://threejs.org) for 3D. No backend: the browser talks
directly to public open-data services. The two exceptions are Cloudflare Pages Functions:
the bug report (`functions/api/bug-report.ts`), and a byte range of Hamburg's terrain
archive (`functions/api/hh-dgm.ts`), which the city's host won't let a page read directly.

```sh
npm run dev      # dev server with hot reload, http://localhost:5173
npm run build    # type-check (tsc --noEmit) + production build in dist/
npm run preview  # serve dist/
```

## Branches and deploys

The site is hosted on [Cloudflare Pages](https://pages.cloudflare.com), which builds the
repository on every push.

| Branch | What it holds | Where it's published |
|---|---|---|
| `main` | The released app: only releases land here, each tagged (`v1.0.0`, …) with a GitHub release | [map2stl.pages.dev](https://map2stl.pages.dev), the public site |
| `dev` | Day-to-day development; merged into `main` at each release | [dev.map2stl.pages.dev](https://dev.map2stl.pages.dev), a preview |
| `bug-reports` | The bug reports' files (each report's `screenshot.png` and `context.json` under `reports/<date>-<code>/`), linked from their issues. Written only by the bug-report function, never merged, commits marked `[skip ci]` so it isn't built | nowhere |

Keeping the reports' files on their own branch keeps `main` and `dev` free of them. Delete a
report's folder only once its issue is closed: the issue's screenshot and context link to
it.

A release: bump the version (`npm version x.y.z --no-git-tag-version`), move the
changelog's Unreleased section under the new version, commit on `dev`, fast-forward `main`
to it, tag `vx.y.z`, push both and the tag, and create the GitHub release from the
changelog section.

The Cloudflare project builds with `npm run build` into `dist/`, with `NODE_VERSION=22`, and
has the secret `GITHUB_TOKEN` (fine-grained, this repository: Issues and Contents read and
write) for the bug-report function.

## Data flow

```
search / map ──► Selection ──► fetchAreaData ──┬─► quick: vector tiles (1–3 s) ──────┐
 (draw.ts)      (center, size,                 ├─► full: Overpass, in parts (30–90 s) ┤
                 rotation[, points])           ├─► terrain: Terrarium tiles (+ DGM1) ─┤
                                               └─► sea depths (areas with sea) ───────┤
                                                                                      ▼
                                              AreaData { osm, terrain, bathymetry, detail }
                                                 │                │
                                   map preview ◄─┘                └─► 3D view
                                   (preview.ts)          applyEdits → clipToSelection
                                                         → meshes (viewer/*)
                                                                  │
                                                                  ├─► print: STL, 3MF (print-worker)
                                                                  └─► scene: GLB, glTF (viewer/gltf.ts)
```

1. **Selection** (`selection.ts`): stored as center + half sizes + rotation, so it can be
   moved, scaled and rotated in place; free shapes add their points normalized to −1…1 in
   the shape's own frame. The outline ring is derived from these.
2. **Fetching** (`area-data.ts`): terrain, the quick tile data and the Overpass query start
   together. The quick version is handed over as soon as it's ready; the function resolves
   with the full one. Overpass is asked in parts sized by the answer predicted from the
   quick data, and sea depths come from `bathymetry.ts` when the area has sea. The quick
   version goes with the tiles' ground; where a state or city has its own terrain
   (`official-terrain.ts`), the full one stands on it.
3. **OsmData** (`osm.ts`): the common format both sources produce: buildings, roads,
   railways, water areas and lines, green areas, trees, structures, surfaces, paved areas.
   Coordinates are `[lng, lat]`; widths and heights in meters.
4. **3D** (`viewer/`): building edits are applied, everything is cut to the selection
   outline, then turned into meshes in a local metric frame.
5. **Export** (`export.ts`, in `print-worker.ts`): the same scene built as closed solids in
   millimeters, ground layers carved in (`print-ground.ts`), made into closed solids
   (`shells.ts`), merged with manifold-3d (`merge.ts`) and written as STL or 3MF
   (`export-files.ts`). GLB and glTF are written from
   the 3D view itself (`viewer/gltf.ts`).

## Files

| File | Role |
|---|---|
| `src/main.ts` | Map setup and all panel wiring (selection, fetching, layers, 3D, editing) |
| `src/search.ts` | Photon search box (towns, streets, addresses, landmarks) as a combo box a screen reader can use |
| `src/nav.ts` | Orbit drag (grabbed point follows the cursor) and the navigation control (zoom, compass, 2D/3D, Describe view) |
| `src/draw.ts` | Drawing shapes on the map, free shapes, edit handles; the same by keyboard (a shape around the view's center, points put with Enter) |
| `src/announce.ts` | The one status line a screen reader reads (`say`); each message replaces the last |
| `src/sight.ts` | The view in words (zoom, direction, the names in sight) and when it is said |
| `src/selection.ts` | The `Selection` type, outline, handles, persistence |
| `src/geo.ts` | Spherical geometry and polygon helpers |
| `src/area-data.ts` | Fetch orchestration (quick, full, terrain), request parts sized by predicted answer, per-layer summary |
| `src/vector-tiles.ts` | Quick data from OpenMapTiles vector tiles |
| `src/overpass.ts` | Overpass client: mirrors, retries, per-server timeout, browser cache |
| `src/osm.ts` | Overpass query, sorting into categories, multipolygons, heights |
| `src/coast.ts` | Sea polygons rebuilt from coastline lines, or the tiles' ocean where they can't tell |
| `src/terrain.ts` | Terrarium tiles → elevation grid, sampling; where a terrain's heights are from (`TerrainSource`) |
| `src/bathymetry.ts` | Sea depths: EMODnet in European seas, NOAA ETOPO 2022 and coastal DEMs elsewhere |
| `src/official-terrain.ts` | Official terrain where a state or city has one (Lower Saxony's DGM1, squares listed by an ArcGIS index; Hamburg's DGM1, squares in one zip read by ranges): read into the tiles' grid, so official buildings stand on the ground; tiles' heights past the border, the seam eased |
| `src/zip-range.ts` | A zip archive on a server, read a byte range at a time: its directory, then one file (Hamburg's terrain squares); or a file whose place is known from before, in one range (Hamburg's detailed roofs). Deflate64 by zlib-streams' WebAssembly, as browsers can't read it |
| `src/arcgis-index.ts` | An ArcGIS feature layer queried by box: the indexes of the official sheets and terrain tiles |
| `src/utm.ts` | UTM ↔ longitude/latitude (Krüger's series), for Germany's official data |
| `src/official-sources.ts` | Where official 3D buildings exist (swissBUILDINGS3D, 3DBAG, PLATEAU, Hamburg, Lower Saxony, Helsinki, Hong Kong): 3D Tiles, map sheets or detailed roofs; with the place of each of Hamburg's roof squares in its archive; which squares lie over an area; free of three.js |
| `src/official-sheets.ts` | Official buildings published as map sheets (Lower Saxony): the ArcGIS index queried by box, each sheet's zipped MultiPatch shapefile read, its buildings cleaned into closed bodies |
| `src/official-roofs.ts` | Hamburg's detailed roofs (LoD3.0-HH): the CityGML of a kilometre square read in one range, its buildings made solids piece by piece with `close-solids.ts` (structures too thin for the nozzle or floating left out, near ones joined; a building with no solid read from its boundary surfaces; a body that won't close rebuilt under its roof); for areas up to 250 m |
| `src/close-solids.ts` | Open polygons (a model's faces) made closed solids: points welded, rims capped, faces triangulated, the narrowest measure of a piece, its distance to another, and a bridge between the two; a roof that won't close stands rebuilt, one solid per plane region, a hair overlapped where the regions meet (manifold-3d) |
| `src/zlib-streams.d.ts` | Type declarations for zlib-streams, which ships without any |
| `src/official3d.ts` | Reads official 3D buildings (3D Tiles: 1.0 b3dm and 1.1 glb, Draco, meshopt; or sheets, see `official-sheets.ts`; or detailed roofs, see `official-roofs.ts`, with the plainer model behind each building that fails) and matches them to OSM buildings |
| `src/official-worker.ts` | Reads the official models off the main thread, reporting progress |
| `src/commons.ts` | Openly licensed 3D models on Wikimedia Commons (Wikidata model, depicts, name) |
| `src/sketchfab.ts` | Downloadable 3D models on Sketchfab: search, and download with the user's token |
| `src/model-assets.ts` | The 3D models standing in for buildings: what each is and where it came from |
| `src/model-files.ts` | Reads STL, OBJ, glTF/GLB and zipped glTF into triangles, simplifying huge scans |
| `src/model-worker.ts` | Reads model files off the main thread |
| `src/eta.ts` | Download time estimate (ridge regression toward measured defaults) |
| `src/preview.ts` | MapLibre layers showing the fetched data |
| `src/clip.ts` | Cuts data to the selection outline (polygon-clipping, line splitting) |
| `src/edits.ts` | Object edits (delete, size, height, width, prints as) and applying them |
| `src/local.ts` | Local metric frame: meters east/south of the selection center |
| `src/viewer/viewer.ts` | Three.js scene, lights, camera, layer toggles, picking |
| `src/viewer/terrain-mesh.ts` | Terrain tile: grid cut exactly to the outline, walls, base |
| `src/viewer/ground.ts` | Flat layers painted into the terrain texture |
| `src/viewer/objects.ts` | Buildings, structures, bridges, trees |
| `src/forest.ts` | Forests as one canopy of treetops |
| `src/boats.ts` | Boats moored along piers |
| `src/viewer/models.ts` | 3D models fitted in place of buildings and bridges |
| `src/viewer/relief.ts` | Relief shading: steep ground as rock, hollows darker |
| `src/viewer/scene.ts` | The shared frame (local meters, bounds, terrain heights) for the 3D view and the export |
| `src/viewer/ground-pick.ts` | What street, river or area lies under a click on the ground |
| `src/viewer/drape.ts` | Flat layers laid on the terrain as solids for the print |
| `src/export.ts` | The printable model: closed solids in millimeters, a part per layer |
| `src/print-ground.ts` | Streets, water, parks, squares and sand carved into the print |
| `src/print-worker.ts` | Builds the print preview and the files off the main thread |
| `src/shells.ts` | Triangles seen as a surface: the shells they form, and `mend`, which makes closed solids of what it can (duplicates out, open rims patched, sheets dropped) |
| `src/merge.ts` | Unites the solids into one watertight solid per part (manifold-3d); what can't be made solid is left out and counted. Pieces the data has hovering are settled: small or very high ones are left out, the rest stand on pillars the file adds under them |
| `src/export-files.ts` | Binary STL and colored 3MF, with the OpenStreetMap credit |
| `src/viewer/roofs.ts` | Roof shapes from `roof:shape`, each checked to close over its outline and to hang nowhere outside it (a roof that would start in mid-air is declined, and the flat top is drawn instead) |
| `src/viewer/gltf.ts` | The 3D view as GLB / glTF: relief baked into the texture, trees as one mesh |
| `src/bug-report.ts` | The "?" bug report: message, context, screenshot, recent errors; posted to the function, or zipped |
| `functions/api/bug-report.ts` | Cloudflare Pages Function: turns a report into a GitHub issue (files on the `bug-reports` branch) |
| `functions/api/hh-dgm.ts` | Cloudflare Pages Function: hands the app a byte range of Hamburg's terrain archive (its host sends no cross-origin permission); each range kept in the edge cache |
| `functions/_lib/hh-dgm.ts` | That pass-through's logic, shared with the dev server (a plugin in `vite.config.ts` stands in for the function) |
| `src/dev-log.ts` | Dev server only: records from real use (each request's size and time) to `debug/*.jsonl` |
| `src/flatten.ts` | Takes big buildings' bumps out of the worldwide terrain tiles |
| `src/viewer/scene-objects.ts`, `src/viewer/objects-worker.ts` | The 3D view's objects built in a worker, as arrays |
| `src/credits.ts` | Credits a model's sources ask for (3MF, glTF, the export card) |
| `src/viewer/mesh.ts` | Triangle collector with per-triangle owners, OSM color parsing |

## Design decisions

- **No API keys, no backend.** Every source is free and keyless (Sketchfab downloads use
  the user's own token), so the app can be served
  as static files. The price is depending on shared public servers (Overpass, Photon);
  see the roadmap for self-hosting before heavy public use.
- **Quick then full data.** Overpass is complete but slow and often overloaded; the base
  map's vector tiles are instant but simplified. Showing the tiles first and swapping in
  Overpass keeps the app responsive and gives a fallback when every server fails.
- **Cookie-cutter clipping.** Everything touching the selection is fetched, then cut to the
  outline before meshing, so the model ends exactly at the tile edge. Edits happen before
  the cut, so an enlarged landmark is still trimmed.
- **Coordinates.** Data stays in `[lng, lat]`. Meshes use a local frame (x east, z south,
  y up) around the selection center: accurate to well under a meter over a few km. The
  terrain grid lives in Web Mercator pixel space; the tile cut happens there so heights
  interpolate exactly on the terrain surface.
- **One mesh per layer.** Each layer is merged into a single geometry (one draw call);
  buildings keep a per-triangle owner index so clicks can be traced back to one building.
- **Roofs** are strips between the eave outline and an inner outline (a ridge line, a
  point, or shrinking rings): exact for rectangles, approximate otherwise.
- **Screen readers get words, not the map.** One polite live region (`announce.ts`) says
  everything that happens: what was found, what was drawn, what the view shows, what's in
  the model. A message replaces the one before it, so nothing is said twice, and a move
  the app makes itself isn't described over a message (a fit to the area, the tilt into
  3D). What can be done with a mouse can be done with the keyboard: a shape is drawn
  around the center of the view and sized in number fields, objects are picked by name.

## Testing

There's no automated test suite yet. Changes are checked with `npm run build` (strict
type-checking) and by driving the app in a headless browser (Playwright) against saved
Overpass answers, to avoid loading the public servers. For the screen reader side, the
browser is driven with real key events and Chrome's accessibility tree and the status
line are read back; it hasn't been checked against a real screen reader beyond that.
