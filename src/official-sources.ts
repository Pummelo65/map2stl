// Where official 3D building models can be had (official3d.ts reads them): kept apart, free
// of three.js, so the page can tell whether to offer them without loading the 3D code.

import type { LngLat } from './geo';

// A source published as map sheets rather than 3D Tiles (official-sheets.ts): an ArcGIS
// feature layer lists them, each a zipped shapefile of its buildings, in this UTM zone.
export interface SheetSource {
  // The feature layer's address (ending in FeatureServer/<n>).
  index: string;
  zone: number;
}

// A city's detailed roofs for small areas (official-roofs.ts): archives each holding a file
// of CityGML per kilometre square of the UTM grid.
export interface RoofSource {
  // The UTM zone, and the 100 km row of northing, the squares are named in (a square's name:
  // easting minus 500 km, then the last two digits of its northing in kilometres).
  zone: number;
  row: number;
  archives: { url: string; squares: string }[];
  // Offered up to this side (meters): printed at a usual size, wider, the roofs' details
  // are under a nozzle line.
  maxM: number;
}

interface OfficialSourceBase {
  name: string;
  // [west, south, east, north] it covers.
  box: [number, number, number, number];
  author: string;
  license: string;
  // Where to read about it.
  url: string;
}

// `tiles`: 3D Tiles, 1.0 (b3dm) or 1.1 (glb), each vertex tagged with its building.
// `sheets`: map sheets (official-sheets.ts).
// `roofs`: detailed roofs for small areas (official-roofs.ts): a choice beside the plainer
// source, never the one taken by itself.
export type OfficialSource = OfficialSourceBase & ({ kind: 'tiles'; tileset: string } | { kind: 'sheets'; sheets: SheetSource } | { kind: 'roofs'; roofs: RoofSource });

export const OFFICIAL_SOURCES: OfficialSource[] = [
  {
    name: 'swissBUILDINGS3D',
    box: [5.9, 45.8, 10.5, 47.9],
    kind: 'tiles',
    tileset: 'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/tileset.json',
    author: 'swisstopo',
    license: 'free use (swisstopo open data)',
    url: 'https://www.swisstopo.admin.ch/en/landscape-model-swissbuildings3d-3-0-beta',
  },
  {
    // Every city that has LoD2 (265 of them in 2026), the latest year of each, in one
    // tileset: a child per city, each its own tileset.
    name: 'Project PLATEAU',
    box: [122.9, 24.0, 146.0, 46.0],
    kind: 'tiles',
    tileset: 'https://api.plateauview.mlit.go.jp/datacatalog/3dtiles/all-bldg-lod2-notexture-latest/tileset.json',
    author: 'MLIT Japan',
    license: 'Public Data License 1.0 (compatible with CC BY 4.0), modified',
    url: 'https://www.mlit.go.jp/plateau/',
  },
  {
    // 3DBAG: every building in the Netherlands, LoD2.2, from the BAG footprints and AHN
    // LiDAR. The release is in the path: newer ones are listed on docs.3dbag.nl.
    name: '3DBAG',
    box: [3.2, 50.7, 7.3, 53.6],
    kind: 'tiles',
    tileset: 'https://data.3dbag.nl/v20250903/cesium3dtiles/lod22/tileset.json',
    author: 'tudelft3d and 3DGI',
    license: 'CC BY 4.0, modified',
    url: 'https://docs.3dbag.nl/en/copyright/',
  },
  {
    // Hamburg's LoD2 buildings, the city's own 3D Tiles (its Masterportal lists them).
    name: "Hamburg's LoD2 buildings",
    box: [8.487, 53.394, 10.322, 53.932],
    kind: 'tiles',
    tileset: 'https://www.daten-hamburg.de/gdi3d/datasource-data/LoD2/tileset.json',
    author: 'Freie und Hansestadt Hamburg, Landesbetrieb Geoinformation und Vermessung (LGV)',
    license: 'dl-de/by-2-0, modified',
    url: 'https://www.govdata.de/dl-de/by-2-0',
  },
  {
    // Hamburg's detailed roofs (LoD3.0-HH), the city's own: for small areas, a choice beside
    // its LoD2 buildings. The centre's archive (area 1 of the five the city publishes).
    name: "Hamburg's detailed roofs (LoD3)",
    box: [9.9646, 53.4863, 10.1726, 53.9284],
    kind: 'roofs',
    roofs: {
      zone: 32,
      row: 59,
      archives: [{ url: 'https://www.daten-hamburg.de/opendata/3d_stadtmodell_lod3/LoD3-HH_Area1_2023_12_14.zip', squares: '6431 6432 6433 6434 6528 6529 6530 6531 6532 6533 6534 6627 6628 6629 6630 6631 6632 6633 6634 6728 6729 6730 6731 6732 6733 6734 6829 6830 6831 6832 6833 6834 6835 6836 6929 6930 6931 6932 6933 6934 6935 6936 7029 7030 7031 7032 7033 7034 7035 7036 7129 7130 7131 7132 7133 7134 7135 7229 7230 7231 7232 7233 7234 7235 7329 7330 7331 7332 7333 7334 7335 7431 7432 7433 7434 7435 7533 7534 7535 7633 7634 7635' }],
      maxM: 250,
    },
    author: 'Freie und Hansestadt Hamburg, Landesbetrieb Geoinformation und Vermessung (LGV)',
    license: 'dl-de/by-2-0, modified',
    url: 'https://suche.transparenz.hamburg.de/dataset/3d-gebaeudemodell-lod3-0-hh-hamburg17',
  },
  {
    // Helsinki's LoD2 city model. The path's id is the city's own: if it republishes, the
    // new one is in its 3D map's config (kartta.hel.fi/3d/configs).
    name: "Helsinki's 3D city model",
    box: [24.829, 60.091, 25.247, 60.296],
    kind: 'tiles',
    tileset: 'https://kartta.hel.fi/3d/datasource-data/16fc3fd5-df6d-4f48-bfd5-9aeee430a02f/tileset.json',
    author: 'City of Helsinki',
    license: 'CC BY 4.0, modified',
    url: 'https://kartta.hel.fi/3d/',
  },
  {
    // The Lands Department's 3D Spatial Data, every building in Hong Kong. Open without a
    // key today, though the API documents one (free, by email to 3dmap@landsd.gov.hk).
    name: "Hong Kong's 3D Spatial Data",
    box: [113.82, 22.15, 114.44, 22.57],
    kind: 'tiles',
    tileset: 'https://data.map.gov.hk/api/3d-data/3dsd/WGS84/building/tileset.json',
    author: 'the Government of the Hong Kong SAR (Lands Department), via the CSDI Portal',
    license: 'CSDI Portal terms of use, modified',
    url: 'https://portal.csdi.gov.hk/csdi-webpage/apidoc/3d-spatial-data-api',
  },
  {
    // Lower Saxony's LoD2 buildings, the survey office's: map sheets of a kilometre, read by
    // official-sheets.ts. Not every sheet exists (Celle has none), so an area can come up empty.
    name: "Lower Saxony's LoD2 buildings",
    box: [6.64, 51.3, 11.59, 53.9],
    kind: 'sheets',
    sheets: {
      index: 'https://services-eu1.arcgis.com/4v3xxN52w88W065F/arcgis/rest/services/lgln_opengeodata_lod2/FeatureServer/0',
      zone: 32,
    },
    author: 'Landesamt für Geoinformation und Landesvermessung Niedersachsen (LGLN)',
    license: 'CC BY 4.0, modified',
    url: 'https://ni-lgln-opengeodata.hub.arcgis.com/pages/3d-geb-udemodell-lod2',
  },
];

// The source covering any of an area (its outline), if any: the one under its middle first.
export function officialSourceFor(ring: LngLat[]): OfficialSource | undefined {
  const plain = OFFICIAL_SOURCES.filter((s) => s.kind !== 'roofs');
  return over(ring, plain);
}

// The detailed roofs over an area (its outline), if a city offers them there: the one under
// its middle first.
export function roofSourceFor(ring: LngLat[]): Extract<OfficialSource, { kind: 'roofs' }> | undefined {
  return over(ring, OFFICIAL_SOURCES.filter((s) => s.kind === 'roofs')) as Extract<OfficialSource, { kind: 'roofs' }> | undefined;
}

// The source among some that covers any of an area: the one under its middle first.
function over(ring: LngLat[], among: OfficialSource[]): OfficialSource | undefined {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const [w, s, e, n] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const [cx, cy] = [(w + e) / 2, (s + n) / 2];
  const overlaps = among.filter(({ box }) => box[0] <= e && box[2] >= w && box[1] <= n && box[3] >= s);
  return overlaps.find(({ box }) => cx >= box[0] && cx <= box[2] && cy >= box[1] && cy <= box[3]) ?? overlaps[0];
}
