// Hamburg's detailed roofs (LoD3.0-HH), for small areas: the city's 3D building model with
// its roofscape (dormers, chimneys, roof structures over a square metre, overhangs), from
// 2020 aerial images. Published as one zip per area, each holding a file of CityGML per
// kilometre square of ETRS89/UTM 32, packed Deflate64. www.daten-hamburg.de lets any page
// read them by byte ranges, so one square is had alone (zip-range.ts), as the terrain is:
// the registry (official-sources.ts) says where every square's file sits in its archive, as
// an archive's directory is far too big to read for one file.
//
// A square is nothing a print can take as it is. Each building is a solid over its body
// (walls, roof, ground) plus "installations" (the roof structures) that are open where they
// meet the roof and no part of that solid. Half the bodies have holes (a structure lacking a
// side, a face squashed flat). Some buildings come with no solid at all: the city stores
// their faces in boundary surfaces (walls, roof, ground), which are read instead. So every
// building is made a solid piece by piece (close-solids.ts):
//   - a structure narrower than the nozzle line is left out: it couldn't print;
//   - one within GAP_M of the body is joined to it (bridged);
//   - one farther off floats in the air: left out;
//   - a body that won't close is rebuilt as what stands under its roof (underUpward in
//     close-solids.ts: a heightfield on a lattice half a nozzle wide, standing on the body's
//     lowest point, overhangs filled in); a building whose rebuilt body comes to nothing gives way to the
//     simpler official model (official3d.ts: the city's LoD2 tiles, then OpenStreetMap's).
// Measured on the three centre squares (1,278 buildings): two bodies in three close; the
// rest stand rebuilt under their roof.

import { loadManifold, type Wasm } from './merge';
import { bridged, closeShell, narrowest, shellOf, Surface, toSolid, underUpward, type Face } from './close-solids';
import { entryRange, httpRanges, localEntry, unpack, type RangeSource } from './zip-range';
import { lonLatToUtm, utmToLonLat } from './utm';
import type { LngLat } from './geo';
import { ROOF_REACH_M, roofSquareCentre, roofSquaresIn, type RoofSource } from './official-sources';

type Pt = [number, number, number];
type Solid = InstanceType<Wasm['Manifold']>;
// Longitude, latitude to (east, north) metres on the area's plane.
type ToPlane = (p: LngLat) => LngLat;

// A structure this far from its body (metres) is joined to it; farther off it floats.
const GAP_M = 1;
// Points of a body this close are one point, on closing (close-solids.ts): the city's data
// has corners that should meet a hair apart, and at a centimetre — a tenth of a millimetre
// on a 20 cm print of a 200 m square, under any nozzle line — almost all of them meet. On
// the three squares tried it closed 90 of 113, 403 of 568 and 895 of 1006 bodies, where
// half a millimetre closed 87, 395 and 872. (Rounding the outlines onto a centimetre grid
// was tried instead and closed FEWER: corners a few millimetres apart round onto opposite
// sides of a cell border, and the hair between them grows to a centimetre.)
const GRID_M = 0.01;
// A piece of a body standing at most this above the body's lowest point stands on the
// ground like the body does: the terrain carries it.
const GROUND_M = 0.5;
// How long one request to an archive may take.
const TIMEOUT_MS = 300_000;

// The squares a selection touches (roofSquaresIn), nearest its middle first: `at` their
// middles in degrees.
export function roofSquaresOver(source: RoofSource, ring: LngLat[]): { name: string; at: [number, number] }[] {
  let [cx, cy] = [0, 0];
  for (const [lng, lat] of ring) {
    const [x, y] = lonLatToUtm(source.zone, lng, lat);
    [cx, cy] = [cx + x / ring.length, cy + y / ring.length];
  }
  return roofSquaresIn(source, ring)
    .map((name) => {
      const [e, n] = roofSquareCentre(source, name);
      return { name, at: utmToLonLat(source.zone, e, n) };
    })
    .sort((a, b) => far(a.at, cx, cy, source) - far(b.at, cx, cy, source));
}

// How far a square's middle is from a point in UTM metres: the plane's scale.
function far(at: [number, number], x: number, y: number, source: RoofSource): number {
  const [sx, sy] = lonLatToUtm(source.zone, at[0], at[1]);
  return Math.hypot(sx - x, sy - y);
}

// A square's buildings that could be made solid, each its triangles on the plane (east,
// north, up), and how many of its structures were left out.
export async function readRoofSquare(source: RoofSource, name: string, toPlane: ToPlane, box: [number, number, number, number], nozzleM: number, progress: (done: number, total: number) => void): Promise<{ triangles: Float32Array; dropped: number }[]> {
  const bytes = await squareBytes(source, name);
  const text = new TextDecoder().decode(bytes);
  // UTM to the plane is one scale and one turn: taken from three points, exact to a
  // millimetre across a square.
  const [e0, n0] = roofSquareCentre(source, name);
  const sample = (de: number, dn: number) => toPlane(utmToLonLat(source.zone, e0 + de, n0 + dn));
  const [p0, p1, p2] = [sample(0, 0), sample(100, 0), sample(0, 100)];
  const [a, b, d, e] = [(p1[0] - p0[0]) / 100, (p2[0] - p0[0]) / 100, (p1[1] - p0[1]) / 100, (p2[1] - p0[1]) / 100];
  const east = (x: number, y: number) => p0[0] + a * (x - e0) + b * (y - n0);
  const north = (x: number, y: number) => p0[1] + d * (x - e0) + e * (y - n0);

  // Every building's block, by its first point: only those within reach of the box are read.
  const starts: number[] = [];
  for (let m = BUILDING.exec(text); m; m = BUILDING.exec(text)) starts.push(m.index);
  const out: { triangles: Float32Array; dropped: number }[] = [];
  // (The geometry library is loaded only once there is a building to close.)
  let wasm: Wasm | null = null;
  for (let i = 0; i < starts.length; i++) {
    const block = text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : text.length);
    const first = FIRST.exec(block);
    if (first) {
      const [x, y] = [east(Number(first[1]), Number(first[2])), north(Number(first[1]), Number(first[2]))];
      if (x >= box[0] - ROOF_REACH_M && x <= box[2] + ROOF_REACH_M && y >= box[1] - ROOF_REACH_M && y <= box[3] + ROOF_REACH_M) {
        wasm ??= await loadManifold();
        const solid = closeBuilding(wasm, building(block, east, north), nozzleM);
        if (solid) out.push(solid);
      }
    }
    if ((i & 15) === 15) progress(i + 1, starts.length);
  }
  progress(starts.length, starts.length);
  return out;
}

const BUILDING = /<bldg:Building [^>]*>/g;
const FIRST = /<gml:posList[^>]*>\s*(-?[\d.]+)\s+(-?[\d.]+)/;
const POLY = /<gml:Polygon gml:id="([^"]+)"[^>]*>([\s\S]*?)<\/gml:Polygon>/g;
const RING = /<gml:(exterior|interior)>([\s\S]*?)<\/gml:\1>/g;
const POS = /<gml:posList[^>]*>([^<]*)<\/gml:posList>/g;
const SOLID = /<bldg:lod3Solid>([\s\S]*?)<\/bldg:lod3Solid>/;
const HREF = /xlink:href="#([^"]+)"/g;
const PART = /<bldg:outerBuildingInstallation>([\s\S]*?)<\/bldg:outerBuildingInstallation>/g;
const SURFACES = /<bldg:lod3MultiSurface>([\s\S]*?)<\/bldg:lod3MultiSurface>/g;

// A building's polygons, in metres on the plane: its body's (the faces its solid is made
// of, or, where the city published no solid, the faces of its own boundary surfaces) and
// each installation's. Null where it has neither.
function building(block: string, east: (x: number, y: number) => number, north: (x: number, y: number) => number): { body: Face[]; parts: Face[][] } | null {
  const polygons = new Map<string, string>();
  for (const [, id, inner] of block.matchAll(POLY)) polygons.set(id, inner);
  const face = (id: string): Face => {
    const rings: Pt[][] = [];
    // (The match: the whole, the ring's kind, its text.)
    for (const [, , inner] of (polygons.get(id) ?? '').matchAll(RING)) {
      const pts: Pt[] = [];
      for (const [, list] of inner.matchAll(POS)) {
        const n = list.trim().split(/\s+/).map(Number);
        // A point twice in a row is one; the ring's last point is its first again.
        for (let i = 0; i + 2 < n.length; i += 3) {
          const p: Pt = [east(n[i], n[i + 1]), north(n[i], n[i + 1]), n[i + 2]];
          if (!pts.length || p.some((v, k) => v !== pts[pts.length - 1][k])) pts.push(p);
        }
      }
      if (pts.length > 1 && pts[0].every((v, k) => v === pts[pts.length - 1][k])) pts.pop();
      if (pts.length >= 3) rings.push(pts);
    }
    return { outer: rings[0] ?? [], holes: rings.slice(1) };
  };
  let ids: string[] = [];
  const solid = SOLID.exec(block);
  if (solid) ids = [...solid[1].matchAll(HREF)].map((m) => m[1]);
  // No solid: the building's own boundary surfaces (walls, roof, ground) hold its faces,
  // each in a lod3MultiSurface of its own; an installation's surfaces are not the body's.
  else for (const [, inner] of block.replace(PART, '').matchAll(SURFACES)) ids.push(...[...inner.matchAll(POLY)].map((m) => m[1]));
  const body = ids.map(face).filter((f) => f.outer.length >= 3);
  if (!body.length) return null;
  const parts = [...block.matchAll(PART)].map(([, inner]) => [...inner.matchAll(POLY)].map((m) => face(m[1])).filter((f) => f.outer.length >= 3));
  return { body, parts };
}

// A building as solids standing on the ground (its triangles in the plane's frame), with the
// number of its structures left out; null where not even its rebuilt body comes to anything.
function closeBuilding(wasm: Wasm, b: { body: Face[]; parts: Face[][] } | null, nozzleM: number): { triangles: Float32Array; dropped: number } | null {
  if (!b) return null;
  const shell = closeShell(b.body, GRID_M);
  const origin = shell.points[0];
  if (!origin) return null;
  // The body as the city published it, or, where it won't close (a quarter to a third in the
  // centre squares), what stands under its roof: the roofscape as it is, overhangs filled in.
  // Printed, the shape is what matters, not the exact shell.
  const body = toSolid(wasm, shell, origin) ?? underUpward(wasm, shell, origin, nozzleM);
  if (!body) return null;
  let dropped = 0;
  const joined: Solid[] = [];
  try {
    const surface = new Surface(shell);
    for (const faces of b.parts) {
      const s = closeShell(faces, GRID_M);
      const piece = toSolid(wasm, s, origin);
      if (!piece) {
        dropped++;
        continue;
      }
      const [thin, gap] = [narrowest(s) < nozzleM, surface.gap(piece, origin)];
      const kept = !(thin || gap > GAP_M);
      if (!kept) dropped++;
      // Touching or overlapping, it unites as it is; a little apart, it is bridged.
      else joined.push(gap > 0 ? bridged(wasm, piece, surface, origin) : piece);
      // A piece bridged or left out is done with; one that goes to the union as it is isn't.
      if (!kept || gap > 0) piece.delete();
    }
    let all = joined.length ? wasm.Manifold.union([body, ...joined]) : body;
    { const g = globalThis as unknown as { __cb?: (x: unknown) => unknown }; if (g.__cb) { const r = g.__cb({ wasm, body, joined, all, origin, nozzleM }); if (r !== undefined) all = r as typeof all; } } // EXPERIMENT hook
    joined.forEach((j) => j.delete());
    // The largest piece is the building; pieces standing on the ground stay (the terrain
    // carries them); the rest are structures of the body that didn't join: near, they are
    // bridged; far or too thin, left out.
    let pieces = all.decompose();
    if (all !== body) all.delete();
    pieces.sort((x, y) => y.volume() - x.volume());
    // (The up axis is the third: the pieces that stand no higher than the building's ground
    // stand on the ground like it does.)
    const base = pieces[0].boundingBox().min[2];
    let keep = pieces.filter((p) => p.boundingBox().min[2] <= base + GROUND_M);
    const bridges: Solid[] = [];
    const main = new Surface(shellOf(pieces[0]));
    for (const p of pieces) {
      if (keep.includes(p)) continue;
      if (narrowest(shellOf(p)) < nozzleM || main.gap(p, origin) > GAP_M) dropped++;
      else bridges.push(bridged(wasm, p, main, origin));
      p.delete();
    }
    if (bridges.length) {
      all = wasm.Manifold.union([...keep, ...bridges]);
      keep.forEach((k) => k.delete());
      bridges.forEach((x) => x.delete());
      pieces = all.decompose();
      all.delete();
      const grounded = pieces.filter((p) => p.boundingBox().min[2] <= base + GROUND_M);
      dropped += pieces.length - grounded.length;
      for (const p of pieces) if (!grounded.includes(p)) p.delete();
      keep = grounded;
    }
    // The triangles, back in the plane's frame.
    let count = 0;
    for (const p of keep) count += p.getMesh().triVerts.length * 3;
    const triangles = new Float32Array(count);
    let at = 0;
    for (const p of keep) {
      const mesh = p.getMesh();
      const [v, n] = [mesh.vertProperties, mesh.numProp];
      for (const t of mesh.triVerts) {
        triangles[at++] = v[t * n] + origin[0];
        triangles[at++] = v[t * n + 1] + origin[1];
        triangles[at++] = v[t * n + 2] + origin[2];
      }
    }
    keep.forEach((p) => p.delete());
    return { triangles, dropped };
  } finally {
    body.delete();
  }
}

// The square's file, unpacked: its header and its data in one range, from where the registry
// says they sit.
async function squareBytes(source: RoofSource, name: string): Promise<Uint8Array<ArrayBuffer>> {
  for (const archive of source.archives) {
    // (A square: its name, where its file's header starts, how many bytes are packed, and
    // the zip's way it is packed.)
    const place = archive.squares.split(' ').find((s) => s.startsWith(`${name}:`));
    if (!place) continue;
    const [, at, packed, method] = place.split(':');
    const from = Number(at);
    const size = Number(packed);
    const { bytes } = await archiveRanges(archive.url).read(entryRange(`${name}/${name}.gml`, from, size));
    return unpack(localEntry(bytes, `${name}/${name}.gml`, size), Number(method));
  }
  throw new Error(`${name} is in none of the archives`);
}

// Each archive's ranges, asked of the server once per page.
const archives = new Map<string, RangeSource>();
function archiveRanges(url: string): RangeSource {
  let r = archives.get(url);
  if (!r) archives.set(url, (r = httpRanges(url, undefined, TIMEOUT_MS)));
  return r;
}
