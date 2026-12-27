// Roof shapes from OSM roof:shape. Every pitched roof here is a strip between the eave outline
// and an inner outline: squeezed onto the ridge line for gabled and hipped roofs, onto the
// center for pyramids, and through shrinking rings for domes and onions. Exact for rectangles,
// a fair approximation for other footprints. A roof is only built when it can be printed: it
// must close over its outline (a disk) and no part of it, seen from above, may lie outside the
// outline, where it would be a sheet starting in mid-air. A roof that fails either check is
// declined, and the caller draws a flat top, which can always be printed.

import type { Color } from 'three';
import type { MeshBuilder, Vec3 } from './mesh';

// Footprint point in plan: [x, z] meters.
type P = [number, number];
type Face = Vec3[];

// Default roof height when untagged, as a fraction of the footprint's narrow width.
const DEFAULT_PITCH: Record<string, number> = { gabled: 0.5, hipped: 0.4, pyramidal: 0.6, dome: 0.5, onion: 0.9, skillion: 0.25 };
const DOME_RINGS = 6;
// The most roof that may lie outside the outline: a hundredth of a square millimeter of the
// print. The model is in meters; the export scales it by mmPerUnit (millimeters per meter),
// so a patch of roof is mmPerUnit² as many printed square millimeters as model square meters.
const LEAST_OUTSIDE_MM2 = 0.01;

export function defaultRoofHeight(shape: string | undefined, outer: P[]): number {
  if (!shape || shape === 'flat') return 0;
  const { halfW } = orientedBox(outer);
  return 2 * halfW * (DEFAULT_PITCH[canonical(shape)] ?? 0.4);
}

// Builds walls up to `eave` (already done by the caller) plus the roof from `eave` up by `rise`.
// Returns false for shapes it can't do, or roofs that wouldn't print, so the caller draws a
// flat top instead. `mmPerUnit` is the export's scale (millimeters per meter; 1 on screen).
export function buildRoof(m: MeshBuilder, outer: P[], eave: number, rise: number, shape: string, color: Color, wallColor: Color, mmPerUnit = 1): boolean {
  const kind = canonical(shape);
  if (rise <= 0.01 || kind === 'flat') return false;
  // Same direction round as the walls (negative signed area in plan), so the roof's faces
  // wind outward like theirs and the two join into one closed solid.
  if (signedArea(outer) >= 0) outer = [...outer].reverse();
  const box = orientedBox(outer);
  const [cx, cz] = box.center;
  const at = ([x, z]: P, y: number): Vec3 => [x, y, z];
  // The outline filled with triangles in plan (its own corners; straight corners come back
  // along the ears they lie on). Null where the outline crosses itself or has no area: no roof
  // can be measured against it, so none is built, and the caller draws a flat top.
  const plan = planTris(outer);
  if (!plan) return false;
  // Whether faces, seen from above, reach outside the outline: a roof that starts in mid-air.
  const hangs = (faces: Face[]): boolean => outsideArea(faces, plan, outer) > LEAST_OUTSIDE_MM2 / (mmPerUnit * mmPerUnit);
  const emit = (faces: Face[]) => {
    for (const [a, b, c] of faces) m.tri(a, b, c, color);
  };
  // Only triangles with three different corners are roof: the rest are nothing.
  const whole = (f: Face) => f[0].join() !== f[1].join() && f[1].join() !== f[2].join() && f[2].join() !== f[0].join();

  if (kind === 'skillion') {
    // One slope rising across the short side. The top is the outline's own triangles, their
    // corners lifted to their heights, so it covers exactly the outline and hangs nowhere.
    const dir = box.shortAxis;
    const t = outer.map(([x, z]) => (x - cx) * dir[0] + (z - cz) * dir[1]);
    const lo = Math.min(...t);
    const span = Math.max(...t) - lo || 1;
    const heights = t.map((v) => eave + (rise * (v - lo)) / span);
    // Fill the gap between the eave and the sloped top with wall.
    for (let i = 0; i < outer.length; i++) {
      const j = (i + 1) % outer.length;
      m.quad(at(outer[i], eave), at(outer[j], eave), at(outer[j], heights[j]), at(outer[i], heights[i]), wallColor);
    }
    for (const [i, j, k] of plan) m.tri(at(outer[i], heights[i]), at(outer[j], heights[j]), at(outer[k], heights[k]), color, 'up');
    return true;
  }

  if (kind === 'pyramidal' || kind === 'dome' || kind === 'onion') {
    // A roof rising to the center (pyramid) or through shrinking rings (dome, onion). It only
    // covers the outline when the center sees the whole of it (an onion's bulb is wider than
    // the outline by design, so an area check would refuse every onion).
    if (!seesAll(outer, box.center)) return false;
    const faces: Face[] = [];
    if (kind === 'pyramidal') {
      const top = at(box.center, eave + rise);
      for (let i = 0; i < outer.length; i++) {
        const j = (i + 1) % outer.length;
        faces.push([at(outer[i], eave), at(outer[j], eave), top]);
      }
    } else {
      let prev = outer.map((p) => at(p, eave));
      for (let k = 1; k <= DOME_RINGS; k++) {
        const a = (k / DOME_RINGS) * (Math.PI / 2);
        const scale = kind === 'dome' ? Math.cos(a) : Math.cos(a) * (1 + 0.45 * Math.sin(2 * a));
        const y = eave + rise * (kind === 'dome' ? Math.sin(a) : k / DOME_RINGS);
        // The last ring is the top: one exact point, so the roof closes there (a ring of
        // corners a billionth of a meter apart would leave it open a hair).
        const ring = k === DOME_RINGS ? outer.map(() => at(box.center, y)) : outer.map(([x, z]) => at([cx + (x - cx) * scale, cz + (z - cz) * scale], y));
        for (let i = 0; i < prev.length; i++) {
          const j = (i + 1) % prev.length;
          faces.push([prev[i], prev[j], ring[j]]);
          faces.push([prev[i], ring[j], ring[i]]);
        }
        prev = ring;
      }
    }
    emit(faces.filter(whole));
    return true;
  }

  // Gabled (ridge the full length) or hipped (ridge shortened by the width, slopes all round).
  // Each eave corner rises to its own point on the ridge (u along it). Both sides of the roof
  // meet on the ridge, so every side runs through *all* ridge points between its two ends:
  // otherwise one side's ridge edge would end where the other's doesn't, leaving hairline
  // gaps that break the printable solid.
  const [ux, uz] = box.longAxis;
  const ridge = kind === 'gabled' ? box.halfL : Math.max(0, box.halfL - box.halfW);
  const along = outer.map(([x, z]) => Math.max(-ridge, Math.min(ridge, (x - cx) * ux + (z - cz) * uz)));
  const lower = outer.map((p) => at(p, eave));
  const atRidge = (u: number): Vec3 => at([cx + u * ux, cz + u * uz], eave + rise);
  // Where the outline isn't a rectangle (a notch, a corner off the ridge's line), the corners'
  // places along the ridge don't run one way round the eaves, and the fans through the ridge
  // points land three deep on a short piece of it: an edge four faces share. So the roof is
  // checked (a disk: the eaves gone round once, every other edge twice) and measured against
  // the outline (a notch reaching past the ridge would hang over it), and while it fails,
  // the two nearest ridge points are made one. When only one is left, the roof is a pyramid:
  // it covers the outline only where the center sees the whole of it, and anywhere else the
  // caller draws a flat top.
  let stops = [...new Set(along)].sort((x, z) => x - z);
  for (;;) {
    const faces: Face[] = [];
    for (let i = 0; i < outer.length; i++) {
      const j = (i + 1) % outer.length;
      const [ui, uj] = [along[i], along[j]];
      // Ridge points from this side's end (uj) back to its start (ui).
      const chain = stops.filter((u) => u >= Math.min(ui, uj) && u <= Math.max(ui, uj));
      if (uj < ui) chain.reverse();
      if (chain.length < 2) {
        // Both corners rise to the same ridge point: a gable end (vertical) or a hip triangle.
        faces.push([lower[i], lower[j], atRidge(uj)]);
        continue;
      }
      faces.push([lower[i], lower[j], atRidge(chain[chain.length - 1])]);
      for (let k = chain.length - 1; k > 0; k--) faces.push([lower[i], atRidge(chain[k]), atRidge(chain[k - 1])]);
    }
    if (disk(faces, lower) && !hangs(faces)) {
      emit(faces);
      return true;
    }
    if (stops.length < 2) break;
    // The two nearest ridge points made one, at their middle; the corners that rose to either
    // rise to it.
    let k = 1;
    for (let q = 2; q < stops.length; q++) if (stops[q] - stops[q - 1] < stops[k] - stops[k - 1]) k = q;
    const [lo, hi] = [stops[k - 1], stops[k]];
    const mid = (lo + hi) / 2;
    stops = [...new Set(stops.map((u) => (u === lo || u === hi ? mid : u)))];
    for (let i = 0; i < along.length; i++) if (along[i] === lo || along[i] === hi) along[i] = mid;
  }
  const top = at(box.center, eave + rise);
  if (!seesAll(outer, box.center)) return false;
  const faces: Face[] = [];
  for (let i = 0; i < outer.length; i++) {
    const j = (i + 1) % outer.length;
    faces.push([lower[i], lower[j], top]);
  }
  emit(faces.filter(whole));
  return true;
}

// Whether faces tile a disk over `ring`: each edge of the ring gone over once, from one of its
// corners to the next, and every other edge twice, each way once.
function disk(faces: Face[], ring: Vec3[]): boolean {
  const key = (p: Vec3) => p.join(',');
  const count = new Map<string, number>();
  for (const f of faces) {
    for (let e = 0; e < 3; e++) {
      const k = key(f[e]) + '>' + key(f[(e + 1) % 3]);
      count.set(k, (count.get(k) ?? 0) + 1);
    }
  }
  const of = (a: string, b: string) => count.get(a + '>' + b) ?? 0;
  const rim = new Set<string>();
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [key(ring[i]), key(ring[(i + 1) % ring.length])];
    rim.add(a + '>' + b);
    if (of(a, b) !== 1 || of(b, a) !== 0) return false;
  }
  for (const edge of count.keys()) if (!rim.has(edge) && of(edge.slice(edge.indexOf('>') + 1), edge.slice(0, edge.indexOf('>'))) !== 1) return false;
  return true;
}

// The outline as triangles in plan, given as corner indices, or null when it can't be filled:
// it crosses itself (then no roof can be measured against it), has no area, or pins the
// cutting. Corners lying straight along the rim come out for the cutting and go back in over
// the edge they lie on, so every corner stays a corner of a triangle.
function planTris(outer: P[]): [number, number, number][] | null {
  const n = outer.length;
  if (n < 3) return null;
  const area = signedArea(outer);
  if (!(Math.abs(area) > 1e-12)) return null;
  const ccw = area > 0;
  const cut = (a: P, b: P, c: P) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  // The outline may not cross itself: over a crossing, no triangulation tells inside from
  // outside, and no roof on it can be checked.
  const straddle = (p: P, q: P, a: P, b: P) => cut(a, p, q) * cut(b, p, q) < 0 && cut(p, a, b) * cut(q, a, b) < 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (j === (i + 1) % n || (j + 1) % n === i) continue;
    if (straddle(outer[i], outer[(i + 1) % n], outer[j], outer[(j + 1) % n])) return null;
  }
  const inside = (pt: P, a: P, b: P, c: P) => {
    const s = [cut(a, b, pt), cut(b, c, pt), cut(c, a, pt)];
    return ccw ? s.every((x) => x > 1e-12) : s.every((x) => x < -1e-12);
  };
  const ring: number[] = [];
  const straight: number[] = [];
  for (let i = 0; i < n; i++) {
    const [a, b, c] = [outer[(i + n - 1) % n], outer[i], outer[(i + 1) % n]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - b[0], c[1] - b[1]);
    if (Math.abs(cut(a, b, c)) <= 1e-14 * (len + 1e-30)) straight.push(i);
    else ring.push(i);
  }
  if (ring.length < 3) return null;
  const tris: [number, number, number][] = [];
  for (let guard = 0; ring.length > 3; guard++) {
    if (guard > 4 * n) return null;
    let any = false;
    for (let i = 0; i < ring.length; i++) {
      const [i0, i1, i2] = [ring[(i + ring.length - 1) % ring.length], ring[i], ring[(i + 1) % ring.length]];
      const [a, b, c] = [outer[i0], outer[i1], outer[i2]];
      const cr = cut(a, b, c);
      if (ccw ? cr <= 1e-14 : cr >= -1e-14) continue;
      if (ring.some((j) => j !== i0 && j !== i1 && j !== i2 && inside(outer[j], a, b, c))) continue;
      tris.push([i0, i1, i2]);
      ring.splice(i, 1);
      any = true;
      break;
    }
    if (!any) return null;
  }
  tris.push([ring[0], ring[1], ring[2]]);
  // On each ear's side, the corners left straight between its ends: the ear is cut along them
  // (fanning from the corner opposite), as the roof's faces end there.
  const onSide = (a: number, b: number) => {
    const [x, y] = [outer[a], outer[b]];
    const d = [y[0] - x[0], y[1] - x[1]];
    const len = d[0] * d[0] + d[1] * d[1];
    return straight
      .filter((i) => {
        const t = ((outer[i][0] - x[0]) * d[0] + (outer[i][1] - x[1]) * d[1]) / len;
        return t > 1e-9 && t < 1 - 1e-9 && Math.hypot(outer[i][0] - x[0] - t * d[0], outer[i][1] - x[1] - t * d[1]) <= 1e-9;
      })
      .sort((q, r) => (outer[q][0] - x[0]) * d[0] + (outer[q][1] - x[1]) * d[1] - ((outer[r][0] - x[0]) * d[0] + (outer[r][1] - x[1]) * d[1]));
  };
  const out: [number, number, number][] = [];
  for (const [x, y, z] of tris) {
    const parts: [number, number, number][] = [[x, y, z]];
    for (const [w, s0, s1] of [[z, x, y], [x, y, z], [y, z, x]]) {
      const chain = [s0, ...onSide(s0, s1), s1];
      if (chain.length === 2) continue;
      parts.pop();
      for (let k = 0; k + 1 < chain.length; k++) parts.push([w, chain[k], chain[k + 1]]);
    }
    out.push(...parts);
  }
  return out;
}

// How much of the roof, seen from above, lies outside the outline (square meters): each face's
// plan triangle minus what it shares with the outline's own triangles.
function outsideArea(faces: Face[], plan: [number, number, number][], outer: P[]): number {
  let out = 0;
  for (const f of faces) {
    const t = f.map((p) => [p[0], p[2]] as P);
    const a = Math.abs(signedArea(t));
    if (a < 1e-12) continue;
    let covered = 0;
    for (const [i, j, k] of plan) {
      covered += clippedArea(t, [outer[i], outer[j], outer[k]]);
      if (covered >= a) break;
    }
    out += Math.max(0, a - covered);
  }
  return out;
}

// The area where a convex triangle meets a convex triangle, cutting the one by the other's
// three edges (Sutherland-Hodgman). Edges of the roof lie on edges of the outline, so points
// on a cutting edge count as in, by a small margin.
function clippedArea(subj: P[], clip: P[]): number {
  let poly = subj;
  const s = signedArea(clip);
  if (!(Math.abs(s) > 1e-14)) return 0;
  const dir = s > 0 ? 1 : -1;
  for (let e = 0; e < 3 && poly.length > 2; e++) {
    const [a, b] = [clip[e], clip[(e + 1) % 3]];
    const side = (p: P) => dir * ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));
    const next: P[] = [];
    for (let i = 0; i < poly.length; i++) {
      const [cur, nxt] = [poly[i], poly[(i + 1) % poly.length]];
      const [cs, ns] = [side(cur), side(nxt)];
      const eps = -1e-9;
      if (cs >= eps) next.push(cur);
      if ((cs >= eps) !== (ns >= eps)) {
        const t = cs / (cs - ns);
        next.push([cur[0] + (nxt[0] - cur[0]) * t, cur[1] + (nxt[1] - cur[1]) * t]);
      }
    }
    poly = next;
  }
  return poly.length > 2 ? Math.abs(signedArea(poly)) : 0;
}

// Whether the point sees the whole outline: on the inner side of every edge (the outline is
// star-shaped around it). Only then does a roof through this point cover the outline.
function seesAll(outer: P[], [px, pz]: P): boolean {
  const s = Math.sign(signedArea(outer));
  if (!s) return false;
  return outer.every((p, i) => {
    const q = outer[(i + 1) % outer.length];
    return s * ((q[0] - p[0]) * (pz - p[1]) - (q[1] - p[1]) * (px - p[0])) >= -1e-9;
  });
}

function canonical(shape: string): string {
  if (/^(gabled|saltbox|gambrel|round)$/.test(shape)) return 'gabled';
  if (/^(hipped|half-hipped|side_hipped|mansard|hipped-and-gabled)$/.test(shape)) return 'hipped';
  if (/^(pyramidal|cone)$/.test(shape)) return 'pyramidal';
  if (/^(dome|onion|skillion|flat)$/.test(shape)) return shape;
  return 'hipped';
}

// Smallest-area rectangle aligned with one of the footprint's edges.
export function orientedBox(pts: P[]) {
  let best = { area: Infinity, center: [0, 0] as P, longAxis: [1, 0] as P, shortAxis: [0, 1] as P, halfL: 0, halfW: 0 };
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[(i + 1) % pts.length];
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 1e-6) continue;
    const a: P = [(x1 - x0) / len, (z1 - z0) / len];
    const b: P = [-a[1], a[0]];
    let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
    for (const [x, z] of pts) {
      const pa = x * a[0] + z * a[1];
      const pb = x * b[0] + z * b[1];
      minA = Math.min(minA, pa); maxA = Math.max(maxA, pa);
      minB = Math.min(minB, pb); maxB = Math.max(maxB, pb);
    }
    const area = (maxA - minA) * (maxB - minB);
    if (area >= best.area) continue;
    const ca = (minA + maxA) / 2;
    const cb = (minB + maxB) / 2;
    const center: P = [ca * a[0] + cb * b[0], ca * a[1] + cb * b[1]];
    const ha = (maxA - minA) / 2;
    const hb = (maxB - minB) / 2;
    best = ha >= hb
      ? { area, center, longAxis: a, shortAxis: b, halfL: ha, halfW: hb }
      : { area, center, longAxis: b, shortAxis: a, halfL: hb, halfW: ha };
  }
  return best;
}

function signedArea(ring: P[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % ring.length];
    a += x0 * z1 - x1 * z0;
  }
  return a / 2;
}
