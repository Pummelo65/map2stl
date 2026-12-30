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
const GROW = 0.00005;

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
    mesh.merge();
    try {
      const m = new wasm.Manifold(mesh);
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

// What stands under a surface that won't close: its roof, plane by plane — every group of
// same-plane upward-facing triangles becomes one solid standing on the surface's lowest
// point, the roof faces on top, the sides vertical, the footprint flat at the bottom. What
// faced down is filled in, and a wall comes from the ground under the roof's edge: the
// result has no overhang, which is what a print wants, and keeps the roofscape as
// published. Each region is a hair wider than published about its own middle: where two
// planes meet, the solids then overlap by a hair instead of meeting on the exact line
// under their shared edge — met exactly, the united body pinches there (an edge four faces
// are on, which a slicer welds into a defect; that is why the rebuild once was withdrawn).
// Plane regions, not single triangles, keep the union small: a roof face triangulated into
// thousands of corners is one solid. Null where nothing printable stands.
// The triangles are the ones closeShell() made (wound counter-clockwise seen from outside,
// whether or not the shell closes), `origin` the point they are relative to.
export function underUpward(wasm: Wasm, shell: Shell, origin: Pt): Solid | null {
  const baseZ = shell.points.reduce((m, p) => Math.min(m, p[2]), Infinity);
  // The upward triangles by plane: a plane is its unit normal and its distance along it; a
  // triangle joins the first plane near enough (the same roof face published in pieces,
  // whose corners sit a hair apart and whose small triangles' normals wobble accordingly —
  // groups split too fine would overlap themselves in hair-thin wedges the union answers
  // with sheets of no area).
  const planes: { n: Pt; d: number; tris: number[][] }[] = [];
  for (let t = 0; t + 2 < shell.tris.length; t += 3) {
    const [i, j, k] = [shell.tris[t], shell.tris[t + 1], shell.tris[t + 2]];
    const [a, b, c] = [shell.points[i], shell.points[j], shell.points[k]];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const w = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(w[0], w[1], w[2]);
    // Not facing up (a wall, a ceiling): a nearly vertical face's solid would be a wall of
    // its own, nothing stands under it that the roof asked for.
    if (w[2] <= 0.05 * len) continue;
    const n: Pt = [w[0] / len, w[1] / len, w[2] / len];
    const d = n[0] * a[0] + n[1] * a[1] + n[2] * a[2];
    let p = planes.findIndex((q) => Math.abs(q.n[0] - n[0]) < 1e-4 && Math.abs(q.n[1] - n[1]) < 1e-4 && Math.abs(q.n[2] - n[2]) < 1e-4 && Math.abs(q.d - d) < 1e-4);
    if (p < 0) { planes.push({ n, d, tris: [] }); p = planes.length - 1; }
    planes[p].tris.push([i, j, k]);
  }
  const solids: Solid[] = [];
  for (const plane of planes) {
    // How many of the plane's triangles use each edge; edges of one run round the region's
    // rim (the shell's points are welded, so a corner two triangles share is one number).
    const use = new Map<string, { a: number; b: number; c: number; seen: boolean }>();
    for (const [i, j, k] of plane.tris) for (const [a, b] of [[i, j], [j, k], [k, i]] as const) {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      const e = use.get(key);
      if (e) e.c++;
      else use.set(key, { a: Math.min(a, b), b: Math.max(a, b), c: 1, seen: false });
    }
    const rim = [...use.values()].filter((e) => e.c !== 2);
    const leaving = new Map<number, { e: (typeof rim)[number]; to: number }[]>();
    for (const e of rim) {
      (leaving.get(e.a) ?? leaving.set(e.a, []).get(e.a)!).push({ e, to: e.b });
      (leaving.get(e.b) ?? leaving.set(e.b, []).get(e.b)!).push({ e, to: e.a });
    }
    // Rim edges into loops; only closed ones hold a region.
    const loops: number[][] = [];
    for (const e of rim) {
      if (e.seen) continue;
      e.seen = true;
      const loop = [e.a];
      let at = e.b;
      let closed = false;
      for (;;) {
        loop.push(at);
        if (at === loop[0]) { loop.pop(); closed = true; break; }
        const next = (leaving.get(at) ?? []).find((x) => !x.e.seen);
        if (!next) break;
        next.e.seen = true;
        at = next.to;
      }
      if (closed && loop.length >= 3) loops.push(loop);
    }
    if (!loops.length) continue;
    // The plane's own 2D, right-handed about its normal, so earcut cuts the top in it.
    const o = shell.points[plane.tris[0][0]];
    const raw = [shell.points[plane.tris[0][1]][0] - o[0], shell.points[plane.tris[0][1]][1] - o[1], shell.points[plane.tris[0][1]][2] - o[2]];
    const exLen = Math.hypot(raw[0], raw[1], raw[2]) || 1;
    const ex: Pt = [raw[0] / exLen, raw[1] / exLen, raw[2] / exLen];
    const ey: Pt = [plane.n[1] * ex[2] - plane.n[2] * ex[1], plane.n[2] * ex[0] - plane.n[0] * ex[2], plane.n[0] * ex[1] - plane.n[1] * ex[0]];
    const xy = (i: number): [number, number] => {
      const q = shell.points[i];
      const r = [q[0] - o[0], q[1] - o[1], q[2] - o[2]];
      return [r[0] * ex[0] + r[1] * ex[1] + r[2] * ex[2], r[0] * ey[0] + r[1] * ey[1] + r[2] * ey[2]];
    };
    const area = (loop: number[]): number => {
      let s = 0;
      for (let x = 0; x < loop.length; x++) { const [ax, ay] = xy(loop[x]); const [bx, by] = xy(loop[(x + 1) % loop.length]); s += ax * by - bx * ay; }
      return s / 2;
    };
    const inside = (loop: number[], pt: [number, number]): boolean => {
      let inn = false;
      for (let x = 0; x < loop.length; x++) {
        const [ax, ay] = xy(loop[x]); const [bx, by] = xy(loop[(x + 1) % loop.length]);
        if ((ay > pt[1]) !== (by > pt[1]) && pt[0] < ((bx - ax) * (pt[1] - ay)) / (by - ay) + ax) inn = !inn;
      }
      return inn;
    };
    // Which loop a loop sits in (the smallest one that holds it), so holes go to earcut
    // behind their own outer ring: outers wound counter-clockwise, holes clockwise.
    const ordered: { loop: number[]; hole: boolean }[] = [];
    const bySize = [...loops].sort((x, y) => Math.abs(area(y)) - Math.abs(area(x)));
    const parentOf = new Map<number[], number[]>();
    for (let x = 0; x < bySize.length; x++) for (let y = x - 1; y >= 0; y--) if (inside(bySize[y], xy(bySize[x][0]))) { parentOf.set(bySize[x], bySize[y]); break; }
    for (const loop of bySize) if (!parentOf.has(loop)) {
      ordered.push({ loop: area(loop) < 0 ? [...loop].reverse() : loop, hole: false });
      for (const h of bySize) if (parentOf.get(h) === loop) ordered.push({ loop: area(h) > 0 ? [...h].reverse() : h, hole: true });
    }
    // The top triangles out of earcut, then the same below at the lowest point, walls down
    // every rim edge. The whole region a hair wider than published about its own middle, z
    // untouched: where two planes meet, the solids then overlap by a hair instead of
    // meeting exactly on their shared line (the pinch that got the rebuild withdrawn), and
    // nothing of the region's walls or bottom sits flush on a neighbour's.
    let cx = 0, cy = 0, count = 0;
    for (const { loop } of ordered) for (const i of loop) { cx += shell.points[i][0]; cy += shell.points[i][1]; count++; }
    if (!count) continue;
    cx /= count; cy /= count;
    let reach = 0;
    for (const { loop } of ordered) for (const i of loop) reach = Math.max(reach, Math.hypot(shell.points[i][0] - cx, shell.points[i][1] - cy));
    if (!reach) continue;
    const k = 1 + GROW / reach;
    const wide = (i: number): Pt => { const q = shell.points[i]; return [cx + (q[0] - cx) * k, cy + (q[1] - cy) * k, q[2]]; };
    const topAt = new Map<number, number>();
    const lowAt = new Map<number, number>();
    const pts: Pt[] = [];
    const tris: number[] = [];
    const top = (i: number): number => { let t = topAt.get(i); if (t === undefined) { t = pts.length; topAt.set(i, t); pts.push(wide(i)); } return t; };
    const low = (i: number): number => { let t = lowAt.get(i); if (t === undefined) { const q = wide(i); t = pts.length; lowAt.set(i, t); pts.push([q[0], q[1], baseZ]); } return t; };
    const wall = (a: number, b: number): void => { tris.push(low(a), low(b), top(b), low(a), top(b), top(a)); };
    const rimEdges: [number, number][] = [];
    const flat: number[] = [];
    const slot: number[] = [];
    const holes: number[] = [];
    for (const { loop, hole } of ordered) {
      if (hole) holes.push(flat.length / 2);
      for (let x = 0; x < loop.length; x++) {
        const i = loop[x];
        rimEdges.push([i, loop[(x + 1) % loop.length]]);
        const [x2, y2] = xy(i);
        flat.push(x2, y2);
        slot.push(i);
      }
    }
    const cut = earcut(flat, holes.length ? holes : undefined, 2);
    for (let c = 0; c + 2 < cut.length; c += 3) {
      const [t0, t1, t2] = [slot[cut[c]], slot[cut[c + 1]], slot[cut[c + 2]]];
      const [x0, y0] = xy(t0); const [x1, y1] = xy(t1); const [x2, y2] = xy(t2);
      if ((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0) > 0) tris.push(top(t0), top(t1), top(t2), low(t0), low(t2), low(t1));
      else tris.push(top(t0), top(t2), top(t1), low(t0), low(t1), low(t2));
    }
    for (const [a, b] of rimEdges) wall(a, b);
    const solid = toSolid(wasm, { points: pts, tris }, origin);
    if (!solid || solid.volume() <= 0) { solid?.delete(); continue; }
    solids.push(solid);
  }
  // All united, a few hundred at a time (one union of thousands is slow). Anything failing:
  // nothing to print, the caller gives way.
  const BATCH = 256;
  const batches: Solid[] = [];
  try {
    for (let i = 0; i < solids.length; i += BATCH) batches.push(wasm.Manifold.union(solids.slice(i, i + BATCH)));
    solids.forEach((m) => m.delete());
    if (!batches.length) return null;
    const all = batches.length === 1 ? batches[0] : wasm.Manifold.union(batches);
    if (batches.length > 1) batches.forEach((m) => m.delete());
    // Where near-parallel regions overlap, the wedges pinch out in faces of no area, and
    // their seams stay on the body as edges four faces are on: a simplify a tenth of a
    // millimetre across — far under the line width, far over the noise — collapses them.
    let clean = all;
    try {
      const s = all.simplify(0.0001);
      if (s && !s.isEmpty() && s.volume() > 0) { all.delete(); clean = s; }
      else s?.delete();
    } catch { /* without the simplify, the union as it came */ }
    if (clean.isEmpty() || clean.volume() <= 0) {
      clean.delete();
      return null;
    }
    return clean;
  } catch {
    solids.forEach((m) => m.delete());
    batches.forEach((m) => m.delete());
    return null;
  }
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
