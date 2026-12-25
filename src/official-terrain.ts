// Official ground, where a state publishes one: Lower Saxony's DGM1, the terrain its LoD2
// buildings stand on. The AWS tiles are a radar surface model, about 30 m apart: in a town it
// lies some meters above the street (measured against the LoD2 floors: Hannover, 4 m above them
// at the median, one building in 16 within a meter), so an official building, which stands at
// its true height, would be buried in it. The state's model has a height every meter, from
// laser scanning: 0.2 m above the floors at the median (not 0: a floor is laid at its
// building's lowest corner), in the same height system as the buildings.
//
// An ArcGIS feature layer is the index, as for the buildings (official-sheets.ts): a feature
// per square kilometre holding the address of a GeoTIFF, 1000 by 1000 float meters in
// ETRS89 / UTM 32N, -9999 where there's no data. A third of the squares are listed twice,
// from an older survey and a newer one: the newer is taken.
//
// The heights go into the grid the tiles made (as coarse as that is, about 6 m), so everything
// made from a terrain is as it was. Past the state's border the tiles' heights stay, and the
// seam between the two is averaged over a few cells. Where the model can't be had, the tiles'
// ground stays.

import { indexOver } from './arcgis-index';
import { pixelLngLat, type Terrain, type TerrainSource } from './terrain';
import { lonLatToUtm } from './utm';

type Box = [number, number, number, number];

export const LGLN_DGM1: TerrainSource = {
  name: 'LGLN DGM1',
  license: 'CC BY 4.0',
  credit: 'terrain: LGLN DGM1 (CC BY 4.0), resampled, https://ni-lgln-opengeodata.hub.arcgis.com/pages/digitales-gel-ndemodell-dgm1',
  resolutionM: 1,
};

// The seam between a ground and the tiles' is averaged over this many cells each side; and a
// hole in a model is filled from its rim this far in, at most.
const SEAM_CELLS = 3;
const FILL_CELLS = 10;
// A square kilometre of ground is 3.75 MB.
const TILE_TIMEOUT_MS = 120_000;

// A square of a ground as read: its extent (the outer edges of its pixels, [west, south, east,
// north]), and the ground at a point of it between the pixel centers; NaN over the part not
// read or where there's no data.
interface Tile {
  square: Box;
  at: (east: number, north: number) => number;
}

interface Ground {
  // [west, south, east, north] it covers: elsewhere it isn't asked.
  box: Box;
  source: TerrainSource;
  // Its squares over an area: its box in degrees, and the same box in UTM meters.
  tiles: (area: Box, utm: Box, signal: AbortSignal) => Promise<Tile[]>;
}

const GROUNDS: Ground[] = [
  {
    box: [6.64, 51.3, 11.59, 53.9],
    source: LGLN_DGM1,
    tiles: async (area, utm, signal) => {
      const urls = await tilesOver(area, signal);
      const files = await Promise.all(
        urls.map(async (url) => {
          const res = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(TILE_TIMEOUT_MS)]) });
          if (!res.ok) throw new Error(`a terrain tile answered ${res.status}`);
          return new Uint8Array(await res.arrayBuffer());
        }),
      );
      return (await Promise.all(files.map((file) => geoTiff(file, utm)))).filter((tile): tile is Tile => tile !== null);
    },
  },
];

// The terrain with the official ground in it where there is any; `t` itself elsewhere, and
// wherever no ground could be had.
export async function officialTerrain(t: Terrain, signal: AbortSignal): Promise<Terrain> {
  const grounds = GROUNDS.filter(({ box }) => t.bbox[0] <= box[2] && t.bbox[2] >= box[0] && t.bbox[1] <= box[3] && t.bbox[3] >= box[1]);
  if (!grounds.length) return t;
  const utm = utmBox(t.bbox);
  // Each ground on its own: one that can't be had leaves the others, and the tiles past them.
  const found = await Promise.all(
    grounds.map(async (ground) => ({
      source: ground.source,
      tiles: await ground.tiles(t.bbox, utm, signal).catch((err) => {
        if (signal.aborted) throw err;
        console.warn(`${ground.source.name} couldn't be read; the tiles' ground stays where it was`, err);
        return [];
      }),
    })),
  );
  return fromSquares(t, found.flatMap(({ source, tiles }) => tiles.map((tile) => ({ tile, source })))) ?? t;
}

function fromSquares(t: Terrain, squares: { tile: Tile; source: TerrainSource }[]): Terrain | null {
  if (!squares.length) return null;

  // Each grid point: which square lies over it (and whose ground that is), and the ground there.
  const heights = new Float32Array(t.width * t.height).fill(NaN);
  const covered = new Uint8Array(heights.length);
  const used = new Set<TerrainSource>();
  for (let row = 0; row < t.height; row++) {
    const [lng, lat] = pixelLngLat(t, 0, row);
    const step = pixelLngLat(t, 1, row)[0] - lng;
    for (let col = 0; col < t.width; col++) {
      const [east, north] = lonLatToUtm(32, lng + col * step, lat);
      const i = row * t.width + col;
      for (const { tile, source } of squares) {
        if (east < tile.square[0] || east > tile.square[2] || north < tile.square[1] || north > tile.square[3]) continue;
        covered[i] = 1;
        const h = tile.at(east, north);
        if (Number.isFinite(h)) {
          heights[i] = h;
          used.add(source);
          break;
        }
      }
    }
  }
  if (!used.size) return null;
  fillHoles(heights, covered, t.width, t.height);
  // What's still open is past the grounds: the tiles' ground there, and the seam eased.
  const outside = new Uint8Array(heights.length);
  for (let i = 0; i < heights.length; i++) {
    if (Number.isFinite(heights[i])) continue;
    heights[i] = t.heights[i];
    outside[i] = 1;
  }
  easeSeam(heights, outside, t.width, t.height);

  let min = Infinity;
  let max = -Infinity;
  for (const h of heights) {
    if (h < min) min = h;
    if (h > max) max = h;
  }
  const [first, second] = used;
  return { ...t, heights, min, max, source: second ? both(first, second) : first };
}

// Two grounds in one area: both named and credited.
function both(a: TerrainSource, b: TerrainSource): TerrainSource {
  return {
    name: `${a.name} and ${b.name}`,
    license: `${a.license} and ${b.license}`,
    credit: [a.credit, b.credit?.replace(/^terrain: /, '')].filter(Boolean).join(', and '),
    resolutionM: Math.min(a.resolutionM, b.resolutionM),
  };
}

// A GeoTIFF read from its bytes, with the part of it that lies over `box` (and a little around,
// for the interpolation at the box's edge). Null where the box misses it.
async function geoTiff(bytes: Uint8Array<ArrayBuffer>, box: Box): Promise<Tile | null> {
  const { fromArrayBuffer } = await import('geotiff');
  // The library takes a buffer that is all GeoTIFF.
  const buffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const image = await (await fromArrayBuffer(buffer)).getImage();
  if (!isUtm32(image)) throw new Error(`a terrain tile is in ${image.getGeoKeys()?.ProjectedCSTypeGeoKey ?? "another state's grid"}`);
  // Pixels are squares from the top left corner of the tile; row 0 at the north.
  const [x0, y0, x1, y1] = image.getBoundingBox();
  const [width, height] = [image.getWidth(), image.getHeight()];
  const [dx, dy] = [(x1 - x0) / width, (y1 - y0) / height];
  if (!(dx > 0 && dy > 0) || Math.abs(image.getOrigin()[1] - y1) > dy / 1000) throw new Error('a terrain tile is not north up');
  // The columns and rows over the box, two pixels around.
  const col = (east: number) => Math.floor((east - x0) / dx);
  const row = (north: number) => Math.floor((y1 - north) / dy);
  const [c0, c1] = [Math.max(0, col(box[0]) - 2), Math.min(width, col(box[2]) + 3)];
  const [r0, r1] = [Math.max(0, row(box[3]) - 2), Math.min(height, row(box[1]) + 3)];
  if (c1 - c0 < 2 || r1 - r0 < 2) return null;
  const [cols, rows] = [c1 - c0, r1 - r0];
  const [band] = await image.readRasters({ window: [c0, r0, c1, r1], samples: [0] });
  const noData = image.getGDALNoData();
  return {
    square: [x0, y0, x1, y1],
    at: (east, north) => {
      const fx = (east - x0) / dx - c0 - 0.5;
      const fy = (y1 - north) / dy - r0 - 0.5;
      if (fx < 0 || fy < 0 || fx > cols - 1 || fy > rows - 1) return NaN;
      const [c, r] = [Math.min(Math.floor(fx), cols - 2), Math.min(Math.floor(fy), rows - 2)];
      const [tx, ty] = [fx - c, fy - r];
      const h = (rr: number, cc: number) => {
        const v = band[rr * cols + cc];
        // No data: as the file says (-9999), or no height at all.
        return !Number.isFinite(v) || v === noData || v < -1000 || v > 1e4 ? NaN : v;
      };
      const top = h(r, c) * (1 - tx) + h(r, c + 1) * tx;
      const bottom = h(r + 1, c) * (1 - tx) + h(r + 1, c + 1) * tx;
      return top * (1 - ty) + bottom * ty;
    },
  };
}

// The model's grid, ETRS89 / UTM 32N: by its code, or (the state writes none) by its name.
function isUtm32(image: import('geotiff').GeoTIFFImage): boolean {
  const keys = image.getGeoKeys();
  return [25832, 32632, 4647].includes(keys?.ProjectedCSTypeGeoKey) || /UTM.{0,12}32/.test(keys?.GTCitationGeoKey ?? '');
}

// A box in degrees as the one in the model's meters that holds it (ETRS89 taken for WGS84).
function utmBox([w, s, e, n]: Box): Box {
  const out: Box = [Infinity, Infinity, -Infinity, -Infinity];
  // A few points along each edge: the box turns a little from one grid to the other.
  const edge = (lng: (f: number) => number, lat: (f: number) => number) => {
    for (let k = 0; k <= 4; k++) {
      const [east, north] = lonLatToUtm(32, lng(k / 4), lat(k / 4));
      out[0] = Math.min(out[0], east);
      out[1] = Math.min(out[1], north);
      out[2] = Math.max(out[2], east);
      out[3] = Math.max(out[3], north);
    }
  };
  edge((f) => w + f * (e - w), () => s);
  edge((f) => w + f * (e - w), () => n);
  edge(() => w, (f) => s + f * (n - s));
  edge(() => e, (f) => s + f * (n - s));
  return out;
}

// Where a square lies but it has no data (a pixel, a strip, the bit of the square past the
// border), the ground around is carried in: each open pixel the average of its open-and-filled
// neighbors, as far in as FILL_CELLS. What stays open past that is left for the tiles.
function fillHoles(heights: Float32Array, covered: Uint8Array, width: number, height: number) {
  for (let pass = 0; pass < FILL_CELLS; pass++) {
    const next = heights.slice();
    let filled = 0;
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const i = row * width + col;
        if (!covered[i] || Number.isFinite(heights[i])) continue;
        let [sum, around] = [0, 0];
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const [r, c] = [row + dr, col + dc];
            if ((!dr && !dc) || r < 0 || c < 0 || r >= height || c >= width) continue;
            const v = heights[r * width + c];
            if (Number.isFinite(v)) [sum, around] = [sum + v, around + 1];
          }
        }
        if (around) {
          next[i] = sum / around;
          filled++;
        }
      }
    }
    if (!filled) return;
    heights.set(next);
  }
}

// Where the tiles' ground takes over from a ground's (past its border), the two can be some
// meters apart: both are averaged with their neighbors over a few cells each side of the seam,
// so it's a slope and not a wall.
function easeSeam(heights: Float32Array, outside: Uint8Array, width: number, height: number) {
  // The pixels along the seam, both sides of it...
  let band = new Uint8Array(heights.length);
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) if (differs(outside, row * width + col, row, col, width, height)) band[row * width + col] = 1;
  }
  if (!band.some(Boolean)) return;
  // ... and as many cells around them.
  for (let k = 1; k < SEAM_CELLS; k++) {
    const grown = band.slice();
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) if (!band[row * width + col] && beside(band, row * width + col, row, col, width, height)) grown[row * width + col] = 1;
    }
    band = grown;
  }
  // Each with itself and its four neighbors, as many times.
  for (let k = 0; k < SEAM_CELLS; k++) {
    const next = heights.slice();
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const i = row * width + col;
        if (!band[i]) continue;
        let [sum, count] = [heights[i], 1];
        if (col > 0) [sum, count] = [sum + heights[i - 1], count + 1];
        if (col < width - 1) [sum, count] = [sum + heights[i + 1], count + 1];
        if (row > 0) [sum, count] = [sum + heights[i - width], count + 1];
        if (row < height - 1) [sum, count] = [sum + heights[i + width], count + 1];
        next[i] = sum / count;
      }
    }
    heights.set(next);
  }
}

// Whether a pixel differs from one of its four neighbors in `mask` (past the grid's edge
// there's nothing to differ from).
function differs(mask: Uint8Array, i: number, row: number, col: number, width: number, height: number): boolean {
  return (col > 0 && mask[i - 1] !== mask[i]) || (col < width - 1 && mask[i + 1] !== mask[i]) || (row > 0 && mask[i - width] !== mask[i]) || (row < height - 1 && mask[i + width] !== mask[i]);
}

// Whether one of a pixel's four neighbors is set in `mask`.
function beside(mask: Uint8Array, i: number, row: number, col: number, width: number, height: number): boolean {
  return (col > 0 && mask[i - 1] === 1) || (col < width - 1 && mask[i + 1] === 1) || (row > 0 && mask[i - width] === 1) || (row < height - 1 && mask[i + width] === 1);
}

// Lower Saxony: the squares' addresses over a box, one per square: of two surveys the newer.
const SAXONY_INDEX = 'https://services-eu1.arcgis.com/4v3xxN52w88W065F/arcgis/rest/services/lgln_opengeodata_dgm1/FeatureServer/0';

async function tilesOver(box: Box, signal: AbortSignal): Promise<string[]> {
  const features = await indexOver(SAXONY_INDEX, box, 'dgm1,tile_id,Aktualitaet', false, AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
  const newest = new Map<number, { url: string; date: number }>();
  for (const { attributes: a } of features) {
    if (typeof a.dgm1 !== 'string' || !a.dgm1) continue;
    const date = Number(a.Aktualitaet) || 0;
    const had = newest.get(a.tile_id);
    if (!had || had.date <= date) newest.set(a.tile_id, { url: a.dgm1, date });
  }
  return [...newest.values()].map(({ url }) => url);
}
