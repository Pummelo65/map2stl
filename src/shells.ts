// Triangles seen as a surface, the way a slicer sees them in the file: a triangle is its three
// corners' places, and two faces are joined over an edge when they go over it, each way, between
// the same two places. From that: the shells a list forms, whether one is closed (every edge on
// exactly two faces), and `mend`, which makes solids of what it can.

export type Triangle = [string, string, string];
type XYZ = [number, number, number];

const place = (x: number, y: number, z: number): string => `${x},${y},${z}`;

const xyz = (key: string): XYZ => key.split(',').map(Number) as XYZ;
const edgeKey = (a: string, b: string) => (a < b ? a + '|' + b : b + '|' + a);

// A part's triangles `list` (each a number into `tr`, nine numbers a triangle) by their corners.
// One squashed flat (two corners at the same place) is left out.
export function triangles(tr: Float32Array, list: number[]): Triangle[] {
  const out: Triangle[] = [];
  for (const t of list) {
    const o = t * 9;
    const k: Triangle = [place(tr[o], tr[o + 1], tr[o + 2]), place(tr[o + 3], tr[o + 4], tr[o + 5]), place(tr[o + 6], tr[o + 7], tr[o + 8])];
    if (k[0] !== k[1] && k[1] !== k[2] && k[0] !== k[2]) out.push(k);
  }
  return out;
}

// Triangles of a part (nine numbers each) by their corners, squashed ones left out.
export function corners(tr: Float32Array): Triangle[] {
  return triangles(tr, Array.from({ length: tr.length / 9 }, (_, i) => i));
}

// Shells back as triangles for a part: nine numbers each.
export function numbersOf(shells: Triangle[][]): Float32Array {
  const out = new Float32Array(shells.reduce((n, s) => n + s.length, 0) * 9);
  let at = 0;
  for (const shell of shells) {
    for (const t of shell) {
      for (const k of t) {
        out.set(xyz(k), at);
        at += 3;
      }
    }
  }
  return out;
}

// Each edge of a list, and the triangles on it.
function edgesOf(list: Triangle[]): Map<string, number[]> {
  const on = new Map<string, number[]>();
  list.forEach((t, i) => {
    for (let e = 0; e < 3; e++) {
      const key = edgeKey(t[e], t[(e + 1) % 3]);
      const faces = on.get(key);
      if (faces) faces.push(i);
      else on.set(key, [i]);
    }
  });
  return on;
}

// Closed: every edge on exactly two faces. An edge on anything else is what a slicer reports.
export function closed(shell: Triangle[]): boolean {
  for (const faces of edgesOf(shell).values()) if (faces.length !== 2) return false;
  return true;
}

// The edges one face is on: where a shell is open.
export function looseEdges(shell: Triangle[]): number {
  let n = 0;
  for (const faces of edgesOf(shell).values()) if (faces.length === 1) n++;
  return n;
}

// A list's triangles grouped into shells: triangles joined through an edge exactly two of them
// share. An edge with more (two faces in one plane, doubled) or with one joins nothing.
export function shellsOf(list: Triangle[]): Triangle[][] {
  const parent = list.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  for (const faces of edgesOf(list).values()) if (faces.length === 2) parent[root(faces[0])] = root(faces[1]);
  const shells = new Map<number, Triangle[]>();
  list.forEach((_, i) => {
    const r = root(i);
    const shell = shells.get(r);
    if (shell) shell.push(list[i]);
    else shells.set(r, [list[i]]);
  });
  return [...shells.values()];
}

// A list without the triangles lying exactly over another (the same three corners). Wound alike,
// one stays. Wound opposite ways, both go: that is a wall between two bodies, each closed with
// its own copy of it, and it is inside the two united.
export function onceEach(list: Triangle[]): Triangle[] {
  const groups = new Map<string, Triangle[]>();
  for (const t of list) {
    const k = [...t].sort().join('|');
    const g = groups.get(k);
    if (g) g.push(t);
    else groups.set(k, [t]);
  }
  const out: Triangle[] = [];
  for (const g of groups.values()) {
    // Whether another goes round the same way as the first.
    const alike = g.filter((t) => (g[0][0] === t[0] && g[0][1] === t[1]) || (g[0][0] === t[1] && g[0][1] === t[2]) || (g[0][0] === t[2] && g[0][1] === t[0]));
    const opposed = g.length - alike.length;
    if (alike.length === opposed) continue;
    out.push(alike.length > opposed ? alike[0] : g.find((t) => !alike.includes(t))!);
  }
  return out;
}

// Whether a face goes over an edge from `a` to `b`.
const goes = (t: Triangle, a: string, b: string) => (t[0] === a && t[1] === b) || (t[1] === a && t[2] === b) || (t[2] === a && t[0] === b);

// Wound one way throughout: two faces over an edge exactly two faces are on go over it in
// opposite ways (a flood from the first face; other edges carry nothing over).
export function wound(list: Triangle[]): Triangle[] {
  const on = edgesOf(list);
  const turned = list.map(() => false);
  const seen = list.map(() => false);
  for (let s = 0; s < list.length; s++) {
    for (let queue = [s]; queue.length; ) {
      const i = queue.pop()!;
      if (seen[i]) continue;
      seen[i] = true;
      for (let e = 0; e < 3; e++) {
        const [a, b] = [list[i][e], list[i][(e + 1) % 3]];
        const faces = on.get(edgeKey(a, b))!;
        if (faces.length !== 2) continue;
        const j = faces[0] === i ? faces[1] : faces[0];
        if (seen[j]) continue;
        turned[j] = turned[i] !== goes(list[j], a, b);
        queue.push(j);
      }
    }
  }
  return list.map((t, i) => (turned[i] ? [t[0], t[2], t[1]] : t));
}

// A list's volume in cubic millimeters, signed: what it encloses, positive wound outward, for a
// closed shell. (Taken from the list's first corner, so that a sheet far out comes out flat.)
export function volume(list: Triangle[]): number {
  if (!list.length) return 0;
  const o = xyz(list[0][0]);
  const less = (k: string): XYZ => {
    const p = xyz(k);
    return [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
  };
  let v = 0;
  for (const t of list) {
    const [p, q, r] = t.map(less) as [XYZ, XYZ, XYZ];
    v += p[0] * (q[1] * r[2] - q[2] * r[1]) - p[1] * (q[0] * r[2] - q[2] * r[0]) + p[2] * (q[0] * r[1] - q[1] * r[0]);
  }
  return v / 6;
}

// A list's surface, both sides counted (square millimeters).
function area(list: Triangle[]): number {
  let a = 0;
  for (const t of list) {
    const [p, q, r] = t.map(xyz) as [XYZ, XYZ, XYZ];
    const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    const v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
    a += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
  }
  return a;
}

// Whether a closed shell encloses anything: more than a sheet would.
export function solidVolume(shell: Triangle[]): number {
  const v = Math.abs(volume(shell));
  // (Two triangles at least, so the surface is never nothing.)
  return v >= LEAST_VOLUME && v >= (area(shell) / 2) * LEAST_THICKNESS ? v : 0;
}

// Wound outward: one way throughout, and the way round that encloses. (A shell that isn't
// closed has no volume to go by, and comes back wound one way.)
export function outward(list: Triangle[]): Triangle[] {
  const one = wound(list);
  return volume(one) < 0 ? one.map(([a, b, c]) => [a, c, b]) : one;
}

// An edge shorter than this (millimeters) that more than two faces are on has its ends made one.
const HAIRLINE = 0.01;
// A closed shell with less volume than this (cubic millimeters), or that is thinner than this
// (its volume over half its surface, in millimeters), is a sheet: walls closed onto
// themselves with nothing between, too thin for anything to tell one side from the other, let
// alone print.
const LEAST_VOLUME = 1e-3;
const LEAST_THICKNESS = 1e-3;

// Edges more than two faces are on and shorter than a hairline collapsed: their ends become one
// place, and the faces that squashes are gone. A roof's ridge ends in two points a few
// thousandths of a millimeter apart in the official data; four sliver faces stand on the edge
// between them, and united they come out as a doubled fin. As long as there are such edges.
export function collapse(list: Triangle[]): Triangle[] {
  for (let round = 0; round < 8; round++) {
    const parent = new Map<string, string>();
    const find = (k: string): string => {
      while (parent.has(k) && parent.get(k) !== k) k = parent.get(k)!;
      return k;
    };
    let any = false;
    for (const [key, faces] of edgesOf(list)) {
      if (faces.length <= 2) continue;
      const bar = key.indexOf('|');
      const [a, b] = [key.slice(0, bar), key.slice(bar + 1)];
      const [p, q] = [xyz(a), xyz(b)];
      if (Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > HAIRLINE) continue;
      const [ra, rb] = [find(a), find(b)];
      if (ra === rb) continue;
      parent.set(ra, rb);
      any = true;
    }
    if (!any) return list;
    list = onceEach(
      list
        .map((t) => t.map(find) as Triangle)
        .filter((t) => t[0] !== t[1] && t[1] !== t[2] && t[0] !== t[2]),
    );
  }
  return list;
}

// A shell's open rims closed with flat triangles, or null where a rim can't be: one that forks
// (a corner two open edges leave), or that crosses itself.
export function closedUp(shell: Triangle[]): Triangle[] | null {
  const forward = new Set<string>();
  for (const t of shell) for (let e = 0; e < 3; e++) forward.add(t[e] + '>' + t[(e + 1) % 3]);
  // An open edge, by where it starts and where it goes.
  const next = new Map<string, string>();
  let open = false;
  for (const t of shell) {
    for (let e = 0; e < 3; e++) {
      const [a, b] = [t[e], t[(e + 1) % 3]];
      if (forward.has(b + '>' + a)) continue;
      open = true;
      if (next.has(a)) return null;
      next.set(a, b);
    }
  }
  if (!open) return shell;
  if (new Set(next.values()).size !== next.size) return null;
  const out = [...shell];
  const done = new Set<string>();
  for (const [start] of next) {
    if (done.has(start)) continue;
    const loop: string[] = [];
    for (let v = start; !done.has(v); v = next.get(v)!) {
      done.add(v);
      loop.push(v);
    }
    // Round the rim the other way: the patch's edges go opposite to the shell's open ones.
    const patch = ears([...loop].reverse());
    if (!patch) return null;
    out.push(...patch);
  }
  return out;
}

// A rim (its corners in order) as flat triangles filling it, or null when it can't be: no area
// as projected, or crossing itself. Corners lying straight along the rim come out for the
// cutting and go back in over the edge they lie on, where the shell's faces end.
function ears(loop: string[]): Triangle[] | null {
  const n = loop.length;
  if (n < 3) return null;
  const p = loop.map(xyz);
  // Newell's normal of the rim: the axis it is largest along is the one left out.
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < n; i++) {
    const [a, b] = [p[i], p[(i + 1) % n]];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const [u, v] = Math.abs(nx) >= Math.abs(ny) && Math.abs(nx) >= Math.abs(nz) ? [1, 2] : Math.abs(ny) >= Math.abs(nz) ? [0, 2] : [0, 1];
  const pts = p.map((q) => [q[u], q[v]]);
  const cross = (a: number[], b: number[], c: number[]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  let area = 0;
  for (let i = 0; i < n; i++) {
    const [a, b] = [pts[i], pts[(i + 1) % n]];
    area += a[0] * b[1] - b[0] * a[1];
  }
  if (!(Math.abs(area) > 1e-18)) return null;
  const ccw = area > 0;
  const ring: number[] = [];
  const straight = new Set<number>();
  for (let i = 0; i < n; i++) {
    const [a, b, c] = [pts[(i + n - 1) % n], pts[i], pts[(i + 1) % n]];
    if (Math.abs(cross(a, b, c)) <= 1e-14 * (Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - b[0], c[1] - b[1]) + 1e-30)) straight.add(i);
    else ring.push(i);
  }
  if (ring.length < 3) return null;
  const inside = (pt: number[], a: number[], b: number[], c: number[]) => {
    const s = [cross(a, b, pt), cross(b, c, pt), cross(c, a, pt)];
    return ccw ? s.every((x) => x > 1e-14) : s.every((x) => x < -1e-14);
  };
  const cut: number[][] = [];
  for (let guard = 0; ring.length > 3; guard++) {
    if (guard > 4 * n) return null;
    let any = false;
    for (let i = 0; i < ring.length; i++) {
      const [i0, i1, i2] = [ring[(i + ring.length - 1) % ring.length], ring[i], ring[(i + 1) % ring.length]];
      const [a, b, c] = [pts[i0], pts[i1], pts[i2]];
      // A corner turned outward, with no other corner of the rim inside it.
      const cr = cross(a, b, c);
      if (ccw ? cr <= 1e-14 : cr >= -1e-14) continue;
      if (ring.some((j) => j !== i0 && j !== i1 && j !== i2 && inside(pts[j], a, b, c))) continue;
      cut.push([i0, i1, i2]);
      ring.splice(i, 1);
      any = true;
      break;
    }
    if (!any) return null;
  }
  cut.push([ring[0], ring[1], ring[2]]);
  // On each of an ear's sides, the corners left on the rim that lie straight between its ends.
  // The ear is cut along them (fanning from the corner opposite), as the shell's faces end there.
  const onSide = (a: number, b: number) => {
    const [x, y] = [pts[a], pts[b]];
    const d = [y[0] - x[0], y[1] - x[1]];
    const len = d[0] * d[0] + d[1] * d[1];
    return [...straight]
      .filter((i) => {
        const t = ((pts[i][0] - x[0]) * d[0] + (pts[i][1] - x[1]) * d[1]) / len;
        return t > 1e-9 && t < 1 - 1e-9 && Math.hypot(pts[i][0] - x[0] - t * d[0], pts[i][1] - x[1] - t * d[1]) <= 1e-6;
      })
      .sort((q, r) => (pts[q][0] - x[0]) * d[0] + (pts[q][1] - x[1]) * d[1] - ((pts[r][0] - x[0]) * d[0] + (pts[r][1] - x[1]) * d[1]));
  };
  const out: Triangle[] = [];
  for (const [x, y, z] of cut) {
    // The ear's triangle over each side is the last one so far, turned here so that the side is its closing edge.
    const tris: number[][] = [[x, y, z]];
    for (const [w, s0, s1] of [[z, x, y], [x, y, z], [y, z, x]]) {
      const chain = [s0, ...onSide(s0, s1), s1];
      if (chain.length === 2) continue;
      tris.pop();
      for (let k = 0; k + 1 < chain.length; k++) tris.push([w, chain[k], chain[k + 1]]);
    }
    for (const [a, b, c] of tris) out.push([loop[a], loop[b], loop[c]]);
  }
  return out;
}

// Whether a shell lies in one plane, either way round (a wall, a scrap of one; one corner a
// hundredth of a millimeter out still counts): it has no volume to print, nor to tell of.
function flat(shell: Triangle[]): boolean {
  let first: number[] | null = null;
  for (const t of shell) {
    const [p, q, r] = t.map(xyz) as [XYZ, XYZ, XYZ];
    const n = [(q[1] - p[1]) * (r[2] - p[2]) - (q[2] - p[2]) * (r[1] - p[1]), (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]), (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])];
    const len = Math.hypot(...n);
    if (!(len > 0)) continue;
    if (!first) first = [n[0] / len, n[1] / len, n[2] / len];
    // Within a degree of the first face's plane.
    else if (Math.abs(n[0] * first[0] + n[1] * first[1] + n[2] * first[2]) / len < 0.99985) return false;
  }
  return true;
}

// How far (millimeters) a part is moved into itself where it touched another along an edge.
const PART = 0.01;

// A closed shell with edges four faces are on, parted there: two parts of the object touch
// along such an edge (a dormer's roof on the main roof, a doubled fin on a ridge), and each
// keeps its own copy of the edge, one part's moved a hundredth of a millimeter into itself, so
// that they no longer touch. The four faces are paired by the corners of the edge: faces
// joined there through another edge belong to one part. Null where they can't be paired, or
// where the shell doesn't come out closed.
export function parted(given: Triangle[]): Triangle[] | null {
  let shell = given;
  for (let round = 0; round < 64; round++) {
    // The first edge four faces are on.
    const on = edgesOf(shell);
    const edge = [...on].find(([, faces]) => faces.length === 4);
    if (!edge) return shell;
    const [u, v] = edge[0].split('|') as [string, string];
    const faces = edge[1];
    const atU = sectors(shell, u, v);
    const atV = sectors(shell, v, u);
    // Two pairs, the same both ends of the edge.
    const pairOf = (f: number) => faces.filter((g) => g !== f && atU.get(g) === atU.get(f));
    const first = pairOf(faces[0]);
    if (first.length !== 1 || pairOf(faces[1]).length !== 1 || pairOf(faces[2]).length !== 1 || pairOf(faces[3]).length !== 1) return null;
    const [a, b] = [faces[0], first[0]];
    if (atV.get(a) !== atV.get(b)) return null;
    const others = faces.filter((f) => f !== a && f !== b);
    if (atV.get(others[0]) !== atV.get(others[1])) return null;
    // The part `a` and `b` are the corner of moves into itself: along the sum of the ways
    // from the edge into each of the two faces.
    const [pu, pv] = [xyz(u), xyz(v)];
    const along = [pv[0] - pu[0], pv[1] - pu[1], pv[2] - pu[2]];
    const len = Math.hypot(...along);
    let d = [0, 0, 0];
    for (const f of [a, b]) {
      const w = shell[f].find((k) => k !== u && k !== v)!;
      const q = xyz(w);
      const into = [0, 1, 2].map((k) => q[k] - pu[k] - ((along[0] * (q[0] - pu[0]) + along[1] * (q[1] - pu[1]) + along[2] * (q[2] - pu[2])) / (len * len)) * along[k]);
      const il = Math.hypot(...into);
      if (il > 0) d = d.map((x, k) => x + into[k] / il);
    }
    const dl = Math.hypot(...d);
    if (!(dl > 1e-9)) return null;
    const move = (k: string): string => {
      const q = xyz(k);
      return place(q[0] + (PART * d[0]) / dl, q[1] + (PART * d[1]) / dl, q[2] + (PART * d[2]) / dl);
    };
    const [u2, v2] = [move(u), move(v)];
    shell = shell.map((t, i) => {
      let out: Triangle = t;
      if (atU.get(i) === atU.get(a) && t.includes(u)) out = out.map((k) => (k === u ? u2 : k)) as Triangle;
      if (atV.get(i) === atV.get(a) && out.includes(v)) out = out.map((k) => (k === v ? v2 : k)) as Triangle;
      return out;
    });
  }
  return null;
}

// A corner's faces grouped by which side of the corner they lie on: two of them are one sector
// when joined there through another edge (all but `skip`, the other end of the edge being
// parted). Maps each triangle of `shell` to its sector's number (its own if not on the corner).
function sectors(shell: Triangle[], corner: string, skip: string): Map<number, number> {
  const on = shell.map((t, i) => (t.includes(corner) ? i : -1)).filter((i) => i >= 0);
  const parent = new Map<number, number>();
  const root = (i: number): number => (parent.get(i) === i ? i : (parent.set(i, root(parent.get(i)!)), parent.get(i)!));
  for (const i of on) parent.set(i, i);
  for (const i of on) {
    for (const j of on) {
      if (j <= i) continue;
      const shared = shell[i].find((k) => k !== corner && k !== skip && shell[j].includes(k));
      if (shared) {
        const [a, b] = [root(i), root(j)];
        if (a !== b) parent.set(a, b);
      }
    }
  }
  return new Map(shell.map((_, i) => [i, on.includes(i) ? root(i) : -1 - i]));
}

// A shell's flat triangles (three corners on one line, a few microns long — the hairline
// merges and the parting moves leave them behind) made to go away: the corner between the
// other two moves onto the nearer of them, everywhere it stands in the shell, so the faces
// that met it there take the edge between them and the shell stays closed. All of a round's
// moves are collected first, corners strung along a line folding to their far end in one go;
// rounds end when no flat triangle is left.
export function flatten(shell: Triangle[]): Triangle[] {
  let list = shell;
  const cross2 = (t: Triangle): number => {
    const [p, q, r] = t.map(xyz) as [XYZ, XYZ, XYZ];
    const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    const v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
    const w = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    return w[0] * w[0] + w[1] * w[1] + w[2] * w[2];
  };
  for (let round = 0; round < 8; round++) {
    const parent = new Map<string, string>();
    const find = (k: string): string => {
      while (parent.has(k) && parent.get(k) !== k) k = parent.get(k)!;
      return k;
    };
    let any = false;
    for (const t of list) {
      // Flat to the same bound the file's grid makes worthwhile: under half a micron of
      // area. (Twice the area is the cross's length, so the bound on its square is 1e-12.)
      if (cross2(t) > 1e-12 || t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) continue;
      const len2 = (a: string, b: string) => { const [x, y] = [xyz(a), xyz(b)]; return (x[0] - y[0]) ** 2 + (x[1] - y[1]) ** 2 + (x[2] - y[2]) ** 2; };
      // The corner whose sum of distances to the other two is least is the one between them;
      // it goes to the nearer of them. One already folded folds the other way no further.
      const reach = [len2(t[0], t[1]) + len2(t[0], t[2]), len2(t[1], t[0]) + len2(t[1], t[2]), len2(t[2], t[0]) + len2(t[2], t[1])];
      const mid = reach.indexOf(Math.min(...reach));
      const ends = [0, 1, 2].filter((k) => k !== mid);
      const to = find(len2(t[mid], t[ends[0]]) <= len2(t[mid], t[ends[1]]) ? t[ends[0]] : t[ends[1]]);
      const from = find(t[mid]);
      if (from === to || (parent.has(from) && find(from) !== to)) continue;
      parent.set(from, to);
      any = true;
    }
    if (!any) return list;
    list = list.map((t) => t.map(find) as Triangle).filter((t) => t[0] !== t[1] && t[1] !== t[2] && t[0] !== t[2]);
  }
  return list;
}

// How near (millimeters) two corners of a closed shell must be to be made one: a fiftieth of
// a millimetre, as far as the objects are grown before their union, far under anything a
// nozzle draws. The outlines the data brings carry tips cut a few thousandths wide with a
// barb a fraction of a micron deep (the tidying works in grid pixels); laid over sloping
// ground, the barb makes a face of the top cross the wall by as much, and a slicer's repair
// counts that a self-intersection. An edge this short that more than two faces are on is
// `collapse`'s, before the shells are told apart.
const WELD = 0.02;

// A closed shell with its edges shorter than WELD welded, one edge at a time: the end with
// more faces on it keeps its place, the other moves onto it, the faces that squashes go.
// Only where the two ends have no other corner in common beyond the two across the edge, so
// every edge stays on two faces and the shell closed. Round for round, a welded edge making
// new short ones; eight rounds at most.
export function welded(shell: Triangle[]): Triangle[] {
  let list = shell.slice();
  for (let round = 0; round < 8; round++) {
    // Each corner's faces.
    const on = new Map<string, Set<number>>();
    list.forEach((t, i) => t.forEach((k) => { const s = on.get(k); if (s) s.add(i); else on.set(k, new Set([i])); }));
    // The short edges, each once, shortest first.
    const short: { a: string; b: string; d: number }[] = [];
    list.forEach((t) => {
      for (let e = 0; e < 3; e++) {
        const [a, b] = [t[e], t[(e + 1) % 3]];
        if (a >= b) continue;
        const [p, q] = [xyz(a), xyz(b)];
        const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        if (d < WELD) short.push({ a, b, d });
      }
    });
    if (!short.length) return list;
    short.sort((x, y) => x.d - y.d);
    // The corners a corner is joined to over an edge.
    const joined = (v: string): Set<string> => {
      const out = new Set<string>();
      for (const i of on.get(v)!) for (const k of list[i]) if (k !== v) out.add(k);
      return out;
    };
    let any = false;
    for (const { a, b } of short) {
      const fa = on.get(a), fb = on.get(b);
      if (!fa || !fb) continue;
      const both = [...fa].filter((i) => fb.has(i));
      if (both.length !== 2) continue;
      const across = new Set(both.flatMap((i) => list[i]).filter((k) => k !== a && k !== b));
      const na = joined(a), nb = joined(b);
      if (across.size !== 2 || [...na].filter((k) => nb.has(k)).length !== 2 || [...across].some((k) => !na.has(k) || !nb.has(k))) continue;
      const [keep, gone] = fa.size >= fb.size ? [a, b] : [b, a];
      for (const i of [...on.get(gone)!]) {
        const old = list[i];
        const t = old.map((k) => (k === gone ? keep : k)) as Triangle;
        list[i] = t;
        if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) {
          // Squashed flat: gone at the end of the round, and off its corners now.
          for (const k of new Set(old)) on.get(k)!.delete(i);
        } else {
          on.get(keep)!.add(i);
        }
      }
      on.delete(gone);
      any = true;
    }
    if (!any) return list;
    list = list.filter((t) => t[0] !== t[1] && t[1] !== t[2] && t[0] !== t[2]);
  }
  return list;
}

// What `mend` came to.
export interface Mended {
  // Solids, wound outward: each shell closed, every edge on two faces but for those more than
  // two faces are on (which the union is left to settle).
  solids: Triangle[][];
  // Shells that couldn't be made into one, as they were. Flat scraps and sheets are not among
  // them: nothing to print, nothing to tell of.
  left: Triangle[][];
}

// A list's triangles mended into solids, shell by shell. First the triangles lying exactly over
// another go, and hairline edges more than two faces are on collapse. Then each shell, wound one
// way. Open, its rims are closed with flat triangles (a shell that closes onto itself is a
// sheet, and gone). Closed, it is a solid. What can't be made one is left as it was.
export function mend(list: Triangle[]): Mended {
  const solids: Triangle[][] = [];
  const left: Triangle[][] = [];
  for (const given of shellsOf(collapse(onceEach(list)))) {
    const shell = wound(given);
    if ([...edgesOf(shell).values()].some((faces) => faces.length > 2)) {
      // An edge more than two faces are on. Open as well, it is left as it was (two walls lying
      // nearly over each other, say); closed otherwise, it is two parts of the object touching
      // along an edge, as the data has them, and goes in as it is for the union to settle.
      if (looseEdges(shell)) {
        if (!flat(shell)) left.push(given);
        continue;
      }
      // Closed otherwise: parted where the parts touch, if that goes; then each part is a
      // solid of its own. A doubled fin comes off as a sheet, and is gone.
      const split = parted(shell);
      if (split && closed(split)) {
        for (const piece of shellsOf(split)) if (solidVolume(piece)) solids.push(outward(piece));
        continue;
      }
      // (Not to be parted: it goes in as it is, for the union to settle.)
      if (solidVolume(shell)) solids.push(outward(shell));
      continue;
    }
    const pieces = shellsOf(closeUp(shell));
    let any = false;
    for (const piece of pieces) {
      if (!closed(piece) || !solidVolume(piece)) continue;
      solids.push(outward(piece));
      any = true;
    }
    if (any) continue;
    // Nothing made of it: a sheet (closed, with no volume to speak of) is gone without a word;
    // an open shell that can't be closed is left.
    if (flat(shell) || pieces.some((piece) => closed(piece))) continue;
    left.push(given);
  }
  return { solids, left };
}

// A shell with its open rims closed, or nothing where a rim can't be followed: one that forks
// (a corner two open edges leave), or that crosses itself. A shell closed onto itself (the
// patch is the sheet the other way round) comes back as nothing.
function closeUp(shell: Triangle[]): Triangle[] {
  const shut = closedUp(shell);
  return shut ? onceEach(shut) : [];
}
