// The model's solids made printable (per part for a 3MF, so the colors stay apart), with
// manifold-3d (WebAssembly, loaded on the first export). Slicers merge overlaps themselves;
// CAD tools, mesh checkers and print services want this. Only what is a closed solid wound
// outward goes in: shells.ts makes solids of what it can of each object's triangles, and
// what can't be made one is left out of the file, and counted (a slicer that doesn't repair
// models would trip over it). The whole file (STL) is written UNWELDED: each piece as the
// closed shell it is — the slicer unions the overlaps itself, as it unions the 3MF's parts —
// so nothing in the file touches along an edge, and an edge four faces share cannot happen.

import type { PrintModel, PrintPart } from './export';
import { corners, flatten, looseEdges, mend, numbersOf, triangles as keyed, type Triangle } from './shells';
import { TERRAIN } from './part-names';

export interface MergeResult {
  model: PrintModel;
  // Pieces that couldn't be made solid, and so are not in the file.
  leftOut: number;
  // Edges four faces are on that stay in the file: two parts of the model touching along an
  // edge exactly, where the union leaves them touching.
  pinched: number;
  // Small pieces the data has hovering, left out of the file (only told for everything in one).
  droppedSmall: number;
  // Pieces the data has hovering too high to print, left out of the file.
  droppedHigh: number;
  // Hovering pieces that stand on pillars the file adds under them, and how many pillars.
  pillarPieces: number;
  pillarPosts: number;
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
  return mergeWith(wasm, model, whole, progress);
}

// The same, with the manifold module already loaded: testable without a browser.
export function mergeWith(wasm: Wasm, model: PrintModel, whole: boolean, progress: (fraction: number) => void = () => {}): MergeResult {
  let leftOut = 0;
  let pinched = 0;
  let droppedSmall = 0;
  let droppedHigh = 0;
  let pillarPieces = 0;
  let pillarPosts = 0;
  let grown = 0;
  // A part's objects, each read into solids (shells.ts) and numbered for its share of GROW. The
  // ground stays as it is: everything else standing in or on it is grown a hair.
  const read = (part: PrintPart): Item[] => {
    const r = partSolids(wasm, part);
    leftOut += r.leftOut;
    return r.ok.map((solid) => ({ solid, ground: part.name === TERRAIN, n: grown++ }));
  };
  // The objects united, as a part. (Only the 3MF unites: its parts' colors stay apart, and
  // overlaps the slicer unions itself.)
  const toPart = (base: PrintPart, items: Item[]): PrintPart => {
    const r = unite(wasm, items);
    leftOut += r.leftOut;
    pinched += r.pinched;
    droppedSmall += r.droppedSmall;
    droppedHigh += r.droppedHigh;
    pillarPieces += r.pillarPieces;
    pillarPosts += r.pillarPosts;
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
    // Reading the solids is most of the work; the one union left is the standing pieces',
    // to know what hangs. Nothing is welded: each piece goes into the file as the closed
    // shell it is, the slicer unions the overlaps itself, and an edge four faces share
    // cannot happen.
    const all = model.parts.map((part) => {
      const r = { part, items: read(part) };
      step(part, 0.5);
      return r;
    });
    const r = writeUnwelded(wasm, all.flatMap((a) => a.items));
    leftOut += r.leftOut;
    droppedSmall += r.droppedSmall;
    droppedHigh += r.droppedHigh;
    pillarPieces += r.pillarPieces;
    pillarPosts += r.pillarPosts;
    const ids = new Uint32Array(r.triangles.length / 9);
    parts = [{ name: 'Model', color: model.parts[0].color, triangles: r.triangles, solids: ids, objects: ids }];
  } else {
    parts = model.parts.map((part) => {
      const merged = toPart(part, read(part));
      step(part, 1);
      return merged;
    });
  }
  return {
    model: { ...model, parts, triangleCount: parts.reduce((n, p) => n + p.triangles.length / 9, 0) },
    leftOut,
    pinched,
    droppedSmall,
    droppedHigh,
    pillarPieces,
    pillarPosts,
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

// A piece the data has hovering: small when it fits in a 10 × 10 millimeter square seen from
// above, and a small one floating more than a millimeter over what carries it is left out of
// the file (a hairline gap gets its pillar instead: dropping a small building over one was the
// defect this all started with). Any piece floating 15 millimeters or more high is left out.
// Every other hovering piece stands on pillars the file adds under it.
const SMALL_MM = 10;
const HAIR_GAP = 1;
const HIGH_MM = 15;
// The pillars: square posts two millimeters thick on a six millimeter grid, each reaching
// three tenths of a millimeter into the piece it carries, at the grid places where the whole
// square lies under the piece. Where no whole post fits, the piece's bottom cross-section is
// extruded down to the plate instead.
const PILLAR = 2;
const PILLAR_STEP = 6;
const POST_INTO = 0.3;

type Solid = InstanceType<Wasm['Manifold']>;
interface Item {
  solid: Solid;
  // The ground: grown by nothing.
  ground: boolean;
  n: number;
}

// An object scaled about its own bounding box's middle, so that its farthest corner moves out
// by GROW and a share of it more. The share is of the object's PLACE as well as of its number:
// two objects that touch and sit sixteen apart in the list would otherwise grow by the same
// amount in every try (the shuffle adds the same offset to both), and the walls they touch
// with would stay face to face, leaving the union with edges four faces share.
function grow(m: Solid, n: number): Solid {
  const b = m.boundingBox();
  const c: [number, number, number] = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  const reach = Math.hypot((b.max[0] - b.min[0]) / 2, (b.max[1] - b.min[1]) / 2, (b.max[2] - b.min[2]) / 2) || GROW;
  const place = (Math.round(b.min[0] * 100 + b.min[1] * 37 + b.min[2] * 7) % SHARES.length + SHARES.length) % SHARES.length;
  const k = 1 + (GROW * (1 + SHARES[(place + n) % SHARES.length] / SHARES.length)) / reach;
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
// pinched ending the tries. (The 3MF's parts only: the whole file is written unwelded.)
function unite(wasm: Wasm, items: Item[]): { triangles: Float32Array; leftOut: number; pinched: number; hovering: number; droppedSmall: number; droppedHigh: number; pillarPieces: number; pillarPosts: number } {
  const { Manifold } = wasm;
  let best: { triangles: Float32Array; leftOut: number; pinched: number; hovering: number; droppedSmall: number; droppedHigh: number; pillarPieces: number; pillarPosts: number } = { triangles: new Float32Array(0), leftOut: 0, pinched: 0, hovering: 0, droppedSmall: 0, droppedHigh: 0, pillarPieces: 0, pillarPosts: 0 };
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
    // The union's vertices snapped onto the file's own grid, a thousandth of a millimetre —
    // the three decimals every coordinate is written with. The union leaves slivers a few
    // float steps across at the seams of the pieces it joined; at this grid their ends are one
    // place, so the mending below sees them as the one-point triangles they print as, and
    // welds them away while their neighbours take the edge between them. Snapped finer (a
    // tenth of this grid once was), such a sliver keeps two corners that write the same
    // three decimals from two vertices: a triangle without area in the file, one of the
    // thousands the mesh checkers counted. A thousandth of a millimetre is far under
    // anything a nozzle draws.
    for (let i = 0; i < out.length; i++) out[i] = Math.round(out[i] * 1e3) / 1e3;
    united.delete();
    for (const g of made) g.delete();
    const mended = mend(corners(out));
    // The flat triangles the mending's own merges and moves leave behind go the way of the
    // snapped ones: their between-corner moves onto the nearer end, the shell stays closed.
    const whole = mended.left.filter((shell) => !looseEdges(flatten(shell)));
    const kept = [...mended.solids.map(flatten), ...whole];
    // The parts never settle (only the whole file does, in writeUnwelded): nothing here
    // is known to stand.
    const standing: typeof kept = [];
    const r = {
      triangles: numbersOf(kept),
      leftOut: mended.left.length - whole.length,
      pinched: kept.reduce((n, shell) => n + crowdedEdges(shell), 0),
      hovering: kept.filter((shell) => !standing.includes(shell)).length,
      droppedSmall: 0,
      droppedHigh: 0,
      pillarPieces: 0,
      pillarPosts: 0,
    };
    // An empty union is never a result: nothing printable came of the try, and taking it
    // would write an empty file.
    if (kept.length && (attempt === 0 || r.leftOut + r.pinched < best.leftOut + best.pinched)) best = r;
    if (kept.length && !r.leftOut && !r.pinched) break;
  }
  // Not one try came to anything: the merge failed, said as an error, not as an empty file.
  if (items.length && !best.triangles.length) throw new Error('the model came out of the merge empty');
  for (const it of items) it.solid.delete();
  return best;
}

// The whole file's pieces, UNWELDED: each grown solid goes into the file as the closed shell
// it is, and the slicer unions the overlaps itself (as it unions the 3MF's parts). Nothing
// in the file touches along an edge, so nothing is pinched — this is the way forward the
// welded union could never take (two pieces meeting in one edge left the file with four
// faces on it). What hangs is settled here as in any union: measured against what stands
// and the plate, the small and the high left out, the rest on pillars — but nothing is
// united afterwards: the pillars stand under their pieces as shells of their own.
function writeUnwelded(wasm: Wasm, items: Item[]): { triangles: Float32Array; leftOut: number; droppedSmall: number; droppedHigh: number; pillarPieces: number; pillarPosts: number } {
  const { Manifold } = wasm;
  // The pieces grown as any union's were (nothing may merely touch), the ground untouched.
  const grownList = items.map((it) => ({ ground: it.ground, grown: it.ground ? it.solid : grow(it.solid, it.n), source: it.solid }));
  const grounds = grownList.filter((it) => it.ground).map((it) => it.grown);
  const rest = grownList.filter((it) => !it.ground);
  let droppedSmall = 0;
  let droppedHigh = 0;
  let pillarPieces = 0;
  let pillarPosts = 0;
  const settled: Solid[] = [];
  const standing: Solid[] = [];
  const dropped = new Set<Solid>();
  const posts: Solid[] = [];
  if (rest.length) {
    // What reaches the ground carries the rest: a piece standing in the ground itself, or
    // on a piece that does. Everything else hangs, and is judged as any union's was.
    const groundU = grounds.length ? Manifold.union(grounds) : null;
    const aloft: Solid[] = [];
    for (const it of rest) {
      if (groundU && !meets(groundU, it.grown)) aloft.push(it.grown);
      else standing.push(it.grown);
    }
    const carrying = groundU ? Manifold.union([groundU, ...standing]) : Manifold.union(standing);
    for (const piece of aloft) {
      const zs: number[] = [];
      let [x0, x1, y0, y1, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
      {
        const mesh = piece.getMesh();
        const p = mesh.vertProperties;
        const n = mesh.numProp;
        for (let i = 0; i < p.length; i += n) {
          const [x, y, z] = [p[i], p[i + 1], p[i + 2]];
          zs.push(z);
          [x0, x1] = [Math.min(x0, x), Math.max(x1, x)];
          [y0, y1] = [Math.min(y0, y), Math.max(y1, y)];
          [minZ, maxZ] = [Math.min(minZ, z), Math.max(maxZ, z)];
        }
      }
      // The gap: the piece's underside minus what stands right under it; the plate where
      // nothing does.
      let gap = minZ;
      {
        const col = Manifold.cube([x1 - x0, y1 - y0, Math.max(minZ, 1e-4)]).translate([x0, y0, 0]);
        const under = carrying.intersect(col);
        if (!under.isEmpty()) gap = minZ - under.boundingBox().max[2];
        under.delete();
        col.delete();
      }
      if (gap >= HIGH_MM || (x1 - x0 <= SMALL_MM && y1 - y0 <= SMALL_MM && gap > HAIR_GAP)) {
        if (gap >= HIGH_MM) droppedHigh++;
        else droppedSmall++;
        dropped.add(piece);
        piece.delete();
        continue;
      }
      // Pillars on the grid over the piece, where the whole square lies under it.
      let any = false;
      for (let x = x0 + PILLAR / 2; x <= x1 - PILLAR / 2 + 1e-9; x += PILLAR_STEP) {
        for (let y = y0 + PILLAR / 2; y <= y1 - PILLAR / 2 + 1e-9; y += PILLAR_STEP) {
          const column = Manifold.cube([PILLAR, PILLAR, maxZ]);
          const test = piece.intersect(column);
          const b = test.isEmpty() ? null : test.boundingBox();
          test.delete();
          column.delete();
          if (!b || b.max[0] - b.min[0] < PILLAR - 1e-6 || b.max[1] - b.min[1] < PILLAR - 1e-6) continue;
          posts.push(Manifold.cube([PILLAR, PILLAR, b.min[2] + POST_INTO]).translate([x - PILLAR / 2, y - PILLAR / 2, 0]));
          pillarPosts++;
          any = true;
        }
      }
      if (!any) {
        // No whole post fits: the piece's bottom cross-section, extruded down to the plate.
        // The slice is taken inside the piece (a thin one's bottom + POST_INTO would be
        // above it, and the empty cross-section poisoned the union once).
        const cs = piece.slice(Math.min(minZ + POST_INTO / 2, (minZ + maxZ) / 2));
        const base = Manifold.extrude(cs, minZ + POST_INTO);
        cs.delete();
        if (base.isEmpty()) {
          // Nothing printable to stand on: left out, like a piece too small to carry.
          base.delete();
          dropped.add(piece);
          piece.delete();
          if (x1 - x0 <= SMALL_MM && y1 - y0 <= SMALL_MM) droppedSmall++;
          else droppedHigh++;
          continue;
        }
        posts.push(base);
        pillarPosts++;
      }
      settled.push(piece);
      pillarPieces++;
    }
    groundU?.delete();
    carrying.delete();
  }
  // The triangles: every shell as manifold-3d wrote it — closed, nothing snapped, nothing
  // mended, nothing pinched, because nothing is welded to anything.
  const out: number[] = [];
  const shell = (m: Solid) => {
    const mesh = m.getMesh();
    const p = mesh.vertProperties;
    const n = mesh.numProp;
    for (const t of mesh.triVerts) out.push(p[t * n], p[t * n + 1], p[t * n + 2]);
  };
  for (const it of grownList) if (it.ground) shell(it.grown);
  for (const m of standing) shell(m);
  for (const m of settled) shell(m);
  for (const m of posts) shell(m);
  // What the settle already let go (dropped) is gone; what it carried goes at the end. The
  // ground's grown piece is its own solid.
  const settledSet = new Set(settled);
  for (const it of grownList) {
    if (!it.ground && (dropped.has(it.grown) || settledSet.has(it.grown))) {
      it.source.delete();
      continue;
    }
    it.grown.delete();
    if (!it.ground) it.source.delete();
  }
  for (const m of settled) m.delete();
  for (const m of posts) m.delete();
  if (!out.length && items.length) throw new Error('the model came out of the merge empty');
  // (The standing pieces are not deleted with the settled ones: they went into the file as
  // they are, and their solids leave with the items'.)
  return { triangles: Float32Array.from(out), leftOut: 0, droppedSmall, droppedHigh, pillarPieces, pillarPosts };
}

// Whether two solids share material: a piece sunk into the ground stands; a piece with air
// under it hangs.
function meets(a: Solid, b: Solid): boolean {
  const cut = a.intersect(b);
  const empty = cut.isEmpty();
  cut.delete();
  return !empty;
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
