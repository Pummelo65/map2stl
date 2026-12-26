// The model's solids united into one watertight solid (per part for a 3MF, so the colors stay
// apart), with manifold-3d (WebAssembly, loaded on the first export). Slicers merge overlaps
// themselves; CAD tools, mesh checkers and print services want this. Only what is a closed
// solid wound outward goes in: shells.ts makes solids of what it can of each object's
// triangles, and what can't be made one is left out of the file, and counted (a slicer that
// doesn't repair models would trip over it).

import { TERRAIN, type PrintModel, type PrintPart } from './export';
import { corners, looseEdges, mend, numbersOf, triangles as keyed, type Triangle } from './shells';

export interface MergeResult {
  model: PrintModel;
  // Pieces that couldn't be made solid, and so are not in the file.
  leftOut: number;
  // Edges four faces are on that stay in the file: two parts of the model touching along an
  // edge exactly, where the union leaves them touching.
  pinched: number;
  // Solids in the file with nothing under them (only told for everything in one): they hover
  // above the ground, as the data has them, and a slicer wants to give them support.
  hovering: number;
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
  let leftOut = 0;
  let pinched = 0;
  let hovering = 0;
  let grown = 0;
  // A part's objects, each read into solids (shells.ts) and numbered for its share of GROW. The
  // ground stays as it is: everything else standing in or on it is grown a hair.
  const read = (part: PrintPart): Item[] => {
    const r = partSolids(wasm, part);
    leftOut += r.leftOut;
    return r.ok.map((solid) => ({ solid, ground: part.name === TERRAIN, n: grown++ }));
  };
  // The objects united, as a part. (Only everything in one has the ground under the rest, so
  // only there can a solid be seen to hover.)
  const toPart = (base: PrintPart, items: Item[], grounded: boolean): PrintPart => {
    const r = unite(wasm, items, grounded);
    leftOut += r.leftOut;
    pinched += r.pinched;
    if (grounded) hovering += r.hovering;
    const ids = new Uint32Array(r.triangles.length / 9);
    return { name: base.name, color: base.color, triangles: r.triangles, solids: ids, objects: ids };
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
      const r = { part, items: read(part) };
      step(part, 0.5);
      return r;
    });
    const merged = toPart(
      model.parts[0],
      all.flatMap((a) => a.items),
      true,
    );
    parts = [{ ...merged, name: 'Model' }];
  } else {
    parts = model.parts.map((part) => {
      const merged = toPart(part, read(part), false);
      step(part, 1);
      return merged;
    });
  }
  return {
    model: { ...model, parts, triangleCount: parts.reduce((n, p) => n + p.triangles.length / 9, 0) },
    leftOut,
    pinched,
    hovering,
  };
}

// How far (millimeters) each object's farthest corner is moved out before the union: a
// fiftieth of a millimeter, far under anything printable. Objects that only touch (two houses
// on a shared wall, a roof part on its building, two boxes of one official model) then overlap
// a little instead of lying face to face in one plane, or along one edge, which are the cases
// the union leaves touching: an edge four faces share, a non-manifold edge to a slicer.
const GROW = 0.02;
// How much more of GROW each object moves, by its number (sixteenths, in bit-reversed order):
// neighbours differ by a sixteenth at the least. Two objects must not move by nearly the same
// amount, or the faces they touch with still coincide as far as manifold-3d can tell: it
// tells places apart only down to about a millionth of the model's extent.
const SHARES = [1, 9, 5, 13, 3, 11, 7, 15, 2, 10, 6, 14, 4, 12, 8, 16];
// Uniting is tried again, the objects grown by other amounts, while parts of the result touch
// along an edge.
const TRIES = 3;

// What still counts as standing on the plate (millimeters above it).
const BASE = 0.01;

type Solid = InstanceType<Wasm['Manifold']>;
interface Item {
  solid: Solid;
  // The ground: grown by nothing.
  ground: boolean;
  n: number;
}

// An object scaled about its own bounding box's middle, so that its farthest corner moves out
// by GROW and a share of it more.
function grow(m: Solid, n: number): Solid {
  const b = m.boundingBox();
  const c: [number, number, number] = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  const reach = Math.hypot((b.max[0] - b.min[0]) / 2, (b.max[1] - b.min[1]) / 2, (b.max[2] - b.min[2]) / 2) || GROW;
  const k = 1 + (GROW * (1 + SHARES[n % SHARES.length] / SHARES.length)) / reach;
  const moved = m.translate([-c[0], -c[1], -c[2]]);
  const scaled = moved.scale([k, k, k]);
  const s = scaled.translate(c);
  moved.delete();
  scaled.delete();
  return s;
}

// The objects united, their triangles read back like any object's (shells.ts): a triangle the
// union squashed to a line or a point goes, and so does anything that isn't a closed solid,
// which counts as left out like a piece that never went in. What is left and open is dropped;
// what is left with no open edge is two parts of the model the union left touching along an
// edge, too good to throw away for a few edges: kept. Such edges are counted as pinched,
// parted or not. The best of TRIES tries comes back, the first with nothing dropped or
// pinched ending the tries.
// `hovering` (asked for with `grounded`): solids that don't reach the ground, the plate the
// model stands on, and aren't enclosed by one that does (a hollow left in the ground).
function unite(wasm: Wasm, items: Item[], grounded: boolean): { triangles: Float32Array; leftOut: number; pinched: number; hovering: number } {
  const { Manifold } = wasm;
  let best: { triangles: Float32Array; leftOut: number; pinched: number; hovering: number } = { triangles: new Float32Array(0), leftOut: 0, pinched: 0, hovering: 0 };
  if (!items.length) return best;
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const made: Solid[] = [];
    const grown = items.map((it) => {
      if (it.ground) return it.solid;
      const g = grow(it.solid, it.n + 5 * attempt);
      made.push(g);
      return g;
    });
    const united = Manifold.union(grown);
    const mesh = united.getMesh();
    const p = mesh.vertProperties;
    const n = mesh.numProp;
    const tri = mesh.triVerts;
    const out = new Float32Array(tri.length * 3);
    for (let i = 0; i < tri.length; i++) out.set([p[tri[i] * n], p[tri[i] * n + 1], p[tri[i] * n + 2]], i * 3);
    united.delete();
    for (const g of made) g.delete();
    const mended = mend(corners(out));
    const whole = mended.left.filter((shell) => !looseEdges(shell));
    const kept = [...mended.solids, ...whole];
    const standing = grounded ? kept.filter((shell) => shell.some((t) => t.some((k) => +k.split(',')[2] <= BASE))) : [];
    const r = {
      triangles: numbersOf(kept),
      leftOut: mended.left.length - whole.length,
      pinched: kept.reduce((n, shell) => n + crowdedEdges(shell), 0),
      hovering: kept.filter((shell) => !standing.includes(shell) && !standing.some((ground) => enclosed(shell, ground))).length,
    };
    if (attempt === 0 || r.leftOut + r.pinched < best.leftOut + best.pinched) best = r;
    if (!r.leftOut && !r.pinched) break;
  }
  for (const it of items) it.solid.delete();
  return best;
}

// Whether a solid lies wholly inside another: the solid angle the other's faces subtend from
// a corner of it comes to a full turn round.
function enclosed(shell: Triangle[], by: Triangle[]): boolean {
  const [px, py, pz] = shell[0][0].split(',').map(Number);
  let turn = 0;
  for (const t of by) {
    const [a, b, c] = t.map((k) => {
      const [x, y, z] = k.split(',').map(Number);
      return [x - px, y - py, z - pz];
    }) as [number[], number[], number[]];
    const dot = (u: number[], v: number[]) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const cross = (u: number[], v: number[]) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const [la, lb, lc] = [a, b, c].map((u) => Math.hypot(...u));
    turn += Math.atan2(dot(a, cross(b, c)), la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb);
  }
  return Math.abs(turn) > 2 * Math.PI;
}

// The edges of a list more than two faces are on.
function crowdedEdges(list: Triangle[]): number {
  const on = new Map<string, number>();
  for (const t of list) {
    for (let e = 0; e < 3; e++) {
      const [a, b] = [t[e], t[(e + 1) % 3]];
      const key = a < b ? a + '|' + b : b + '|' + a;
      on.set(key, (on.get(key) ?? 0) + 1);
    }
  }
  let n = 0;
  for (const faces of on.values()) if (faces > 2) n++;
  return n;
}

// A part's solids as manifolds, one per closed shell, and how many pieces are left out (see
// `mend` in shells.ts, which each solid's triangles go through).
export function partSolids(wasm: Wasm, part: PrintPart): { ok: InstanceType<Wasm['Manifold']>[]; leftOut: number } {
  const tr = part.triangles;
  const bySolid = new Map<number, number[]>();
  for (let t = 0; t < part.solids.length; t++) {
    let list = bySolid.get(part.solids[t]);
    if (!list) bySolid.set(part.solids[t], (list = []));
    list.push(t);
  }
  const ok: InstanceType<Wasm['Manifold']>[] = [];
  let leftOut = 0;
  for (const tris of bySolid.values()) {
    const mended = mend(keyed(tr, tris));
    for (const shell of mended.solids) {
      const m = solid(wasm, shell);
      // A shell closed and wound outward is normally taken; one that isn't is left out too.
      if (m) ok.push(m);
      else leftOut++;
    }
    leftOut += mended.left.length;
  }
  return { ok, leftOut };
}

// A closed shell, wound outward, as a manifold-3d solid, or null where it isn't taken.
function solid(wasm: Wasm, shell: Triangle[]): InstanceType<Wasm['Manifold']> | null {
  const { Manifold, Mesh } = wasm;
  // Each triangle with its own three points: manifold-3d's merge() joins the ones in the same
  // place (quicker than sharing them here).
  const verts = new Float32Array(shell.length * 9);
  shell.forEach((t, i) => {
    for (let c = 0; c < 3; c++) {
      const [x, y, z] = t[c].split(',');
      verts.set([+x, +y, +z], i * 9 + c * 3);
    }
  });
  try {
    const mesh = new Mesh({ numProp: 3, vertProperties: verts, triVerts: Uint32Array.from({ length: shell.length * 3 }, (_, i) => i) });
    mesh.merge();
    const m = new Manifold(mesh);
    if (m.status() === 'NoError' && !m.isEmpty()) return m;
    m.delete();
  } catch {
    // Not taken.
  }
  return null;
}
