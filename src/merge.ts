// The model's solids made printable (per part for the 3MF, so the colors stay apart), with
// manifold-3d (WebAssembly, loaded on the first export). Slicers merge overlaps themselves;
// CAD tools, mesh checkers and print services want this. Only what is a closed solid wound
// outward goes in: shells.ts makes solids of what it can of each object's triangles, and
// what can't be made one is left out of the file, and counted (a slicer that doesn't repair
// models would trip over it). What hangs is settled: measured against what stands and the
// plate, the small and the high left out, the rest standing on pillars of its part's color.

import type { PrintModel, PrintPart } from './export';
import { corners, flatten, looseEdges, mend, numbersOf, triangles as keyed, welded as weldedShell, type Triangle } from './shells';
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

// `progress` hears how far along it is, 0 to 1.
export async function mergeModel(model: PrintModel, progress: (fraction: number) => void = () => {}): Promise<MergeResult> {
  const wasm = await loadManifold();
  return mergeWith(wasm, model, progress);
}

// The same, with the manifold module already loaded: testable without a browser.
export function mergeWith(wasm: Wasm, model: PrintModel, progress: (fraction: number) => void = () => {}): MergeResult {
  let leftOut = 0;
  let pinched = 0;
  let grown = 0;
  // A part's objects, each read into solids (shells.ts) and numbered for its share of GROW. The
  // ground stays as it is: everything else standing in or on it is grown a hair.
  const read = (part: PrintPart): Item[] => {
    const r = partSolids(wasm, part);
    leftOut += r.leftOut;
    return r.ok.map((solid) => ({ solid, ground: part.name === TERRAIN, n: grown++ }));
  };
  // The objects united, as a part. (A part's colors stay apart, and overlaps the slicer
  // unions itself.)
  const toPart = (base: PrintPart, items: Item[]): PrintPart => {
    const r = unite(wasm, items);
    leftOut += r.leftOut;
    pinched += r.pinched;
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
  const parts = model.parts.map((part) => {
    const merged = toPart(part, read(part));
    step(part, 1);
    return merged;
  });
  // The pieces that hang, settled now that every part stands united: measured against what
  // stands — the terrain, and every piece that reaches it — the small and the high left out,
  // the rest on pillars of their own part's color.
  const settle = settleParts(wasm, parts);
  return {
    model: { ...model, parts: settle.parts, triangleCount: settle.parts.reduce((n, p) => n + p.triangles.length / 9, 0) },
    leftOut,
    pinched,
    droppedSmall: settle.droppedSmall,
    droppedHigh: settle.droppedHigh,
    pillarPieces: settle.pillarPieces,
    pillarPosts: settle.pillarPosts,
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

// A union's triangles as the file takes them: snapped onto the file's own grid, mended,
// flattened. With how many shells could not be made solid, and how many edges more than two
// faces are on — over all the shells together, as a slicer counts them: two shells the union
// left touching along an edge are as pinched as one touching itself.
function readBack(out: Float32Array): { shells: Triangle[][]; leftOut: number; pinched: number } {
  // The union's hairline edges welded BEFORE the grid snap, one shell at a time. Manifold-3d
  // 4.0 resolves the seams of nearly coincident faces to details a fraction of a micron
  // across (3.5 left slivers there); snapped unwelded, two corners a fraction of the grid
  // step apart round onto opposite sides of it and the faces around them fold across each
  // other. The weld takes the hairline edge away instead, the link condition keeping every
  // shell closed.
  const fine = mend(corners(out));
  const welded = [...fine.solids.map((shell) => weldedShell(shell)), ...fine.left.map((shell) => weldedShell(shell))];
  // The union's vertices snapped onto the file's own grid, a thousandth of a millimetre —
  // the three decimals every coordinate is written with. The union leaves slivers a few
  // float steps across at the seams of the pieces it joined; at this grid their ends are one
  // place, so the mending below sees them as the one-point triangles they print as, and
  // welds them away while their neighbours take the edge between them. Snapped finer (a
  // tenth of this grid once was), such a sliver keeps two corners that write the same
  // three decimals from two vertices: a triangle without area in the file, one of the
  // thousands the mesh checkers counted. A thousandth of a millimetre is far under
  // anything a nozzle draws.
  const flat = numbersOf(welded);
  for (let i = 0; i < flat.length; i++) flat[i] = Math.round(flat[i] * 1e3) / 1e3;
  const mended = mend(corners(flat));
  // The seams of the union leave slivers a few thousandths wide, which the snapping folds
  // across each other: their short edges are welded first (shells.ts), then the flat
  // triangles the mending's own merges and moves leave behind go the way of the snapped
  // ones: their between-corner moves onto the nearer end, the shell stays closed.
  const whole = mended.left.filter((shell) => !looseEdges(flatten(weldedShell(shell))));
  const shells = [...mended.solids.map((shell) => flatten(weldedShell(shell))), ...whole];
  return { shells, leftOut: mended.left.length - whole.length, pinched: crowdedEdges(shells.flat()) };
}

// A solid's triangles as manifold-3d wrote them.
function trianglesOf(solid: Solid): Float32Array {
  const mesh = solid.getMesh();
  const p = mesh.vertProperties;
  const n = mesh.numProp;
  const tri = mesh.triVerts;
  const out = new Float32Array(tri.length * 3);
  for (let i = 0; i < tri.length; i++) out.set([p[tri[i] * n], p[tri[i] * n + 1], p[tri[i] * n + 2]], i * 3);
  return out;
}

// How far (millimeters) a shell touching itself is moved to be one solid again, tried in
// turn: a fiftieth of a millimetre first, far under anything printable and far over the noise
// a union of near-coincident faces leaves (fins a few microns wide and millimetres tall,
// slivers without area by the thousand); one junction yields to one of these and not to
// another, so the cleanest result of the four is kept.
const REGULAR = [0.02, 0.01, 0.05, 0.005];

// Shells that touch themselves or each other along an edge — an edge more than two faces are
// on: a wall standing inside a body, two floors lying over each other, a fin of no width —
// made one solid again by manifold-3d's own simplification. Its edge collapses take the
// needle and the sliver away and move no surface further than the tolerance; each result is
// read back like any union. Kept only where it leaves fewer such edges than it found.
function regularize(wasm: Wasm, shells: Triangle[][]): Triangle[][] {
  const found = crowdedEdges(shells.flat());
  const m = solid(wasm, shells.flat());
  if (!m) return shells;
  // manifold-3d takes a shell touching itself as solids that touch, and answers for it.
  let best = shells;
  for (const tolerance of REGULAR) {
    let simple: Solid | null = null;
    try {
      const s = m.simplify(tolerance);
      if (s.status() === 'NoError' && !s.isEmpty()) simple = s; else s.delete();
    } catch {
      // Without it: on to the next.
    }
    if (!simple) continue;
    const r = readBack(trianglesOf(simple));
    simple.delete();
    if (r.shells.length && crowdedEdges(r.shells.flat()) < found && crowdedEdges(r.shells.flat()) < crowdedEdges(best.flat())) best = r.shells;
    if (!crowdedEdges(best.flat())) break;
  }
  m.delete();
  return best;
}

// A united solid, read back like any object's (readBack), its pinches regularized away.
function readUnited(wasm: Wasm, united: Solid): { triangles: Float32Array; leftOut: number; pinched: number } {
  const r = readBack(trianglesOf(united));
  const shells = r.pinched ? regularize(wasm, r.shells) : r.shells;
  return { triangles: numbersOf(shells), leftOut: r.leftOut, pinched: crowdedEdges(shells.flat()) };
}

// The objects united, their triangles read back like any object's (readBack): a triangle the
// union squashed to a line or a point goes, and so does anything that isn't a closed solid,
// which counts as left out like a piece that never went in. What is left and open is dropped;
// what is left with no open edge is kept. Edges more than two faces are on, the union having
// left two parts touching along them, are regularized where that goes, and counted as
// pinched where it doesn't. The best of TRIES tries comes back, the first with nothing
// dropped or pinched ending the tries.
function unite(wasm: Wasm, items: Item[]): { triangles: Float32Array; leftOut: number; pinched: number } {
  const { Manifold } = wasm;
  let best: { triangles: Float32Array; leftOut: number; pinched: number } = { triangles: new Float32Array(0), leftOut: 0, pinched: 0 };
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
    const r = readUnited(wasm, united);
    united.delete();
    for (const g of made) g.delete();
    // An empty union is never a result: nothing printable came of the try, and taking it
    // would write an empty file.
    if (r.triangles.length && (attempt === 0 || r.leftOut + r.pinched < best.leftOut + best.pinched)) best = r;
    if (r.triangles.length && !r.leftOut && !r.pinched) break;
  }
  // Not one try came to anything: the merge failed, said as an error, not as an empty file.
  if (items.length && !best.triangles.length) throw new Error('the model came out of the merge empty');
  for (const it of items) it.solid.delete();
  return best;
}

// The pieces that hang, settled (every part stands united by now, so a part's piece hangs
// over whatever the other parts put under it — the terrain most of all). Each part's
// triangles go back into solids and are split into the pieces that stand apart; a piece
// standing in the ground itself, or on a piece that does, carries the rest; a piece that
// fits in a 10 × 10 millimeter square and floats more than a millimeter, and one floating
// 15 millimeters or more up, is left out; every other one stands on pillars of its part's
// own color — square posts on a grid, or, where no whole post fits, the piece's bottom
// cross-section extruded down to the plate. Parts with nothing hanging come back as their
// union read them; the others are united again from their pieces and read back like any
// union. Nothing is counted left out here twice: the shells that never became solids were
// counted when each part united.
function settleParts(wasm: Wasm, parts: PrintPart[]): { parts: PrintPart[]; droppedSmall: number; droppedHigh: number; pillarPieces: number; pillarPosts: number } {
  const { Manifold } = wasm;
  const counts = { droppedSmall: 0, droppedHigh: 0, pillarPieces: 0, pillarPosts: 0 };
  interface Piece {
    solid: Solid;
    part: number;
  }
  const pieces: Piece[] = [];
  const grounds: Solid[] = [];
  parts.forEach((part, pi) => {
    for (const s of partSolids(wasm, part).ok) {
      if (part.name === TERRAIN) {
        grounds.push(s);
        continue;
      }
      for (const piece of s.decompose()) pieces.push({ solid: piece, part: pi });
      s.delete();
    }
  });
  const out = [...parts];
  if (pieces.length) {
    // What reaches the ground carries the rest: a piece standing in the ground itself, or
    // on a piece that does. Everything else hangs, and is judged as any union's was.
    const groundU = grounds.length ? Manifold.union(grounds) : null;
    const standing: Piece[] = [];
    const aloft: Piece[] = [];
    for (const p of pieces) {
      if (groundU && meets(groundU, p.solid)) standing.push(p);
      else aloft.push(p);
    }
    const carrying = groundU ? Manifold.union([groundU, ...standing.map((p) => p.solid)]) : standing.length ? Manifold.union(standing.map((p) => p.solid)) : null;
    const keptByPart = new Map<number, { standing: Solid[]; settled: Solid[]; posts: Solid[] }>();
    const ofPart = (pi: number) => {
      let k = keptByPart.get(pi);
      if (!k) keptByPart.set(pi, (k = { standing: [], settled: [], posts: [] }));
      return k;
    };
    for (const p of standing) ofPart(p.part).standing.push(p.solid);
    for (const p of aloft) {
      const piece = p.solid;
      let [x0, x1, y0, y1, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
      {
        const mesh = piece.getMesh();
        const v = mesh.vertProperties;
        const n = mesh.numProp;
        for (let i = 0; i < v.length; i += n) {
          const [x, y, z] = [v[i], v[i + 1], v[i + 2]];
          [x0, x1] = [Math.min(x0, x), Math.max(x1, x)];
          [y0, y1] = [Math.min(y0, y), Math.max(y1, y)];
          [minZ, maxZ] = [Math.min(minZ, z), Math.max(maxZ, z)];
        }
      }
      // The gap: the piece's underside minus what stands right under it; the plate where
      // nothing does.
      let gap = minZ;
      if (carrying) {
        const col = Manifold.cube([x1 - x0, y1 - y0, Math.max(minZ, 1e-4)]).translate([x0, y0, 0]);
        const under = carrying.intersect(col);
        if (!under.isEmpty()) gap = minZ - under.boundingBox().max[2];
        under.delete();
        col.delete();
      }
      if (gap >= HIGH_MM || (x1 - x0 <= SMALL_MM && y1 - y0 <= SMALL_MM && gap > HAIR_GAP)) {
        if (gap >= HIGH_MM) counts.droppedHigh++;
        else counts.droppedSmall++;
        piece.delete();
        continue;
      }
      // Pillars on the grid over the piece, where the whole square lies under it.
      const posts: Solid[] = [];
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
          counts.pillarPosts++;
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
          piece.delete();
          if (x1 - x0 <= SMALL_MM && y1 - y0 <= SMALL_MM) counts.droppedSmall++;
          else counts.droppedHigh++;
          continue;
        }
        posts.push(base);
        counts.pillarPosts++;
      }
      counts.pillarPieces++;
      ofPart(p.part).settled.push(piece);
      ofPart(p.part).posts.push(...posts);
    }
    groundU?.delete();
    carrying?.delete();
    // The parts with hanging pieces, one solid again and read back like any union. A part
    // with nothing hanging keeps what its union read; its pieces leave with it here.
    for (const [pi, kept] of keptByPart) {
      const all = Manifold.union([...kept.standing, ...kept.settled, ...kept.posts]);
      [...kept.standing, ...kept.settled, ...kept.posts].forEach((m) => m.delete());
      const r = readUnited(wasm, all);
      all.delete();
      const ids = new Uint32Array(r.triangles.length / 9);
      out[pi] = { ...parts[pi], triangles: r.triangles, solids: ids, objects: ids };
    }
    for (const p of standing) if (!keptByPart.has(p.part)) p.solid.delete();
  }
  for (const g of grounds) g.delete();
  return { parts: out, ...counts };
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
    // The hairline edges welded first (shells.ts): a tip of an outline a few thousandths
    // wide, barbed a fraction of a micron, makes faces cross each other by as much. A model
    // the reader united from faces that nearly coincide touches itself along edges (a wall
    // standing inside a body, a fin a few microns wide): it goes in as it is. The union
    // settles what it can of that, the mending parts the rest (shells.ts), and only what is
    // left pinched after all that is regularized (readUnited) — manifold-3d's
    // simplification takes pinches away, but folds a steep or crowded surface across itself
    // doing so, so it is the last resort.
    const solids = mended.solids.map((shell) => weldedShell(shell));
    for (const shell of solids) {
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
    // merge() hands the merge vectors back as a copy now (4.0), it no longer writes them in
    // place; and degenerate triangles dropped at ingest is removeDegenerates().
    const whole = new Manifold(mesh.merge());
    const m = whole.removeDegenerates();
    whole.delete();
    if (m.status() === 'NoError' && !m.isEmpty()) return m;
    m.delete();
  } catch {
    // Not taken.
  }
  return null;
}
