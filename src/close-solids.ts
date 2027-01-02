// Polygons as a survey office publishes them (walls, roofs and grounds, holes where a recess
// is) into solids a print can take. Nothing of it is closed as a rule: points that should be
// one are a hair apart, a face's edge runs through a neighbouring face's point, a roof
// structure lacks a side. So points within half a millimetre are welded, an open edge is cut
// where a point lies on it, every rim that closes is capped flat, and the triangles go to
// manifold-3d (the library of merge.ts), which says whether they are a closed solid. What is
// left then is measured: how thin a piece is, how far it is from the body it belongs to, and
// a piece is joined to the body by the hull of the two. A surface that won't close at all
// stands rebuilt under its upward faces (underUpward). Free of three.js.

import earcut from 'earcut';
import type { Wasm } from './merge';

type Pt = [number, number, number];
type Solid = InstanceType<Wasm['Manifold']>;

// Points closer than this are one point, by default; a point this close to an open edge cuts it.
const [WELD, CUT] = [0.0005, 0.004];
// A rebuilt plane region grows this far past its rim (metres; 0.05 mm), the more the wider
// it is, so neighbouring regions overlap it by a hair instead of pinching the united body.

// A face as published: its outer ring, wound counter-clockwise seen from outside (that alone
// says which side is outside; the holes may be wound either way).
export interface Face {
  outer: Pt[];
  holes: Pt[][];
}

// A surface's triangles over points welded (shared by number).
export interface Shell {
  points: Pt[];
  // Three point numbers per triangle, counter-clockwise seen from outside.
  tris: number[];
}

// The faces closed as well as they can be: welded, cut, capped. Whether that is a closed
// solid, toSolid() says. `weld` is how close two points have to be to become one; a reader
// whose outlines were rounded to a grid passes the grid, so the corners that should meet
// are one point even where the data has them a hair apart.
export function closeShell(faces: Face[], weld: number = WELD): Shell {
  const points: Pt[] = [];
  // Point numbers by cell of a grid of the weld distance, so a point finds its twin in the
  // 27 cells around even across a cell border.
  const cells = new Map<string, number[]>();
  const id = (p: Pt): number => {
    const c = p.map((x) => Math.floor(x / weld));
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (const i of cells.get(`${c[0] + dx},${c[1] + dy},${c[2] + dz}`) ?? []) {
            const q = points[i];
            if (Math.abs(q[0] - p[0]) <= weld && Math.abs(q[1] - p[1]) <= weld && Math.abs(q[2] - p[2]) <= weld && Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) <= weld) return i;
          }
    const k = c.join(',');
    (cells.get(k) ?? cells.set(k, []).get(k)!).push(points.length);
    points.push(p);
    return points.length - 1;
  };
  const rings = faces.map((f) => ({ outer: f.outer.map(id), holes: f.holes.map((h) => h.map(id)) }));

  // Edges as the faces walk them; used by one face only: open.
  const key = (a: number, b: number) => (a < b ? `${a}<${b}` : `${b}<${a}`);
  const walked: [number, number][] = [];
  for (const r of rings)
    for (const ring of [r.outer, ...r.holes])
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        if (a !== b) walked.push([a, b]);
      }
  const uses = new Map<string, number>();
  for (const [a, b] of walked) uses.set(key(a, b), (uses.get(key(a, b)) ?? 0) + 1);
  const open: [number, number][] = [];
  for (const [a, b] of walked) {
    if (uses.get(key(a, b)) !== 1) continue;
    // Both sides may be open with a point of one on the other's edge: cut, and they meet.
    const on = onEdge(points, a, b);
    const chain = [a, ...on, b];
    for (let i = 0; i + 1 < chain.length; i++) open.push([chain[i], chain[i + 1]]);
  }
  const after = new Map<string, number>();
  for (const [a, b] of open) after.set(key(a, b), (after.get(key(a, b)) ?? 0) + 1);
  const single = open.filter(([a, b]) => after.get(key(a, b)) === 1);
  const openDir = new Set(single.map(([a, b]) => `${a}>${b}`));

  // The triangles of the faces.
  const tris: number[] = [];
  for (const r of rings) triangulate(r, points, tris);

  // Rims of open edges, each closed with a cap walking the other way round. (The rim is
  // walked backwards: an edge a->b as its face walks it is b->a for the cap.)
  const byEnd = new Map<number, number[]>();
  for (const [a, b] of single) (byEnd.get(b) ?? byEnd.set(b, []).get(b)!).push(a);
  const used = new Set<string>();
  for (const [a, b] of single) {
    if (used.has(`${a}>${b}`)) continue;
    const loop = [b, a];
    used.add(`${a}>${b}`);
    let cur = a;
    // A rim that meets itself where three open edges cross can't close: left as it is.
    for (let guard = 0; cur !== loop[0] && guard < 1e6; guard++) {
      const next = (byEnd.get(cur) ?? []).find((x) => !used.has(`${x}>${cur}`));
      if (next === undefined) break;
      used.add(`${next}>${cur}`);
      loop.push(next);
      cur = next;
    }
    if (cur !== loop[0] || loop.length < 4) continue;
    loop.pop();
    const before = tris.length;
    triangulate({ outer: loop, holes: [] }, points, tris);
    for (let i = before; i < tris.length; i += 3)
      if (openDir.has(`${tris[i]}>${tris[i + 1]}`) || openDir.has(`${tris[i + 1]}>${tris[i + 2]}`) || openDir.has(`${tris[i + 2]}>${tris[i]}`)) [tris[i + 1], tris[i + 2]] = [tris[i + 2], tris[i + 1]];
  }
  return { points, tris };
}

// Point numbers on the open edge a-b, strictly between its ends, in order from a.
function onEdge(points: Pt[], a: number, b: number): number[] {
  const [A, B] = [points[a], points[b]];
  const d: Pt = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
  const l2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1;
  const on: [number, number][] = [];
  for (let v = 0; v < points.length; v++) {
    if (v === a || v === b) continue;
    const P = points[v];
    if (P[0] < Math.min(A[0], B[0]) - CUT || P[0] > Math.max(A[0], B[0]) + CUT || P[1] < Math.min(A[1], B[1]) - CUT || P[1] > Math.max(A[1], B[1]) + CUT || P[2] < Math.min(A[2], B[2]) - CUT || P[2] > Math.max(A[2], B[2]) + CUT) continue;
    const t = ((P[0] - A[0]) * d[0] + (P[1] - A[1]) * d[1] + (P[2] - A[2]) * d[2]) / l2;
    if (t <= 1e-9 || t >= 1 - 1e-9) continue;
    if (Math.hypot(P[0] - A[0] - t * d[0], P[1] - A[1] - t * d[1], P[2] - A[2] - t * d[2]) < CUT) on.push([t, v]);
  }
  return on.sort((x, y) => x[0] - y[0]).map((x) => x[1]);
}

// A face's triangles, each wound the way the face's outer ring is wound (which says its
// outside). A face without area gives none.
function triangulate(ring: { outer: number[]; holes: number[][] }, points: Pt[], out: number[]) {
  const flat: number[] = [];
  const starts: number[] = [];
  for (const r of [ring.outer, ...ring.holes]) {
    starts.push(flat.length / 3);
    for (const i of r) flat.push(...points[i]);
  }
  const n = newell(ring.outer.map((i) => points[i]));
  const length = Math.hypot(n[0], n[1], n[2]);
  if (length < 1e-6) return;
  // Projected along its flattest axis; earcut hands out counter-clockwise triangles in that
  // projection whatever the ring's winding, so they are turned when the ring runs the other way.
  const axis = n.map(Math.abs).indexOf(Math.max(...n.map(Math.abs)));
  const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
  let twice = 0;
  for (let i = 0; i < ring.outer.length; i++) {
    const [a, b] = [points[ring.outer[i]], points[ring.outer[(i + 1) % ring.outer.length]]];
    twice += a[u] * b[v] - b[u] * a[v];
  }
  const xy: number[] = [];
  for (let i = 0; i < flat.length; i += 3) xy.push(flat[i + u], flat[i + v]);
  const order = [...ring.outer, ...ring.holes.flat()];
  const t = earcut(xy, starts.slice(1), 2);
  for (let i = 0; i < t.length; i += 3) {
    const [a, b, c] = twice < 0 ? [order[t[i]], order[t[i + 2]], order[t[i + 1]]] : [order[t[i]], order[t[i + 1]], order[t[i + 2]]];
    // A triangle with two corners in one point has no area.
    if (a !== b && b !== c && a !== c) out.push(a, b, c);
  }
}

function newell(pts: Pt[]): Pt {
  const n: Pt = [0, 0, 0];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    n[0] += (a[1] - b[1]) * (a[2] + b[2]);
    n[1] += (a[2] - b[2]) * (a[0] + b[0]);
    n[2] += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return n;
}

// The shell as a solid manifold-3d takes, or null where it isn't closed. Coordinates stay
// float32 in the library: they are kept relative to `origin`, the same for every piece that
// is to be united.
export function toSolid(wasm: Wasm, shell: Shell, origin: Pt): Solid | null {
  if (!shell.tris.length) return null;
  const o = origin;
  const verts = new Float32Array(shell.points.length * 3);
  shell.points.forEach((p, i) => {
    verts[i * 3] = p[0] - o[0];
    verts[i * 3 + 1] = p[1] - o[1];
    verts[i * 3 + 2] = p[2] - o[2];
  });
  const order = new Uint32Array(shell.tris);
  for (let attempt = 0; ; attempt++) {
    const mesh = new wasm.Mesh({ numProp: 3, vertProperties: verts, triVerts: order });
    try {
      // merge() hands the merge vectors back as a copy now (4.0), it no longer writes them
      // in place; and degenerate triangles dropped at ingest is removeDegenerates().
      const whole = new wasm.Manifold(mesh.merge());
      const m = whole.removeDegenerates();
      whole.delete();
      if (m.status() === 'NoError' && !m.isEmpty()) {
        // Wound the other way round (a publisher's faces looking inward): turned outside out.
        if (m.volume() >= 0) return m;
        m.delete();
        if (attempt === 0) {
          for (let i = 0; i < order.length; i += 3) [order[i + 1], order[i + 2]] = [order[i + 2], order[i + 1]];
          continue;
        }
      } else m.delete();
    } catch {
      // Not a closed solid.
    }
    return null;
  }
}

// A solid's triangles, as a shell in the solid's own frame (relative to the origin
// toSolid() was given).
export function shellOf(solid: Solid): Shell {
  const mesh = solid.getMesh();
  const p = mesh.vertProperties;
  const n = mesh.numProp;
  const points: Pt[] = [];
  for (let i = 0; i < p.length / n; i++) points.push([p[i * n], p[i * n + 1], p[i * n + 2]]);
  return { points, tris: Array.from(mesh.triVerts) };
}

// How narrow a solid is at its narrowest: over the directions its bigger faces face, how far
// it extends along that direction (a box: its shortest side; a sloped roof plate: its
// thickness). Faces with little area don't count (a chamfer, a ridge line).
export function narrowest(shell: Shell): number {
  interface Side {
    normal: Pt;
    area: number;
  }
  const sides = new Map<string, Side>();
  let total = 0;
  const { points, tris } = shell;
  for (let t = 0; t < tris.length; t += 3) {
    const [a, b, c] = [points[tris[t]], points[tris[t + 1]], points[tris[t + 2]]];
    const n = newell([a, b, c]);
    const area = Math.hypot(n[0], n[1], n[2]);
    if (area < 1e-9) continue;
    // Directions rounded to a hundredth, both ways round one.
    const u: Pt = [n[0] / area, n[1] / area, n[2] / area];
    const flip = u[0] < 0 || (u[0] === 0 && (u[1] < 0 || (u[1] === 0 && u[2] < 0))) ? -1 : 1;
    const k = u.map((x) => Math.round((x * flip) / 0.01)).join(',');
    const side = sides.get(k) ?? sides.set(k, { normal: u.map((x) => x * flip) as Pt, area: 0 }).get(k)!;
    side.area += area / 2;
    total += area / 2;
  }
  let best = Infinity;
  for (const { normal: n, area } of sides.values()) {
    if (area < 0.05 * total) continue;
    let [lo, hi] = [Infinity, -Infinity];
    for (const p of points) {
      const d = p[0] * n[0] + p[1] * n[1] + p[2] * n[2];
      lo = Math.min(lo, d);
      hi = Math.max(hi, d);
    }
    best = Math.min(best, hi - lo);
  }
  return best;
}

// How far (metres) a cell's four corners may leave the plane its piece lies in.
const PLANAR = 0.01;
// The most cells a lattice may have; a wider step is taken rather than more.
const MOST_CELLS = 400000;

// What stands under a surface that won't close: a heightfield, the way a terrain is built — no
// booleans, nothing to pinch or cross. A lattice half a nozzle wide lies over the plan; every
// lattice point takes the height of the highest upward face above it, a cell belongs to the body
// where a face covers its middle (corners no face reaches continue that face's plane, so the
// body reaches the roof's edge from within half a cell), and the top is laid over cells on one
// plane in one piece, the rest one by one. Every rim point stays a corner of the top, the outline
// is skirted down to the surface's lowest point and that base is capped: every edge on exactly
// two faces, by construction. What faced down is filled in, and a wall comes from the ground
// under the roof's edge: the result has no overhang, which is what a print wants, and keeps the
// roofscape as published, to the lattice. `nozzleM` is a nozzle width in metres. Null where
// nothing printable stands.
// The triangles are the ones closeShell() made (wound counter-clockwise seen from outside,
// whether or not the shell closes), `origin` the point they are relative to.
export function underUpward(wasm: Wasm, shell: Shell, origin: Pt, nozzleM = 0.5): Solid | null {
  const { points: P, tris: T } = shell;
  let baseZ = Infinity;
  for (const p of P) baseZ = Math.min(baseZ, p[2]);
  // The upward faces, with the height of each over a point of the plan.
  const faces: { a: Pt; b: [number, number]; c: [number, number]; x0: number; x1: number; y0: number; y1: number; det: number; h: (x: number, y: number) => number }[] = [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let t = 0; t + 2 < T.length; t += 3) {
    const [a, b, c] = [P[T[t]], P[T[t + 1]], P[T[t + 2]]];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const w = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(w[0], w[1], w[2]);
    // Not facing up (a wall, a ceiling): nothing stands under it that the roof asked for.
    if (!len || w[2] <= 0.05 * len || w[2] / 2 < 1e-9) continue;
    // A wall published facing slightly up, thinner in plan than half a lattice step: a lattice
    // point falling on it would take the wall's plane a step up or down — a needle on the roof.
    // Not stood under; that thin, nothing under 45° stands a tenth of a millimetre anyway.
    const rim = Math.hypot(a[0] - b[0], a[1] - b[1]) + Math.hypot(b[0] - c[0], b[1] - c[1]) + Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (rim && w[2] / rim < nozzleM / 4 && w[2] < Math.hypot(w[0], w[1])) continue;
    const [fx0, fx1] = [Math.min(a[0], b[0], c[0]), Math.max(a[0], b[0], c[0])];
    const [fy0, fy1] = [Math.min(a[1], b[1], c[1]), Math.max(a[1], b[1], c[1])];
    x0 = Math.min(x0, fx0); x1 = Math.max(x1, fx1); y0 = Math.min(y0, fy0); y1 = Math.max(y1, fy1);
    // The denominator of the barycentric coordinates in the plan.
    const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    faces.push({ a, b: [b[0], b[1]], c: [c[0], c[1]], x0: fx0, x1: fx1, y0: fy0, y1: fy1, det, h: (x, y) => a[2] - (w[0] * (x - a[0]) + w[1] * (y - a[1])) / w[2] });
  }
  if (!faces.length || !(x1 > x0) || !(y1 > y0)) return null;
  let g = nozzleM / 2;
  let nx = Math.max(1, Math.ceil((x1 - x0) / g - 1e-9));
  let ny = Math.max(1, Math.ceil((y1 - y0) / g - 1e-9));
  while (nx * ny > MOST_CELLS) {
    g *= 2;
    nx = Math.max(1, Math.ceil((x1 - x0) / g - 1e-9));
    ny = Math.max(1, Math.ceil((y1 - y0) / g - 1e-9));
  }
  const X = (i: number): number => x0 + i * g;
  const Y = (j: number): number => y0 + j * g;
  const W = nx + 1;
  const key = (i: number, j: number): number => j * W + i;
  const I = (k: number): number => k % W;
  const J = (k: number): number => Math.floor(k / W);
  const top = new Float64Array(W * (ny + 1)).fill(-Infinity);
  const under = new Int32Array(nx * ny).fill(-1);
  // Whether a plan point lies on a face (edges and corners count).
  const on = (f: (typeof faces)[number], x: number, y: number): boolean => {
    const { a, b, c, det } = f;
    const u = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / det;
    const v = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / det;
    return u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9;
  };
  const clamp = (v: number, m: number): number => Math.min(m, Math.max(0, v));
  faces.forEach((f, k) => {
    // Lattice points on the face take its height where it is the highest.
    for (let j = Math.max(0, Math.ceil((f.y0 - y0) / g - 1e-9)); j <= Math.min(ny, Math.floor((f.y1 - y0) / g + 1e-9)); j++)
      for (let i = Math.max(0, Math.ceil((f.x0 - x0) / g - 1e-9)); i <= Math.min(nx, Math.floor((f.x1 - x0) / g + 1e-9)); i++) {
        const [x, y] = [X(i), Y(j)];
        if (!on(f, x, y)) continue;
        const h = f.h(x, y);
        if (h > top[key(i, j)]) top[key(i, j)] = h;
      }
    // Cells whose middle the face covers.
    for (let j = clamp(Math.ceil((f.y0 - y0) / g - 0.5), ny - 1); j <= clamp(Math.floor((f.y1 - y0) / g - 0.5), ny - 1); j++)
      for (let i = clamp(Math.ceil((f.x0 - x0) / g - 0.5), nx - 1); i <= clamp(Math.floor((f.x1 - x0) / g - 0.5), nx - 1); i++) {
        if (under[j * nx + i] < 0 && on(f, X(i) + g / 2, Y(j) + g / 2)) under[j * nx + i] = k;
      }
  });
  const cornersOf = (i: number, j: number): [number, number][] => [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
  const h4 = (i: number, j: number): number[] => cornersOf(i, j).map(([ci, cj]) => top[key(ci, cj)]);
  // Corners no face reaches take the height of a face over their cell's middle.
  const fillCorners = (i: number, j: number): void => {
    const f = faces[under[j * nx + i]];
    for (const [ci, cj] of cornersOf(i, j)) if (top[key(ci, cj)] === -Infinity) top[key(ci, cj)] = f.h(X(ci), Y(cj));
  };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (under[j * nx + i] >= 0) fillCorners(i, j);
  // Cells level with the base — the ground a body stands on, published facing up too: sheets of
  // no thickness, not part of the body.
  const flat = baseZ + nozzleM / 40;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (under[j * nx + i] >= 0 && h4(i, j).every((h) => h < flat)) under[j * nx + i] = -1;
  }
  // Two cells meeting only at a corner would pinch the outline there: one of the other two joins,
  // taking an in-cell's face for the corners no face reaches.
  for (let again = true; again;) {
    again = false;
    for (let j = 1; j < ny; j++) for (let i = 1; i < nx; i++) {
      const q = cornersOf(i - 1, j - 1).map(([ci, cj]) => cj * nx + ci);
      const ins = q.map((c) => under[c] >= 0);
      if (!((ins[0] && ins[2] && !ins[1] && !ins[3]) || (!ins[0] && !ins[2] && ins[1] && ins[3]))) continue;
      const add = ins[0] ? 1 : 0;
      under[q[add]] = under[q[ins[0] ? 0 : 1]];
      fillCorners(...cornersOf(i - 1, j - 1)[add]);
      again = true;
    }
  }
  const isIn = (i: number, j: number): boolean => i >= 0 && j >= 0 && i < nx && j < ny && under[j * nx + i] >= 0;
  // Pits in the footprint — holes a few cells wide, too narrow to print, left where only a
  // wall covered a cell's middle: closed from the cells round them, which lend them a face.
  {
    const seen = new Uint8Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      if (under[j * nx + i] >= 0 || seen[j * nx + i]) continue;
      const pit: [number, number][] = [[i, j]];
      seen[j * nx + i] = 1;
      let enclosed = true;
      const around: number[] = [];
      for (let q = 0; q < pit.length; q++) {
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const pi = pit[q][0] + di, pj = pit[q][1] + dj;
          if (!isIn(pi, pj) && (pi < 0 || pj < 0 || pi >= nx || pj >= ny)) { enclosed = false; continue; }
          if (isIn(pi, pj)) around.push(pj * nx + pi);
          else if (!seen[pj * nx + pi]) { seen[pj * nx + pi] = 1; pit.push([pi, pj]); }
        }
      }
      // A pit: at most nine cells, three cells across. A slot: no row (or no column) of it more
      // than two cells long, however far it runs — a cell-wide slot prints as nothing either way.
      const rows = new Map<number, number>(), columns = new Map<number, number>();
      for (const [a, b] of pit) { rows.set(b, (rows.get(b) ?? 0) + 1); columns.set(a, (columns.get(a) ?? 0) + 1); }
      const widest = Math.max(0, ...rows.values()), deepest = Math.max(0, ...columns.values());
      const xs = pit.map(([a]) => a), ys = pit.map(([, b]) => b);
      const small = pit.length <= 9 && Math.max(...xs) - Math.min(...xs) <= 2 && Math.max(...ys) - Math.min(...ys) <= 2;
      const slot = Math.min(widest, deepest) <= 2;
      if (!enclosed || !around.length || !(small || slot)) continue;
      const from = under[around[0]];
      for (const [ci, cj] of pit) under[cj * nx + ci] = from;
      for (const [ci, cj] of pit) fillCorners(ci, cj);
    }
  }
  // Cells on one plane, flooded from each in turn; the rest on their own.
  const group = new Int32Array(nx * ny).fill(-1);
  const groups: [number, number][][] = [];
  const allCells: [number, number][] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (!isIn(i, j)) continue;
    allCells.push([i, j]);
    if (group[j * nx + i] >= 0) continue;
    const [z00, z10, , z01] = h4(i, j);
    const B = (z10 - z00) / g, C = (z01 - z00) / g, A = z00 - B * X(i) - C * Y(j);
    const fits = (ci: number, cj: number): boolean => cornersOf(ci, cj).every(([px, py]) => Math.abs(top[key(px, py)] - (A + B * X(px) + C * Y(py))) <= PLANAR);
    const cells: [number, number][] = [[i, j]];
    group[j * nx + i] = groups.length;
    if (fits(i, j)) {
      for (let at = 0; at < cells.length; at++) {
        const [ci, cj] = cells[at];
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const pi = ci + di, pj = cj + dj;
          if (!isIn(pi, pj) || group[pj * nx + pi] >= 0 || !fits(pi, pj)) continue;
          group[pj * nx + pi] = groups.length;
          cells.push([pi, pj]);
        }
      }
    }
    groups.push(cells);
  }
  // The mesh: rim points of the top and the base's points under them, each made once.
  const points: Pt[] = [];
  const tris: number[] = [];
  const corner = new Int32Array(W * (ny + 1)).fill(-1);
  const foot = new Int32Array(W * (ny + 1)).fill(-1);
  const below = (i: number, j: number): number => {
    const k = key(i, j);
    if (foot[k] < 0) { foot[k] = points.length; points.push([X(i), Y(j), baseZ]); }
    return foot[k];
  };
  // A rim point standing no higher than the base is the base's own point, so the top meets the
  // base there in one edge instead of two.
  const at = (i: number, j: number): number => {
    const k = key(i, j);
    if (top[k] <= baseZ) return below(i, j);
    if (corner[k] < 0) { corner[k] = points.length; points.push([X(i), Y(j), top[k]]); }
    return corner[k];
  };
  // The rim of a set of cells: its unit edges, each with the set on its left, strung into loops
  // by always taking the leftmost turn. A set touching itself at a corner has a rim that passes
  // through that corner twice, one walk round two lobes: each lobe is cut off as a loop of its own.
  const rims = (cells: [number, number][], member: (i: number, j: number) => boolean = isIn): number[][] => {
    const out = new Map<number, number[]>();
    const add = (a: number, b: number): void => { const l = out.get(a); if (l) l.push(b); else out.set(a, [b]); };
    for (const [i, j] of cells) {
      if (!member(i, j - 1)) add(key(i, j), key(i + 1, j));
      if (!member(i + 1, j)) add(key(i + 1, j), key(i + 1, j + 1));
      if (!member(i, j + 1)) add(key(i + 1, j + 1), key(i, j + 1));
      if (!member(i - 1, j)) add(key(i, j + 1), key(i, j));
    }
    const used = new Set<number>();
    const walks: number[][] = [];
    for (const [a0, firsts] of out) for (const first of firsts) {
      if (used.has(a0 * W * (ny + 1) + first)) continue;
      const walk = [a0];
      let x = a0, y = first;
      for (;;) {
        used.add(x * W * (ny + 1) + y);
        if (y === a0) break;
        walk.push(y);
        const d = [I(y) - I(x), J(y) - J(x)];
        const cands = (out.get(y) ?? []).filter((b) => !used.has(y * W * (ny + 1) + b));
        if (!cands.length) break;
        let best = cands[0], bestTurn = -Infinity;
        for (const b of cands) {
          const o = [I(b) - I(y), J(b) - J(y)];
          const turn = Math.atan2(d[0] * o[1] - d[1] * o[0], d[0] * o[0] + d[1] * o[1]);
          if (turn > bestTurn) { bestTurn = turn; best = b; }
        }
        x = y; y = best;
      }
      walks.push(walk);
    }
    const loops: number[][] = [];
    const pending = walks.slice();
    while (pending.length) {
      const walk = pending.pop()!;
      const seenAt = new Map<number, number>();
      let again = -1;
      for (let q = 0; q < walk.length && again < 0; q++) {
        if (seenAt.has(walk[q])) again = q;
        else seenAt.set(walk[q], q);
      }
      if (again < 0) { if (walk.length >= 3) loops.push(walk); continue; }
      const first = seenAt.get(walk[again])!;
      const a = walk.slice(first, again), b = [...walk.slice(again), ...walk.slice(0, first)];
      if (a.length >= 3) pending.push(a);
      if (b.length >= 3) pending.push(b);
    }
    return loops;
  };
  const area2 = (loop: number[]): number => {
    let s = 0;
    for (let q = 0; q < loop.length; q++) { const a = loop[q], b = loop[(q + 1) % loop.length]; s += I(a) * J(b) - I(b) * J(a); }
    return s;
  };
  // A hole-free rim loop, wound with the set on its left, as triangles over its own points —
  // every point kept, so the faces next to it meet a corner at each step of the lattice. Wound
  // upward for a top, downward for a base.
  const earclip = (loop: number[], upward: boolean): void => {
    const n = loop.length;
    const prev = new Int32Array(n), next = new Int32Array(n);
    for (let q = 0; q < n; q++) { prev[q] = (q + n - 1) % n; next[q] = (q + 1) % n; }
    const xi = loop.map(I), yj = loop.map(J);
    const turn = (a: number, v: number, b: number): number => (xi[v] - xi[a]) * (yj[b] - yj[a]) - (xi[b] - xi[a]) * (yj[v] - yj[a]);
    const alive = new Uint8Array(n).fill(1);
    const vertex = upward ? at : below;
    const emit = (a: number, v: number, b: number): void => {
      const [ka, kv, kb] = [loop[a], loop[v], loop[b]];
      tris.push(vertex(I(ka), J(ka)), upward ? vertex(I(kv), J(kv)) : vertex(I(kb), J(kb)), upward ? vertex(I(kb), J(kb)) : vertex(I(kv), J(kv)));
    };
    // The fattest ear among the next few corners that can be cut: thin fans, cut later where a
    // roof structure joins the body, make slivers, and slivers are what crossings are made of.
    const edge2 = (p: number, q: number): number => (xi[p] - xi[q]) ** 2 + (yj[p] - yj[q]) ** 2;
    const quality = (a: number, v: number, b: number): number => { const t = turn(a, v, b); const e = edge2(a, v) + edge2(v, b) + edge2(b, a); return e ? t / e : 0; };
    let left = n, cur = 0, sinceClip = 0;
    while (left > 3) {
      let bestQ = -1, bestCur = -1, bestA = 0, bestB = 0;
      for (let c = cur, k = 0; k < 8 && k < left; k++, c = next[c]) {
        const a = prev[c], b = next[c];
        if (turn(a, c, b) <= 0) continue;
        const q = quality(a, c, b);
        if (q <= bestQ) continue;
        // No other point of the loop in the ear or on its side.
        let clear = true;
        for (let p = next[b]; p !== a; p = next[p]) if (turn(a, c, p) >= 0 && turn(c, b, p) >= 0 && turn(b, a, p) >= 0) { clear = false; break; }
        if (clear) { bestQ = q; bestCur = c; bestA = a; bestB = b; }
      }
      if (bestCur >= 0) {
        emit(bestA, bestCur, bestB);
        next[bestA] = bestB; prev[bestB] = bestA;
        cur = bestA; left--; sinceClip = 0;
        continue;
      }
      let a = prev[cur], b = next[cur];
      let clip = false;
      if (turn(a, cur, b) > 0) {
        clip = true;
        for (let p = next[b]; p !== a; p = next[p]) if (turn(a, cur, p) >= 0 && turn(cur, b, p) >= 0 && turn(b, a, p) >= 0) { clip = false; break; }
      }
      if (!clip && sinceClip > left) {
        // Gone round without a cut (never on a rim as traced): cut where the loop turns most.
        for (let q = 0; q < n; q++) if (alive[q] && turn(prev[q], q, next[q]) > turn(a, cur, b)) { cur = q; a = prev[q]; b = next[q]; }
        clip = true;
      }
      if (!clip) { cur = b; sinceClip++; continue; }
      emit(a, cur, b);
      alive[cur] = 0;
      next[a] = b; prev[b] = a;
      cur = a; left--; sinceClip = 0;
    }
    emit(prev[cur], cur, next[cur]);
  };
  // A set of cells as a surface: its parts one by one; a part with holes is cut along the lattice
  // row over its highest hole, which opens that hole to the cut, until none is left.
  const surface = (cells: [number, number][], upward: boolean): void => {
    const member = new Uint8Array(nx * ny);
    for (const [i, j] of cells) member[j * nx + i] = 1;
    const inSet = (i: number, j: number): boolean => i >= 0 && j >= 0 && i < nx && j < ny && member[j * nx + i] === 1;
    const seen = new Uint8Array(nx * ny);
    for (const [i0, j0] of cells) {
      if (seen[j0 * nx + i0]) continue;
      const part: [number, number][] = [[i0, j0]];
      seen[j0 * nx + i0] = 1;
      for (let q = 0; q < part.length; q++)
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const i = part[q][0] + di, j = part[q][1] + dj;
          if (inSet(i, j) && !seen[j * nx + i]) { seen[j * nx + i] = 1; part.push([i, j]); }
        }
      const loops = rims(part, inSet);
      let cut = -1;
      for (const loop of loops) if (area2(loop) < 0) for (const k of loop) cut = Math.max(cut, J(k));
      if (cut < 0) { for (const loop of loops) if (area2(loop) > 0) earclip(loop, upward); continue; }
      surface(part.filter(([, j]) => j < cut), upward);
      surface(part.filter(([, j]) => j >= cut), upward);
    }
  };
  for (const cells of groups) {
    // A cell on its own: two triangles over its corners.
    if (cells.length === 1) {
      const [i, j] = cells[0];
      tris.push(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1));
      continue;
    }
    surface(cells, true);
  }
  // The base over the whole footprint, then the skirt: each rim edge down to the base, facing out.
  const outline = rims(allCells);
  surface(allCells, false);
  for (const loop of outline) {
    for (let q = 0; q < loop.length; q++) {
      const [a, b] = [loop[q], loop[(q + 1) % loop.length]];
      const [ai, aj] = [I(a), J(a)], [bi, bj] = [I(b), J(b)];
      if (top[a] > baseZ) tris.push(at(ai, aj), below(ai, aj), below(bi, bj));
      if (top[b] > baseZ) tris.push(top[a] > baseZ ? at(ai, aj) : below(ai, aj), below(bi, bj), at(bi, bj));
    }
  }
  const solid = toSolid(wasm, { points, tris }, origin);
  if (!solid || solid.volume() <= 0) { solid?.delete(); return null; }
  return solid;
}

// A closed surface to measure other things against: the nearest point on it to any point.
// Found in two passes: the corners of every face give an upper bound that leaves out most
// faces, the rest are searched exactly.
export class Surface {
  private readonly tris: { a: Pt; b: Pt; c: Pt; normal: Pt; mid: Pt; radius: number }[] = [];

  constructor(shell: Shell) {
    const { points, tris } = shell;
    for (let t = 0; t < tris.length; t += 3) {
      const [a, b, c] = [points[tris[t]], points[tris[t + 1]], points[tris[t + 2]]];
      const n = newell([a, b, c]);
      const area = Math.hypot(n[0], n[1], n[2]);
      if (area < 1e-12) continue;
      const mid: Pt = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
      const radius = Math.max(...[a, b, c].map((p) => distance(p, mid)));
      this.tris.push({ a, b, c, normal: [n[0] / area, n[1] / area, n[2] / area], mid, radius });
    }
  }

  // The nearest point of the surface to `p`, with its distance and a point just inside
  // the solid there (the surface's triangles are wound counter-clockwise seen from outside).
  nearest(p: Pt): { distance: number; inside: Pt } {
    let [best, at, normal]: [number, Pt, Pt] = [Infinity, p, [0, -1, 0]];
    for (const t of this.tris)
      for (const v of [t.a, t.b, t.c]) {
        const d = distance(p, v);
        if (d < best) [best, at, normal] = [d, v, t.normal];
      }
    for (const t of this.tris) {
      if (distance(p, t.mid) - t.radius > best) continue;
      const q = closestOnTriangle(p, t.a, t.b, t.c);
      const d = distance(p, q);
      if (d < best) [best, at, normal] = [d, q, t.normal];
    }
    // Half a metre in: past the surface, into the solid (bodies are thicker than that).
    return { distance: best, inside: [at[0] - normal[0] * 0.5, at[1] - normal[1] * 0.5, at[2] - normal[2] * 0.5] };
  }

  // How far a solid is from the surface: the nearest of its corners (0 where they touch or
  // overlap, as far as its corners say). The solid's corners are relative to `origin`, the
  // surface in the frame the coordinates were taken out of.
  gap(solid: Solid, origin: Pt): number {
    let best = Infinity;
    for (const p of shellOf(solid).points) best = Math.min(best, this.nearest([p[0] + origin[0], p[1] + origin[1], p[2] + origin[2]]).distance);
    return best;
  }
}

const distance = (p: Pt, q: Pt) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

// The closest point of triangle a-b-c to p (Ericson, Real-Time Collision Detection).
function closestOnTriangle(p: Pt, a: Pt, b: Pt, c: Pt): Pt {
  const ab: Pt = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac: Pt = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const dot = (u: Pt, v: Pt) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const ap: Pt = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const [d1, d2] = [dot(ab, ap), dot(ac, ap)];
  if (d1 <= 0 && d2 <= 0) return a;
  const bp: Pt = [p[0] - b[0], p[1] - b[1], p[2] - b[2]];
  const [d3, d4] = [dot(ab, bp), dot(ac, bp)];
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return lerp(a, b, d1 / (d1 - d3));
  const cp: Pt = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
  const [d5, d6] = [dot(ab, cp), dot(ac, cp)];
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return lerp(a, c, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return lerp(b, c, (d4 - d3) / (d4 - d3 + d5 - d6));
  const denom = 1 / (va + vb + vc);
  const [v, w] = [vb * denom, vc * denom];
  return [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w];
}

const lerp = (a: Pt, b: Pt, t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// A piece near a body, joined to it: the piece and a copy of it moved into the body (from
// the piece's middle, past the surface's nearest point to it, and a little further), so the
// two unite. The copy keeps the piece's own shape: a neck as wide as the piece between it
// and the body, however far it was (within reason). The surface is in the frame the pieces'
// coordinates were taken out of, `origin` the point they are relative to.
export function bridged(wasm: Wasm, piece: Solid, surface: Surface, origin: Pt): Solid {
  const points = shellOf(piece).points;
  const middle: Pt = [0, 1, 2].map((k) => points.reduce((a, p) => a + p[k], 0) / points.length) as Pt;
  const { inside } = surface.nearest([middle[0] + origin[0], middle[1] + origin[1], middle[2] + origin[2]]);
  const to: Pt = [inside[0] - origin[0], inside[1] - origin[1], inside[2] - origin[2]];
  // The copy's middle goes a little past the point inside the body.
  const length = Math.hypot(to[0] - middle[0], to[1] - middle[1], to[2] - middle[2]) || 1;
  const shift = length + 0.3;
  const copy = piece.translate([(to[0] - middle[0]) / length * shift, (to[1] - middle[1]) / length * shift, (to[2] - middle[2]) / length * shift]);
  const out = wasm.Manifold.union([piece, copy]);
  copy.delete();
  return out;
}
