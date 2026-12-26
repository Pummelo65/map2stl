// The model's overlapping solids united into one watertight solid (per part for a 3MF, so the
// colors stay apart), with manifold-3d (WebAssembly, loaded on the first export). Slicers
// merge overlaps themselves; CAD tools, mesh checkers and print services want this. A solid
// manifold-3d won't take (not closed, say) is kept as it was.

import { TERRAIN, type PrintModel, type PrintPart } from './export';

export interface MergeResult {
  model: PrintModel;
  // Solids left as they were.
  skipped: number;
}

export type Wasm = Awaited<ReturnType<typeof import('manifold-3d/manifold').default>>;
let loading: Promise<Wasm> | null = null;

// manifold-3d, loaded once (the print's ground layers use its 2D geometry too).
export function loadManifold(): Promise<Wasm> {
  loading ??= (async () => {
    const [{ default: Module }, { default: wasmUrl }] = await Promise.all([import('manifold-3d/manifold'), import('manifold-3d/manifold.wasm?url')]);
    const wasm = await Module({ locateFile: () => wasmUrl });
    wasm.setup();
    return wasm;
  })();
  return loading;
}

// `whole`: everything into one solid (STL); otherwise each part on its own (3MF).
// `progress` hears how far along it is, 0 to 1.
export async function mergeModel(model: PrintModel, whole: boolean, progress: (fraction: number) => void = () => {}): Promise<MergeResult> {
  const wasm = await loadManifold();
  const { Manifold } = wasm;
  let skipped = 0;
  let grown = 0;
  const manifolds = (part: PrintPart) => {
    const r = partSolids(wasm, part);
    skipped += r.skipped;
    // The ground stays as it is: everything else standing in or on it is grown a hair, no
    // two by quite the same (GROW). Objects that only touch (two houses on a shared wall, a
    // roof part on its building, two boxes of one official model) then overlap a little
    // instead of lying face to face in one plane, which is the one case the union now and
    // then leaves doubled: an edge four faces share, a non-manifold edge to a slicer.
    if (part.name !== TERRAIN) {
      // Scaled about its own bounding box's middle.
      r.ok = r.ok.map((m) => {
        const b = m.boundingBox();
        const c: [number, number, number] = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
        const k = 1 + GROW * (1 + (grown++ % GROW_STEPS) / GROW_STEPS);
        const moved = m.translate([-c[0], -c[1], -c[2]]);
        const scaled = moved.scale([k, k, k]);
        const s = scaled.translate(c);
        m.delete();
        moved.delete();
        scaled.delete();
        return s;
      });
    }
    return r;
  };

  const toPart = (base: PrintPart, ok: InstanceType<typeof Manifold>[], leftovers: { part: PrintPart; tris: number[] }[]): PrintPart => {
    const chunks: Float32Array[] = [];
    const solidChunks: number[] = [];
    let solid = 0;
    if (ok.length) {
      const united = Manifold.union(ok);
      const mesh = united.getMesh();
      const p = mesh.vertProperties;
      const n = mesh.numProp;
      const tri = mesh.triVerts;
      // Two corners at the same place.
      const squashed = (t: number) => same(p, n, tri[t], tri[t + 1]) || same(p, n, tri[t + 1], tri[t + 2]) || same(p, n, tri[t], tri[t + 2]);
      // Triangles the union squashed to a line or a point (two corners rounding to the same
      // place) are left out: kept, the edge under them is one four faces share.
      let count = 0;
      for (let t = 0; t < tri.length; t += 3) if (!squashed(t)) count++;
      const out = new Float32Array(count * 9);
      let at = 0;
      for (let t = 0; t < tri.length; t += 3) {
        if (squashed(t)) continue;
        for (const v of [tri[t], tri[t + 1], tri[t + 2]]) {
          out.set([p[v * n], p[v * n + 1], p[v * n + 2]], at);
          at += 3;
        }
      }
      chunks.push(out);
      for (let t = 0; t < count; t++) solidChunks.push(solid);
      solid++;
      united.delete();
      for (const m of ok) m.delete();
    }
    // What couldn't be merged goes in unchanged, each solid still on its own.
    for (const { part, tris } of leftovers) {
      const out = new Float32Array(tris.length * 9);
      const ids = new Map<number, number>();
      tris.forEach((t, i) => {
        out.set(part.triangles.subarray(t * 9, t * 9 + 9), i * 9);
        const s = part.solids[t];
        if (!ids.has(s)) ids.set(s, solid + ids.size);
        solidChunks.push(ids.get(s)!);
      });
      solid += ids.size;
      chunks.push(out);
    }
    const triangles = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
    let o = 0;
    for (const c of chunks) {
      triangles.set(c, o);
      o += c.length;
    }
    const solids = Uint32Array.from(solidChunks);
    return { name: base.name, color: base.color, triangles, solids, objects: solids };
  };

  // Progress by triangles done: the work grows with them.
  const total = model.parts.reduce((n, p) => n + p.solids.length, 0) || 1;
  let done = 0;
  const step = (part: PrintPart, share: number) => {
    done += part.solids.length;
    progress((done / total) * share);
  };
  let parts: PrintPart[];
  if (whole) {
    // Reading the solids is about half the work, uniting them all at once the other half.
    const all = model.parts.map((part) => {
      const r = { part, ...manifolds(part) };
      step(part, 0.5);
      return r;
    });
    const merged = toPart(
      model.parts[0],
      all.flatMap((a) => a.ok),
      all.map((a) => ({ part: a.part, tris: a.left })),
    );
    parts = [{ ...merged, name: 'Model' }];
  } else {
    parts = model.parts.map((part) => {
      const { ok, left } = manifolds(part);
      const merged = toPart(part, ok, [{ part, tris: left }]);
      step(part, 1);
      return merged;
    });
  }
  return {
    model: { ...model, parts, triangleCount: parts.reduce((n, p) => n + p.triangles.length / 9, 0) },
    skipped,
  };
}

// How much each object is grown before the union, and in how many steps from one object to
// the next: a wall 5 mm from an object's middle moves by a thousandth of a millimetre at
// most, far under anything printable and well over the union's precision.
const GROW = 2e-4;
const GROW_STEPS = 64;

// A part's solids as manifolds, each from its own triangles (points shared by exact
// position), one for every shell of a solid that is closed by itself. Where more than two
// faces meet on an edge, the faces part. A solid with a shell manifold-3d won't take (not
// closed, say) gets a second try as a whole: triangles lying exactly over another go (one
// wound like the first; a pair wound opposite ways, the wall between two bodies that each
// carry their own copy of it, both), and what is closed then is wound one way throughout,
// outward. Two neighbouring official buildings given to one object come like that: parted
// by their shared wall's edges, neither body is closed, and kept as they were the wall was
// an edge four faces share. The try counts only if every shell of the solid is a solid
// then; else the shells that weren't closed are left as they were.
// `left`: the triangles of those manifold-3d won't take.
export function partSolids(wasm: Wasm, part: PrintPart): { ok: InstanceType<Wasm['Manifold']>[]; left: number[]; skipped: number } {
  const tr = part.triangles;
  let skipped = 0;
  const bySolid = new Map<number, number[]>();
  for (let t = 0; t < part.solids.length; t++) {
    let list = bySolid.get(part.solids[t]);
    if (!list) bySolid.set(part.solids[t], (list = []));
    list.push(t);
  }
  const ok: InstanceType<Wasm['Manifold']>[] = [];
  const left: number[] = [];
  for (const tris of bySolid.values()) {
    // Triangles squashed flat (two corners the same) are left out.
    const whole = tris.filter((t) => !flat(tr, t));
    // Shell by shell: what is closed by itself goes in, the rest is left as it was.
    const first = take(wasm, tr, whole, false) ?? { ok: [], left: whole };
    ok.push(...first.ok);
    if (!first.left.length) continue;
    const second = take(wasm, tr, whole, true);
    if (second) ok.push(...second.ok);
    else {
      skipped += shellsOf(tr, first.left).length;
      // Without the triangles lying exactly over another: doubled walls are edges four faces share.
      left.push(...onceEach(tr, first.left));
    }
  }
  return { ok, left, skipped };
}

// A solid's triangles as manifolds, one per closed shell, the rest in `left`; with `repair`,
// all of them or none (null), see partSolids. Every shell goes in wound outward:
// manifold-3d takes one wound the other way without a word, and in a union it takes away
// instead of adding.
function take(wasm: Wasm, tr: Float32Array, list: number[], repair: boolean): { ok: InstanceType<Wasm['Manifold']>[]; left: number[] } | null {
  const { Manifold, Mesh } = wasm;
  const out: InstanceType<Wasm['Manifold']>[] = [];
  const left: number[] = [];
  for (const shell of shellsOf(tr, repair ? onceEach(tr, list) : list)) {
    const wound = outward(tr, shell);
    // Each triangle with its own three points: manifold-3d's merge() joins the ones in the
    // same place (quicker than sharing them here).
    const verts = new Float32Array(wound.length * 9);
    wound.forEach(([t, turned], i) => {
      const o = t * 9;
      if (turned) verts.set([tr[o], tr[o + 1], tr[o + 2], tr[o + 6], tr[o + 7], tr[o + 8], tr[o + 3], tr[o + 4], tr[o + 5]], i * 9);
      else verts.set(tr.subarray(o, o + 9), i * 9);
    });
    try {
      const mesh = new Mesh({ numProp: 3, vertProperties: verts, triVerts: Uint32Array.from({ length: wound.length * 3 }, (_, i) => i) });
      mesh.merge();
      const m = new Manifold(mesh);
      if (m.status() === 'NoError' && !m.isEmpty()) {
        out.push(m);
        continue;
      }
      m.delete();
      throw new Error('not manifold');
    } catch {
      if (repair) {
        for (const m of out) m.delete();
        return null;
      }
      left.push(...shell);
    }
  }
  return { ok: out, left };
}

// A triangle squashed flat: two of its corners the same.
function flat(tr: Float32Array, t: number): boolean {
  const o = t * 9;
  const same = (i: number, j: number) => tr[o + i] === tr[o + j] && tr[o + i + 1] === tr[o + j + 1] && tr[o + i + 2] === tr[o + j + 2];
  return same(0, 3) || same(3, 6) || same(0, 6);
}

// A triangle's corners, each by its place.
function corners(tr: Float32Array, t: number): [string, string, string] {
  const o = t * 9;
  return [0, 3, 6].map((c) => `${tr[o + c]},${tr[o + c + 1]},${tr[o + c + 2]}`) as [string, string, string];
}

// A solid's triangles without those lying exactly over another (the same three corners).
// Wound alike, one stays. Wound opposite ways, both go: that is a wall between two bodies,
// each closed with its own copy of it, and it is inside the two united.
function onceEach(tr: Float32Array, list: number[]): number[] {
  const groups = new Map<string, number[]>();
  for (const t of list) {
    const k = corners(tr, t).slice().sort().join('|');
    const g = groups.get(k);
    if (g) g.push(t);
    else groups.set(k, [t]);
  }
  const out: number[] = [];
  for (const g of groups.values()) {
    // Whether another goes round the same way as the first.
    const like = (t: number) => {
      const [a, b] = [corners(tr, g[0]), corners(tr, t)];
      return (a[0] === b[0] && a[1] === b[1]) || (a[0] === b[1] && a[1] === b[2]) || (a[0] === b[2] && a[1] === b[0]);
    };
    const alike = g.filter(like);
    const opposed = g.filter((t) => !like(t));
    if (alike.length === opposed.length) continue;
    out.push((alike.length > opposed.length ? alike : opposed)[0]);
  }
  return out;
}

// A shell's triangles wound one way throughout (two faces over an edge they share go over it
// in opposite directions), a closed one outward, by its volume coming out positive: [the
// triangle, whether it is turned round]. A shell that isn't closed has no volume to go by.
function outward(tr: Float32Array, shell: number[]): [number, boolean][] {
  const k = shell.map((t) => corners(tr, t));
  const on = new Map<string, number[]>();
  k.forEach((c, i) => {
    for (let e = 0; e < 3; e++) {
      const [a, b] = [c[e], c[(e + 1) % 3]];
      const key = a < b ? a + '|' + b : b + '|' + a;
      const list = on.get(key);
      if (list) list.push(i);
      else on.set(key, [i]);
    }
  });
  // Whether a triangle goes over an edge from `a` to `b`.
  const goes = (c: [string, string, string], a: string, b: string) => (c[0] === a && c[1] === b) || (c[1] === a && c[2] === b) || (c[2] === a && c[0] === b);
  const turned = shell.map(() => false);
  const seen = shell.map(() => false);
  for (let s = 0; s < shell.length; s++) {
    for (let queue = [s]; queue.length; ) {
      const i = queue.pop()!;
      if (seen[i]) continue;
      seen[i] = true;
      for (let e = 0; e < 3; e++) {
        const [a, b] = [k[i][e], k[i][(e + 1) % 3]];
        const list = on.get(a < b ? a + '|' + b : b + '|' + a)!;
        // An edge with one face on it bounds the shell; one with more than two is no join.
        if (list.length !== 2) continue;
        const j = list[0] === i ? list[1] : list[0];
        if (seen[j]) continue;
        turned[j] = turned[i] !== goes(k[j], a, b);
        queue.push(j);
      }
    }
  }
  const wind = shell.map((t, i): [number, boolean] => [t, turned[i]]);
  if ([...on.values()].some((list) => list.length !== 2)) return wind;
  let volume = 0;
  shell.forEach((t, i) => {
    const o = t * 9;
    const c = [0, 3, 6].map((x) => [tr[o + x], tr[o + x + 1], tr[o + x + 2]]);
    const [p, q, r] = turned[i] ? [c[0], c[2], c[1]] : c;
    volume += p[0] * (q[1] * r[2] - q[2] * r[1]) - p[1] * (q[0] * r[2] - q[2] * r[0]) + p[2] * (q[0] * r[1] - q[1] * r[0]);
  });
  return wind.map(([t, turn]) => [t, volume < 0 ? !turn : turn]);
}

// A solid's triangles (into `tr`) grouped into shells: triangles joined through an edge
// exactly two of them share. An edge with more (two faces in one plane, doubled) or none
// joins nothing.
function shellsOf(tr: Float32Array, list: number[]): number[][] {
  const k = list.map((t) => corners(tr, t));
  const on = new Map<string, number[]>();
  k.forEach((c, i) => {
    for (let e = 0; e < 3; e++) {
      const [a, b] = [c[e], c[(e + 1) % 3]];
      const key = a < b ? a + '|' + b : b + '|' + a;
      const faces = on.get(key);
      if (faces) faces.push(i);
      else on.set(key, [i]);
    }
  });
  const parent = k.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  for (const faces of on.values()) if (faces.length === 2) parent[root(faces[0])] = root(faces[1]);
  const shells = new Map<number, number[]>();
  k.forEach((_, i) => {
    const r = root(i);
    const shell = shells.get(r);
    if (shell) shell.push(list[i]);
    else shells.set(r, [list[i]]);
  });
  return [...shells.values()];
}

// Whether two vertices of a mesh are at the same place.
function same(p: Float32Array, n: number, a: number, b: number): boolean {
  for (let k = 0; k < 3; k++) if (p[a * n + k] !== p[b * n + k]) return false;
  return true;
}

