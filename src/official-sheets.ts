// Official 3D buildings published as map sheets: Lower Saxony's LoD2 model. An ArcGIS feature
// layer is the index, a feature per sheet (about a kilometre square) holding the address of a
// zipped shapefile of the sheet's buildings. The shapefile is a MultiPatch one, a record per
// surface (the roof, the walls, the floor), and its table has an id per record that groups
// them into buildings. The sheets over an area are looked up here (sheetsOver), and each is
// turned into triangles on the plane (readSheet), for official3d.ts to place as it places
// 3D Tiles'.
//
// The sheets aren't quite to the shapefile's specification, and aren't clean models either.
// The points are X and Y with a Z array after them (as a PolygonZ's are). A corner comes a
// few millimeters apart from face to face (some faces are rounded to a centimeter, others to
// a millimeter), and now and then is doubled a couple of centimeters apart, which leaves a
// face without area. A face's corner can land midway along a neighbor's edge, and the faces
// of a building aren't wound one way. All of that is dealt with below, so that a building
// comes out a closed body facing outward wherever the state's data makes one (19 of 20 do).

import { ShapeUtils, Vector2 } from 'three';
import { indexOver } from './arcgis-index';
import { pointInRing, type LngLat } from './geo';
import { utmToLonLat } from './utm';

type XYZ = [number, number, number];
// A ring by its corners' numbers.
type Ring = number[];
interface Face {
  outer: Ring;
  holes: Ring[];
}
// A shape record's part: its MultiPatch part type, and its points.
interface Part {
  type: number;
  pts: XYZ[];
}

// A corner this close to another is the same one: the sheets round a face's points to a
// centimeter here and to a millimeter there, so one corner of a building comes a few
// millimeters apart from face to face, and now and then a corner is doubled a couple of
// centimeters apart. A corner this close to an edge lies on it.
const SAME_M = 0.05;
const ON_EDGE_M = 0.01;
// An open body with fewer faces than this is a scrap (a triangle is no body).
const LEAST_FACES = 4;

// The sheets over a box (degrees), each with its middle (radians), as 3D Tiles content comes.
export async function sheetsOver(index: string, box: [number, number, number, number]): Promise<{ url: string; at: number[] | null }[]> {
  const features = await indexOver(index, box, 'shp', true);
  return features.flatMap(({ attributes, at }) => (attributes.shp ? [{ url: String(attributes.shp), at }] : []));
}

// One sheet: its buildings, each as its triangles on the plane (east, north, up), in the order
// the rest of official3d.ts takes them.
export async function readSheet(url: string, zone: number, toPlane: (p: LngLat) => LngLat): Promise<Float32Array[]> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`a sheet answered ${res.status}`);
  const { unzipSync } = await import('fflate');
  const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
  const named = (ext: string) => Object.entries(files).find(([name]) => name.toLowerCase().endsWith(ext))?.[1];
  const shp = named('.shp');
  const dbf = named('.dbf');
  if (!shp || !dbf) throw new Error("a sheet isn't the shapefile it should be");
  const records = readShapefile(shp);
  const ids = readColumn(dbf, 'gml_id');
  // Records and table rows go together; the surfaces of a building share its id.
  const groups = new Map<string, Part[][]>();
  records.forEach((record, i) => {
    const id = ids[i] || String(i);
    groups.set(id, [...(groups.get(id) ?? []), record]);
  });
  const out: Float32Array[] = [];
  for (const surfaces of groups.values()) {
    const triangles = building(surfaces, zone, toPlane);
    if (triangles) out.push(triangles);
  }
  return out;
}

// The shape records: each its parts. Only MultiPatch records (the buildings); anything else
// in the file is passed over.
function readShapefile(shp: Uint8Array): Part[][] {
  const view = new DataView(shp.buffer, shp.byteOffset, shp.byteLength);
  const out: Part[][] = [];
  for (let at = 100; at + 8 <= shp.length; ) {
    // Each record: its number and its length (in 16-bit words), big-endian, then its content.
    const words = view.getUint32(at + 4);
    at += 8;
    if (view.getUint32(at, true) !== 31) {
      at += words * 2;
      continue;
    }
    const [nParts, nPoints] = [view.getUint32(at + 36, true), view.getUint32(at + 40, true)];
    const int = (from: number) => view.getInt32(from, true);
    // Where each part starts among the points, and where the last ends.
    const starts = Array.from({ length: nParts + 1 }, (_, i) => (i < nParts ? int(at + 44 + 4 * i) : nPoints));
    const types = Array.from({ length: nParts }, (_, i) => int(at + 44 + 4 * nParts + 4 * i));
    const first = at + 44 + 8 * nParts;
    const doubles = (from: number, count: number) => {
      const a = new Float64Array(count);
      for (let i = 0; i < count; i++) a[i] = view.getFloat64(from + 8 * i, true);
      return a;
    };
    // To the specification the points are X, Y, Z; in these sheets they're X and Y, then a
    // Z range and a Z array. Read that way, the range is the array's lowest and highest.
    const range = doubles(first + 16 * nPoints, 2);
    const zs = doubles(first + 16 * nPoints + 16, nPoints);
    let xyz: Float64Array;
    if (zs.length && [...zs].every(Number.isFinite) && Math.min(...zs) === range[0] && Math.max(...zs) === range[1]) {
      const xy = doubles(first, 2 * nPoints);
      xyz = new Float64Array(3 * nPoints);
      for (let i = 0; i < nPoints; i++) xyz.set([xy[2 * i], xy[2 * i + 1], zs[i]], 3 * i);
    } else xyz = doubles(first, 3 * nPoints);
    out.push(
      types.map((type, i) => ({
        type,
        pts: Array.from({ length: starts[i + 1] - starts[i] }, (_, k) => [xyz[3 * (starts[i] + k)], xyz[3 * (starts[i] + k) + 1], xyz[3 * (starts[i] + k) + 2]] as XYZ),
      })),
    );
    at += words * 2;
  }
  return out;
}

// One text column of a dBASE table (.dbf), per record.
function readColumn(dbf: Uint8Array, wanted: string): string[] {
  const view = new DataView(dbf.buffer, dbf.byteOffset, dbf.byteLength);
  const [count, header, width] = [view.getUint32(4, true), view.getUint16(8, true), view.getUint16(10, true)];
  const decoder = new TextDecoder();
  // The column descriptors (32 bytes each) end with a carriage return. In a record (a
  // deletion mark, then the fields) each field has its declared length.
  let [at, from, length, offset] = [32, -1, 0, 1];
  while (at + 18 <= dbf.length && dbf[at] !== 0x0d) {
    if (decoder.decode(dbf.subarray(at, at + 11)).split('\0')[0] === wanted) [from, length] = [offset, dbf[at + 16]];
    offset += dbf[at + 16];
    at += 32;
  }
  if (from < 0) return [];
  return Array.from({ length: count }, (_, i) => {
    const start = header + i * width + from;
    return decoder.decode(dbf.subarray(start, start + length)).split('\0')[0].trim();
  });
}

// One building: its records (its surfaces) as triangles on the plane, or nothing for one with
// no body worth keeping. Its faces are welded into bodies by their corners; a body that's
// closed is kept, and of the others only the main one (the rest are stray faces); each is
// wound one way throughout, and outward.
function building(records: Part[][], zone: number, toPlane: (p: LngLat) => LngLat): Float32Array | null {
  const points: number[] = [];
  // The corners taken so far, by the cell (SAME_M wide) they're in.
  const cells = new Map<string, number[]>();
  const corner = ([x, y, z]: XYZ) => {
    const [cx, cy, cz] = [Math.floor(x / SAME_M), Math.floor(y / SAME_M), Math.floor(z / SAME_M)];
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cy - 1; j <= cy + 1; j++) {
        for (let l = cz - 1; l <= cz + 1; l++) {
          for (const c of cells.get(`${i},${j},${l}`) ?? []) {
            if (Math.hypot(points[3 * c] - x, points[3 * c + 1] - y, points[3 * c + 2] - z) <= SAME_M) return c;
          }
        }
      }
    }
    const c = points.length / 3;
    points.push(x, y, z);
    cells.set(`${cx},${cy},${cz}`, [...(cells.get(`${cx},${cy},${cz}`) ?? []), c]);
    return c;
  };
  const at = (i: number, k: number) => points[3 * i + k];
  const area = (r: Ring) => Math.hypot(...newell(r, at)) / 2;
  const ring = (pts: XYZ[]) => {
    const out: Ring = [];
    for (const p of pts) {
      const c = corner(p);
      if (out.at(-1) !== c) out.push(c);
    }
    // Closed in the file by repeating the first corner.
    if (out.length > 1 && out[0] === out.at(-1)) out.pop();
    return unspike(out);
  };

  // The faces. A part typed as an inner ring is a hole in the outer ring before it (a
  // courtyard in the floor, a light well in a flat roof) when it lies in that ring's plane
  // and inside it; else a face of its own (the gable triangles are typed that way here).
  const faces: Face[] = [];
  for (const record of records) {
    let last: Face | undefined;
    for (const { type, pts } of record) {
      const r = ring(pts);
      // Nothing to a face without area: a corner gone out to and back from.
      if (r.length < 3 || area(r) < AREA_M2) continue;
      if (type % 2 === 1 && last && isHole(r, last.outer, at)) last.holes.push(r);
      else faces.push((last = { outer: r, holes: [] }));
    }
  }
  // Faces with the very same corners come in pairs: a wall between two boxes of a building,
  // each closed by itself. It's inside the building, and both go.
  const alike = new Map<string, number>();
  for (const f of faces) alike.set(alikeKey(f.outer), (alike.get(alikeKey(f.outer)) ?? 0) + 1);
  const soFar = new Map<string, number>();
  const kept = faces.filter((f) => {
    const k = alikeKey(f.outer);
    soFar.set(k, (soFar.get(k) ?? 0) + 1);
    return soFar.get(k)! > alike.get(k)! - (alike.get(k)! % 2);
  });
  if (!kept.length) return null;
  meetEdges(kept, at);

  // The bodies: faces joined by an edge. Surfaces of one solid meet along edges; a face that
  // only touches the rest at corners (a sliver a few centimeters wide whose edges match
  // nothing) is no part of any body, and drops out as the scrap it is.
  const parent = kept.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const facesAt = new Map<number, number[]>();
  kept.forEach((f, i) => {
    for (const [a, b] of edges(f)) {
      const k = edgeKey(a, b);
      for (const j of facesAt.get(k) ?? []) parent[root(j)] = root(i);
      facesAt.set(k, [...(facesAt.get(k) ?? []), i]);
    }
  });
  const bodies = new Map<number, number[]>();
  kept.forEach((_, i) => bodies.set(root(i), [...(bodies.get(root(i)) ?? []), i]));

  // Each body's edges, and how many of its faces are on each.
  const sides = (of: number[]) => {
    const uses = new Map<number, number>();
    for (const i of of) {
      for (const [a, b] of edges(kept[i])) {
        const k = edgeKey(a, b);
        uses.set(k, (uses.get(k) ?? 0) + 1);
      }
    }
    return uses;
  };
  // Closed: every edge of a body is shared by exactly two of its faces.
  const shut = new Map([...bodies].map(([b, of]) => [b, [...sides(of).values()].every((n) => n === 2)]));
  // The open bodies' main one: the one with the most faces, if it's anything at all.
  let main = -1;
  for (const [b, of] of bodies) {
    if (shut.get(b) || of.length < LEAST_FACES) continue;
    if (main < 0 || of.length > bodies.get(main)!.length) main = b;
  }

  // Each corner on the plane (east, north, up), once it's needed.
  const placed = new Float64Array(points.length);
  const isPlaced = new Uint8Array(points.length / 3);
  const place = (i: number) => {
    if (isPlaced[i]) return;
    isPlaced[i] = 1;
    const [east, north] = toPlane(utmToLonLat(zone, at(i, 0), at(i, 1)));
    placed.set([east, north, at(i, 2)], 3 * i);
  };
  const out: number[] = [];
  for (const [b, of] of bodies) {
    if (!shut.get(b) && b !== main) continue;
    // Wound one way throughout: two faces sharing an edge go over it in opposite directions,
    // so from one face the next is turned, or left, as its own edges say (a flood from the
    // first; edges with other than two faces on them carry nothing over).
    const over = new Map<number, [number, boolean][]>();
    of.forEach((i, k) => {
      for (const [a, c] of edges(kept[i])) {
        const key = edgeKey(a, c);
        over.set(key, [...(over.get(key) ?? []), [k, a < c]]);
      }
    });
    const turned = of.map(() => false);
    const seen = of.map(() => false);
    of.forEach((_, k) => {
      if (seen[k]) return;
      for (const queue = [k]; queue.length; ) {
        const f = queue.pop()!;
        if (seen[f]) continue;
        seen[f] = true;
        for (const [a, c] of edges(kept[of[f]])) {
          const on = over.get(edgeKey(a, c))!;
          if (on.length !== 2) continue;
          // (An edge a face goes over twice has only itself on it.)
          const other = on.find(([k2]) => k2 !== f);
          if (!other) continue;
          if (!seen[other[0]]) turned[other[0]] = turned[f] !== (other[1] === a < c);
          queue.push(other[0]);
        }
      }
    });
    const corners = of.flatMap((i, k) => triangulate(turned[k] ? { outer: [...kept[i].outer].reverse(), holes: kept[i].holes.map((h) => [...h].reverse()) } : kept[i], at));
    // Wound outward when the body's volume comes out positive. An open one has no volume to
    // go by: its lowest flat face is the floor, and is to face down.
    let volume = 0;
    for (let t = 0; t < corners.length; t += 3) {
      const [p, q, r] = [corners[t], corners[t + 1], corners[t + 2]];
      volume += at(p, 0) * (at(q, 1) * at(r, 2) - at(q, 2) * at(r, 1)) - at(p, 1) * (at(q, 0) * at(r, 2) - at(q, 2) * at(r, 0)) + at(p, 2) * (at(q, 0) * at(r, 1) - at(q, 1) * at(r, 0));
    }
    const flip = shut.get(b) ? volume < 0 : floorFacesUp(of.map((i) => kept[i]), at);
    for (let t = 0; t < corners.length; t += 3) {
      for (const c of flip ? [corners[t], corners[t + 2], corners[t + 1]] : [corners[t], corners[t + 1], corners[t + 2]]) {
        place(c);
        out.push(placed[3 * c], placed[3 * c + 1], placed[3 * c + 2]);
      }
    }
  }
  return out.length ? Float32Array.from(out) : null;
}

// More corners than any building has: two corner numbers make one edge's key.
const CORNERS = 1 << 20;
// Below this (square meters) a face is nothing.
const AREA_M2 = 1e-6;

const edgeKey = (a: number, b: number) => Math.min(a, b) * CORNERS + Math.max(a, b);
const edges = (f: Face) => [f.outer, ...f.holes].flatMap((r) => r.map((c, k) => [c, r[(k + 1) % r.length]] as const));
// A face's corners as a set, for telling faces alike.
const alikeKey = (r: Ring) => [...r].sort((a, b) => a - b).join(',');

// A ring's corners, in order: the way its face turns (not of unit length).
function newell(ring: Ring, at: (i: number, k: number) => number): XYZ {
  const n: XYZ = [0, 0, 0];
  ring.forEach((a, k) => {
    const b = ring[(k + 1) % ring.length];
    n[0] += (at(a, 1) - at(b, 1)) * (at(a, 2) + at(b, 2));
    n[1] += (at(a, 2) - at(b, 2)) * (at(a, 0) + at(b, 0));
    n[2] += (at(a, 0) - at(b, 0)) * (at(a, 1) + at(b, 1));
  });
  return n;
}

// A corner the ring goes out to and back from (…, a, b, a, …) is nothing: both go.
function unspike(r: Ring): Ring {
  for (let i = 0; r.length >= 3; ) {
    const spike = r[(i + 2) % r.length] === r[i];
    if (!spike) {
      // On round once, and stop when nothing more was found.
      if (++i >= r.length) break;
      continue;
    }
    // The corner gone out to, and the one it comes back to: the ring is a cycle, so a spike
    // can straddle its end (…, b, | a, b, …), and the two are taken out where each lies,
    // the further one first. (Taken out as a pair from where `i` is, a spike at the end took
    // nothing out, and the ring never came round.)
    const n = r.length;
    for (const k of [(i + 2) % n, (i + 1) % n].sort((p, q) => q - p)) r.splice(k, 1);
    i = 0;
  }
  return r;
}

// An inner ring within an outer one: in its plane and inside it.
function isHole(inner: Ring, outer: Ring, at: (i: number, k: number) => number): boolean {
  const n = newell(outer, at);
  const length = Math.hypot(...n) || 1;
  for (const c of inner) {
    const d = (n[0] * (at(c, 0) - at(outer[0], 0)) + n[1] * (at(c, 1) - at(outer[0], 1)) + n[2] * (at(c, 2) - at(outer[0], 2))) / length;
    if (Math.abs(d) > ON_EDGE_M) return false;
  }
  // Seen along the plane's steepest axis, a flat polygon and a point in it.
  const steep = [0, 1, 2].sort((p, q) => Math.abs(n[q]) - Math.abs(n[p]))[0];
  const [u, v] = steep === 0 ? [1, 2] : steep === 1 ? [2, 0] : [0, 1];
  return pointInRing([at(inner[0], u), at(inner[0], v)], outer.map((c) => [at(c, u), at(c, v)] as LngLat));
}

// A corner of one face lying midway along another's edge leaves both open (the long edge
// isn't the short one's): the corner is put into the long edge, and they meet.
function meetEdges(faces: Face[], at: (i: number, k: number) => number): void {
  // How many corners there are: one past the highest.
  let count = 0;
  for (const f of faces) for (const c of [f.outer, ...f.holes].flat()) count = Math.max(count, c + 1);
  for (const f of faces) {
    for (const r of [f.outer, ...f.holes]) {
      for (let i = 0; i < r.length; i++) {
        const [a, b] = [r[i], r[(i + 1) % r.length]];
        const [ax, ay, az] = [at(a, 0), at(a, 1), at(a, 2)];
        const [ux, uy, uz] = [at(b, 0) - ax, at(b, 1) - ay, at(b, 2) - az];
        const length2 = ux * ux + uy * uy + uz * uz;
        if (!length2) continue;
        const on: { t: number; c: number }[] = [];
        for (let c = 0; c < count; c++) {
          if (c === a || c === b) continue;
          const [dx, dy, dz] = [at(c, 0) - ax, at(c, 1) - ay, at(c, 2) - az];
          const t = (dx * ux + dy * uy + dz * uz) / length2;
          if (t <= 0 || t >= 1) continue;
          if ((dx - t * ux) ** 2 + (dy - t * uy) ** 2 + (dz - t * uz) ** 2 < ON_EDGE_M ** 2) on.push({ t, c });
        }
        if (!on.length) continue;
        on.sort((p, q) => p.t - q.t);
        r.splice(i + 1, 0, ...on.map(({ c }) => c));
        i += on.length;
      }
    }
  }
}

// A face as triangles (corner numbers), each wound the way the face is. Seen along its
// steepest axis it's a flat polygon with holes: three.js triangulates that.
//
// A corner lying straight along an edge (one put there by meetEdges, or a wall's end on a
// floor's edge) is left out of the triangulation, which would only drop it, and is put back
// into the triangles along that edge after: without it the two faces there wouldn't meet.
function triangulate(face: Face, at: (i: number, k: number) => number): number[] {
  const n = newell(face.outer, at);
  const steep = [0, 1, 2].sort((p, q) => Math.abs(n[q]) - Math.abs(n[p]))[0];
  const [u, v] = steep === 0 ? [1, 2] : steep === 1 ? [2, 0] : [0, 1];
  // Each ring without its straight corners; and, from one kept corner to the next, the ones
  // left out on the way.
  const kept: number[][] = [];
  const leftOut = new Map<string, number[]>();
  for (const r of [face.outer, ...face.holes]) {
    const keep: number[] = [];
    r.forEach((c, i) => {
      const [p, q] = [r[(i + r.length - 1) % r.length], r[(i + 1) % r.length]];
      // On the line from the corner before to the one after, and between them.
      const [px, py, pz] = [at(p, 0), at(p, 1), at(p, 2)];
      const [ux, uy, uz] = [at(q, 0) - px, at(q, 1) - py, at(q, 2) - pz];
      const [dx, dy, dz] = [at(c, 0) - px, at(c, 1) - py, at(c, 2) - pz];
      const t = (dx * ux + dy * uy + dz * uz) / (ux * ux + uy * uy + uz * uz || 1);
      if (!(t > 0 && t < 1 && Math.hypot(dx - t * ux, dy - t * uy, dz - t * uz) < ON_EDGE_M)) keep.push(c);
    });
    kept.push(keep);
    for (let i = 0; i < keep.length && keep.length < r.length; i++) {
      const [from, to] = [keep[i], keep[(i + 1) % keep.length]];
      const mid: number[] = [];
      for (let s = r.indexOf(from) + 1; s < r.indexOf(from) + r.length; s++) {
        const c = r[s % r.length];
        if (c === to) break;
        mid.push(c);
      }
      if (mid.length) leftOut.set(`${from},${to}`, mid);
    }
  }
  const corners = kept.flat();
  const flat = (i: number) => new Vector2(at(corners[i], u), at(corners[i], v));
  const holes: Vector2[][] = [];
  for (let from = kept[0].length, h = 1; h < kept.length; from += kept[h].length, h++) holes.push(kept[h].map((_, i) => flat(from + i)));
  let indices: number[];
  try {
    indices = ShapeUtils.triangulateShape(kept[0].map((_, i) => flat(i)), holes).flat();
  } catch {
    return [];
  }
  // Each triangle's edges, the way the triangle goes over them: the corners left out on an
  // edge go in between its ends, the triangle fanned round its third corner.
  const tris: number[][] = [];
  for (let t = 0; t < indices.length; t += 3) tris.push([corners[indices[t]], corners[indices[t + 1]], corners[indices[t + 2]]]);
  const expanded = new Set<number>();
  for (let i = 0; i < tris.length; i++) {
    for (let e = 0; e < 3; e++) {
      const [x, y, z] = [tris[i][e], tris[i][(e + 1) % 3], tris[i][(e + 2) % 3]];
      // Each edge once: a degenerate triangle (two corners one) would keep asking.
      if (expanded.has(edgeKey(x, y)) || x === y || x === z || y === z) continue;
      const path = leftOut.get(`${x},${y}`) ?? [...(leftOut.get(`${y},${x}`) ?? [])].reverse();
      if (!path.length) continue;
      expanded.add(edgeKey(x, y));
      tris.splice(i, 1, ...Array.from({ length: path.length + 1 }, (_, k) => [k ? path[k - 1] : x, k < path.length ? path[k] : y, z]));
      // The fan's triangles are looked at in turn for their other edges.
      i--;
      break;
    }
  }
  const turned: number[] = [];
  for (const [p, q, r] of tris) {
    const [px, py, pz] = [at(q, 0) - at(p, 0), at(q, 1) - at(p, 1), at(q, 2) - at(p, 2)];
    const [qx, qy, qz] = [at(r, 0) - at(p, 0), at(r, 1) - at(p, 1), at(r, 2) - at(p, 2)];
    const [cx, cy, cz] = [py * qz - pz * qy, pz * qx - px * qz, px * qy - py * qx];
    // Each triangle the face's way round.
    turned.push(p, ...(cx * n[0] + cy * n[1] + cz * n[2] >= 0 ? [q, r] : [r, q]));
  }
  return turned;
}

// Whether the lowest flat face of a body faces up: an open body wound inward, then.
function floorFacesUp(body: Face[], at: (i: number, k: number) => number): boolean {
  let [lowest, up] = [Infinity, false];
  for (const { outer } of body) {
    const n = newell(outer, at);
    const length = Math.hypot(...n) || 1;
    if (Math.abs(n[2] / length) < 0.9) continue;
  const height = outer.reduce((sum, c) => sum + at(c, 2), 0) / outer.length;
  if (height < lowest) [lowest, up] = [height, n[2] > 0];
  }
  return up;
}

