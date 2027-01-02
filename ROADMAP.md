# Roadmap

Open work only: built items move to the README and CHANGELOG.

## Milestone 1.1: more official buildings

Swapping the OSM approximation for measured models. Google's photorealistic tiles can't be
used (their terms forbid extracting them), and no open worldwide photogrammetry exists.
Per source: an endpoint a browser can load (CORS), and the license.

Fit the reader as it is, to add next:

- **Luxembourg** (ACT, the whole country, LoD2.2, CC0): its tiles are found over the
  capital.
- **Zaragoza** (the city's LoD2, b3dm): to be tried again, its server dropped the
  connection.
- **Auvergne-Rhône-Alpes** (CRAIG, Licence Ouverte 2.0): about 15 urban areas (Clermont,
  Saint-Étienne, Valence, Vichy, the Isère…), each its own tileset with no common root: a
  source holding a list of tilesets.
- **Slovenia** (GURS): fits, but it's the public viewer's own API, not a published
  service, and how much of the country it covers is unclear.

An I3S reader: many cities publish their official models only as Esri scene layers (I3S
1.7+: JSON node pages, oriented boxes in lon/lat or Web Mercator, Draco meshes with a
feature index per vertex), keyless and open to browsers. One reader unlocks about 12:

- Estonia (the whole country, LoD2; EPSG:3301 coordinates, CC BY 4.0), Riga, Vilnius,
  Zagreb (one layer per district, open licence), Prague (IPR's own layer on ArcGIS Online,
  `Budovy_3D_WSL1`, CC BY), Vienna (SynerGIS's copy of the city's LoD2; license to be
  confirmed, the city's own is CC BY 4.0), Munich (Esri Deutschland's, from the Bavarian
  survey's LoD2, CC BY 4.0).
- Washington DC (2024, CC BY 4.0), Ottawa (2026, LoD2), Hong Kong (Esri China's copy of
  LandsD's buildings), Wellington (per suburb or ward, CC BY 4.0), Adelaide (the CBD), Perth.
- Calgary (the whole city): its open-data terms and the scene layer's "all rights
  reserved" disagree; to be cleared first. Licenses for Ottawa, Adelaide and Perth to be
  checked too.

A CityGML reader: some publish their models only as CityGML files per square kilometer or
county, large and in projected coordinates, read in a worker and cut to the selection:

- Berlin (LoD2 per km², EPSG:25833, dl-de/zero-2-0; its server lets a browser in),
  North Rhine-Westphalia (LoD2 per km², EPSG:25832, plain GML a browser can read in ranges;
  56 MB for a km² of central Cologne), Montreal (LoD2 tiles, CC BY 4.0), Brussels (UrbIS 3D,
  also GeoJSON), Poland (LoD2 in 10 voivodeships, LoD1 nationwide, zipped per county).
- Their servers' CORS to be checked one by one (Berlin's and NRW's answer; the others
  untested), and zips need unpacking in the browser (fflate, already used for bug reports).

Flat-roofed blocks: where there's no roof model, footprints with measured heights are still
better than OSM's guesses; extruded like OSM buildings, as their height:

- France (IGN's BD TOPO buildings on the Géoplateforme WFS, `BDTOPO_V3:batiment`: height
  and ground altitude, CORS open, Licence Ouverte), New York (NYC Open Data's building
  footprints, roof height in feet, CORS open), Vienna
  (the city's WFS of building bodies, top and ground heights, CORS open, CC BY 4.0), Toronto
  (3D massing, zipped shapefiles), Flanders (3D GRB LoD1, download only), Overture (heights
  worldwide, one PMTiles file a browser can read in pieces; for OSM buildings that have
  none).

Later, once their owners say yes: France's LoD2 (IGN's Bâtiments 3D: its server lets only
IGN's site in, and its terms ask for IGN's agreement; to ask on forum.geocommuns.fr),
Vienna's and Bavaria's own servers (no CORS), Germany's basemap.de (its license allows only
testing).

- **A key for Hong Kong:** its 3D Spatial Data works without a key today, but the API
  documents one (`?key=`), free on request by email to 3dmap@landsd.gov.hk. Ask for one,
  and confirm in the same email that a public web page may use it and that printing the
  buildings is fine, so the app doesn't depend on access that could close.

## Exports without slicer repair

Two counts decide whether a 3MF is clean: edges on more than two faces (what a slicer that
doesn't repair refuses at load) and triangle pairs crossing each other (what a slicer's
repair counts as self-intersections). Hamburg's rebuilt roof bodies are a heightfield now
and clean by themselves; what is left comes from the unions around them. Open, in order:

- **Slivers where bodies are united.** A roof structure joined to its body, two
  neighbouring buildings overlapping (a block's shared walls, grown a hair before the
  union so they overlap instead of touching): manifold-3d's union leaves slivers along the
  intersection curves, and the file's thousandth-of-a-millimetre grid folds them into
  crossing pairs — the hall export's 13 in Buildings, the centre square's 195. Making the
  bodies' outlines exact made it worse (coincident outlines overlap in long strips), so
  the fix belongs here: re-triangulate flat patches after the union, or keep the union's
  output from making slivers at all. `tmp/slicer/two-union.mjs` (in the gitignored test
  harness) shows two solids through the merge's own union for this.
- **The centre square's refused edges:** 4 left, from 6; the merge's mending gets them
  when the slivers above are gone.
- **Terrain on steep banks:** a handful of crossing pairs per square where the raster
  climbs steeply (the hall's waterfront: 5, each under 0.08 mm).
- **The centre square's streets:** one junction where streets meet a square makes 16
  crossing pairs in the Streets part — grooves of two shapes crossing where both outlines
  have a tip.
- **Rebuilt bodies' triangle count:** the lattice is half a nozzle wide and every rim point
  stays a corner, so the hall's body alone has 100,000 triangles. A lattice a nozzle wide
  would cut that several-fold.
- **A print from the 3MF-only export:** the user's first print (2026-12-31) came from a
  file OrcaSlicer had repaired first. The 3MF-only export loads in QIDI Studio without a
  message and slices; a print of it is not yet reported.

The two counts are made by `bad-edges.mjs` and `selfx.mjs` on the unpacked 3MF (in the
gitignored test harness, `tmp/analyze-3mf/scripts/`); OrcaSlicer's `--info` is lenient and
says `manifold = yes` with four-face edges left.

## Publishing

What a growing public needs.

- Our own Overpass instance (or a commercial extract service): the public servers are too
  busy and slow for many users.
- **Sketchfab without a token:** an approved integration (Sketchfab requires it for
  downloads without each user logging in), with our own server. Until then, a "Log in
  with Sketchfab" button instead of pasting a token needs our app registered with them.
