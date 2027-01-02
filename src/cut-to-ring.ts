// A model's triangles cut to a convex outline in the flat (x, z of the piece's frame; y is
// up): the part inside, closed. Manifold-3d's own boolean leaves the cut faces of the rebuilt
// Hamburg roofs wrongly triangulated (overlapping, over air), so the cut is done here, triangle
// by triangle: each against the outline's sides one after the other. A corner made on a mesh
// edge is computed once for that edge, so the two triangles sharing the edge share it, and a
// corner of the outline is one point for every triangle meeting there: the cut surface stays
// watertight, whatever thin triangles the model has. Its open rims along the outline are
// chained into loops and capped by ear clipping in which every rim point stays a corner (flat
// ears included: the merge's read-back flattens those). Null where it can't be done (a rim the
// triangles around its corners don't settle, or one that can't be clipped): the caller cuts
// another way.

import type { Pt } from './pieces';

// Whether an outline (x, z, either way round) is convex: every side has the rest of it inside
// or on the side. (The ring's last point is its first again, as the selection's rings come.)
export function convex(ring: Pt[]): boolean {
  let twice = 0;
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [ring[i], ring[(i + 1) % ring.length]];
    twice += a[0] * b[1] - b[0] * a[1];
  }
  const sgn = twice > 0 ? 1 : -1;
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [ring[i], ring[(i + 1) % ring.length]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len <= 0) continue;
    const [ux, uz] = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    for (const p of ring) if (sgn * (ux * (p[1] - a[1]) - uz * (p[0] - a[0])) < -1e-7) return false;
  }
  return true;
}

// A corner of a clipped triangle as it goes through the sides: its point and the key the
// triangles are known by (the three coordinates as written).
interface Vtx {
  p: [number, number, number];
  k: string;
}

// A rim loop along the outline (its points in order as the surface walks it, each with its way
// along the outline), capped: the cap's triangles as corners of the loop, wound as the loop
// goes, so that they run against the surface's open edges. Every point stays a corner. Null
// where the loop can't be clipped: a corner turned the wrong way with nothing to clip.
function capLoop(loop: [number, number, number, number, string][]): [number, number, number][] | null {
  const n = loop.length;
  if (n < 3) return null;
  const P: [number, number][] = loop.map((v) => [v[3], v[1]]);
  let area = 0;
  for (let i = 0; i < n; i++) {
    const [a, b] = [P[i], P[(i + 1) % n]];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const out: [number, number, number][] = [];
  // Flat all over (a corridor of no width): fanned, each point a corner of one triangle at least.
  if (Math.abs(area) < 1e-18) {
    for (let i = 1; i + 1 < n; i++) out.push([0, i, i + 1]);
    return out;
  }
  const ccw = area > 0;
  const cross = (a: number, b: number, c: number) => (P[b][0] - P[a][0]) * (P[c][1] - P[a][1]) - (P[b][1] - P[a][1]) * (P[c][0] - P[a][0]);
  const len = (p: number, q: number) => Math.hypot(P[p][0] - P[q][0], P[p][1] - P[q][1]) || 1;
  // A point's signed distance to a side of a triangle, the way round the loop goes.
  const dist = (p: number, q: number, x: number, y: number) => (ccw ? 1 : -1) * ((P[q][0] - P[p][0]) * (y - P[p][1]) - (P[q][1] - P[p][1]) * (x - P[p][0])) / len(p, q);
  const alive = loop.map(() => true);
  let left = n;
  const prevOf = (i: number) => {
    let k = i;
    do k = (k + n - 1) % n;
    while (!alive[k]);
    return k;
  };
  const nextOf = (i: number) => {
    let k = i;
    do k = (k + 1) % n;
    while (!alive[k]);
    return k;
  };
  for (let guard = 0; left > 3 && guard < 8 * n; guard++) {
    let best = -1;
    let bestQ = 0;
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      const [a, b] = [prevOf(i), nextOf(i)];
      const cr = cross(a, i, b);
      // A corner turned outward (for the loop's way round), or flat: nothing to clip while
      // a turned one is left.
      if (ccw ? cr <= 1e-12 : cr >= -1e-12) continue;
      // Only what lies in the ear's box can be in its way.
      const [x0, x1] = [Math.min(P[a][0], P[i][0], P[b][0]) - 1e-7, Math.max(P[a][0], P[i][0], P[b][0]) + 1e-7];
      const [y0, y1] = [Math.min(P[a][1], P[i][1], P[b][1]) - 1e-7, Math.max(P[a][1], P[i][1], P[b][1]) + 1e-7];
      let blocked = false;
      for (let j = 0; j < n && !blocked; j++) {
        // No other point of the loop strictly inside the ear (a point within a few float
        // steps of a side counts as on it).
        if (!alive[j] || j === a || j === i || j === b) continue;
        if (P[j][0] < x0 || P[j][0] > x1 || P[j][1] < y0 || P[j][1] > y1) continue;
        const d = [dist(a, i, P[j][0], P[j][1]), dist(i, b, P[j][0], P[j][1]), dist(b, a, P[j][0], P[j][1])];
        if (d.every((v) => v > 1e-7)) blocked = true;
      }
      if (blocked) continue;
      // No edge of the loop through the ear: one with both ends on the ear's sides and its
      // middle inside (a chord: the rim runs through the ear), or one crossing a side.
      for (let p = 0; p < n && !blocked; p++) {
        if (!alive[p]) continue;
        const q = nextOf(p);
        if (p === a || p === i || p === b || q === a || q === i || q === b) continue;
        if (Math.max(P[p][0], P[q][0]) < x0 || Math.min(P[p][0], P[q][0]) > x1 || Math.max(P[p][1], P[q][1]) < y0 || Math.min(P[p][1], P[q][1]) > y1) continue;
        const [mx, my] = [(P[p][0] + P[q][0]) / 2, (P[p][1] + P[q][1]) / 2];
        if (dist(a, i, mx, my) > 1e-7 && dist(i, b, mx, my) > 1e-7 && dist(b, a, mx, my) > 1e-7) {
          blocked = true;
          break;
        }
        for (const [u, v] of [[a, i], [i, b], [b, a]]) {
          const d1 = cross(u, v, p), d2 = cross(u, v, q), d3 = cross(p, q, u), d4 = cross(p, q, v);
          if ((d1 > 0) !== (d2 > 0) && (d3 > 0) !== (d4 > 0) && Math.min(Math.abs(d1), Math.abs(d2), Math.abs(d3), Math.abs(d4)) > 1e-9 * len(u, v) * len(p, q)) blocked = true;
        }
      }
      if (blocked) continue;
      // The fattest ear (its area over the squares of its sides): the clip that leaves the
      // rest of the loop in the best shape.
      const quality = Math.abs(cr) / (len(a, i) ** 2 + len(b, i) ** 2 + 1e-30);
      if (quality > bestQ) [bestQ, best] = [quality, i];
    }
    const rest: number[] = [];
    for (let i = 0; i < n; i++) if (alive[i]) rest.push(i);
    if (best < 0) {
      // Nothing left to clip but a corridor of no width (the rim went along a line and back,
      // or turned on itself within a float step): fanned flat.
      let restArea = 0;
      for (let k = 0; k < rest.length; k++) {
        const [p, q] = [P[rest[k]], P[rest[(k + 1) % rest.length]]];
        restArea += p[0] * q[1] - q[0] * p[1];
      }
      if (Math.abs(restArea) > 1e-6 || rest.length < 3) return null;
      for (let k = 1; k + 1 < rest.length; k++) out.push([rest[0], rest[k], rest[k + 1]]);
      return out;
    }
    // Points of the loop still alive that lie on the ear's base: the ear is fanned over them,
    // so every point of the rim stays a corner (the shell's faces end at each).
    const [ba, bb] = [prevOf(best), nextOf(best)];
    const [dx, dy] = [P[bb][0] - P[ba][0], P[bb][1] - P[ba][1]];
    const base2 = dx * dx + dy * dy || 1;
    const onBase: number[] = [];
    for (let j = 0; j < n; j++) {
      if (!alive[j] || j === ba || j === bb || j === best) continue;
      const t = ((P[j][0] - P[ba][0]) * dx + (P[j][1] - P[ba][1]) * dy) / base2;
      if (t <= 1e-9 || t >= 1 - 1e-9) continue;
      if (Math.hypot(P[j][0] - P[ba][0] - t * dx, P[j][1] - P[ba][1] - t * dy) <= 1e-4) onBase.push(j);
    }
    onBase.sort((u, v) => (P[u][0] - P[ba][0]) * dx + (P[u][1] - P[ba][1]) * dy - ((P[v][0] - P[ba][0]) * dx + (P[v][1] - P[ba][1]) * dy));
    const chain = [ba, ...onBase, bb];
    for (let k = 0; k + 1 < chain.length; k++) out.push([chain[k], best, chain[k + 1]]);
    alive[best] = false;
    left--;
  }
  const last: number[] = [];
  for (let i = 0; i < n; i++) if (alive[i]) last.push(i);
  if (left !== 3) return null;
  out.push([last[0], last[1], last[2]]);
  return out;
}

// The cut. `t`: a model's triangles (x, y up, z); `ring`: the outline in (x, z), convex. The
// triangles of the part inside, closed; null where the rims can't be followed or capped.
export function cutToRing(t: Float32Array, ring: Pt[]): Float32Array | null {
  // The outline's sides without the ones of no length, with the way along the outline each
  // starts at; inside is where every side's cross product has the outline's sign.
  const sides: { a: Pt; ux: number; uz: number; s0: number }[] = [];
  let way = 0;
  let twice = 0;
  const corners = ring.filter((p, i) => i === ring.length - 1 || p[0] !== ring[i + 1][0] || p[1] !== ring[i + 1][1]);
  for (let i = 0; i < corners.length; i++) {
    const [a, b] = [corners[i], corners[(i + 1) % corners.length]];
    twice += a[0] * b[1] - b[0] * a[1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len <= 0) continue;
    sides.push({ a, ux: (b[0] - a[0]) / len, uz: (b[1] - a[1]) / len, s0: way });
    way += len;
  }
  if (sides.length < 3) return null;
  const sgn = twice > 0 ? 1 : -1;
  // The distance (millimetres) of a point from a side's line, positive inside.
  const side = (s: { a: Pt; ux: number; uz: number; s0: number }, p: number[]) => sgn * (s.ux * (p[2] - s.a[1]) - s.uz * (p[0] - s.a[0]));
  // A corner made on a segment, once for the segment: its two triangles share it.
  const made = new Map<string, Vtx>();
  const key = (p: number[]) => p.join(',');
  const out: number[] = [];
  // The surface's edges on the outline's sides: where they start, where they go, the side,
  // and the triangle carrying the edge.
  const rim: [Vtx, Vtx, number, number][] = [];
  const R = Math.fround;
  for (let i = 0; i < t.length; i += 9) {
    const T: [number, number, number][] = [[t[i], t[i + 1], t[i + 2]], [t[i + 3], t[i + 4], t[i + 5]], [t[i + 6], t[i + 7], t[i + 8]]];
    let poly: Vtx[] = T.map((p) => ({ p, k: key(p) }));
    const first = sides.map((s) => T.map((p) => side(s, p)));
    for (let si = 0; si < sides.length && poly.length >= 3; si++) {
      // The polygon only shrinks: a side the triangle lies inside altogether is left alone.
      if (first[si].every((d) => d >= 0)) continue;
      const s = sides[si];
      const d = poly.map((v) => side(s, v.p));
      const next: Vtx[] = [];
      for (let a = 0; a < poly.length; a++) {
        const b = (a + 1) % poly.length;
        const [P, Q] = [poly[a], poly[b]];
        if (d[a] >= 0) next.push(P);
        if ((d[a] >= 0) === (d[b] >= 0)) continue;
        // The corner where P-Q meets the side.
        const k = si + '|' + (P.k < Q.k ? P.k + '|' + Q.k : Q.k + '|' + P.k);
        let c = made.get(k);
        if (!c) {
          const f = d[a] / (d[a] - d[b]);
          c = { p: [R(P.p[0] + f * (Q.p[0] - P.p[0])), R(P.p[1] + f * (Q.p[1] - P.p[1])), R(P.p[2] + f * (Q.p[2] - P.p[2]))], k: '' };
          // A corner of the outline: one point for every triangle that meets there.
          const v = corners.findIndex((r) => Math.abs(r[0] - c!.p[0]) < 1e-4 && Math.abs(r[1] - c!.p[2]) < 1e-4);
          if (v >= 0) {
            const have = made.get('corner ' + v);
            if (have) c = have;
            else made.set('corner ' + v, c);
          }
          c.k = key(c.p);
          made.set(k, c);
        }
        next.push(c);
      }
      poly = next;
    }
    if (poly.length < 3) continue;
    // The final polygon's edges lying on a side of the outline: rim segments (a later side
    // may have cut away what an earlier one laid on its line, so only now), each with the fan
    // triangle of the polygon that carries it: the edge from the a-th corner is the a-th
    // triangle's, but the closing one, which is the last triangle's.
    for (let a = 0; a < poly.length; a++) {
      const b = (a + 1) % poly.length;
      const [P, Q] = [poly[a], poly[b]];
      if (P.k === Q.k) continue;
      for (let si = 0; si < sides.length; si++) {
        if (Math.abs(side(sides[si], P.p)) >= 2e-5 || Math.abs(side(sides[si], Q.p)) >= 2e-5) continue;
        rim.push([P, Q, si, out.length / 9 + (a === 0 ? 0 : b === 0 ? poly.length - 3 : a - 1)]);
        break;
      }
    }
    for (let a = 1; a + 1 < poly.length; a++) for (const v of [poly[0], poly[a], poly[a + 1]]) out.push(v.p[0], v.p[1], v.p[2]);
  }
  if (!out.length) return new Float32Array(0);
  // The rims chained into loops. A corner of the outline lying on the surface is passed more
  // than once (the surface, cut away around it, touches itself there): which way on is which
  // is read off the triangles around the corner, joined along the edges they share.
  const byStart = new Map<string, [Vtx, Vtx, number, number][]>();
  for (const seg of rim) {
    const l = byStart.get(seg[0].k);
    if (l) l.push(seg);
    else byStart.set(seg[0].k, [seg]);
  }
  const byCorner = new Map<string, number[]>();
  for (let i = 0; i < out.length; i += 9) {
    for (const c of [0, 3, 6]) {
      const k = key([out[i + c], out[i + c + 1], out[i + c + 2]]);
      const l = byCorner.get(k);
      if (l) l.push(i / 9);
      else byCorner.set(k, [i / 9]);
    }
  }
  const cornersOf = (ti: number) => [0, 3, 6].map((c) => key([out[ti * 9 + c], out[ti * 9 + c + 1], out[ti * 9 + c + 2]]));
  // The way on from a segment: the segment starting where it ended, in the fan of triangles
  // its own triangle belongs to around that corner.
  const wayOn = (seg: [Vtx, Vtx, number, number]): [Vtx, Vtx, number, number] | null => {
    const l = byStart.get(seg[1].k);
    if (!l) return null;
    if (l.length === 1) return l[0];
    const tris = byCorner.get(seg[1].k) ?? [];
    const parent = new Map(tris.map((t) => [t, t]));
    const find = (t: number): number => (parent.get(t) === t ? t : find(parent.get(t)!));
    const byEdge = new Map<string, number>();
    for (const t of tris) {
      for (const k of cornersOf(t)) {
        if (k === seg[1].k) continue;
        const e = seg[1].k < k ? seg[1].k + '|' + k : k + '|' + seg[1].k;
        const o = byEdge.get(e);
        if (o !== undefined) parent.set(find(o), find(t));
        else byEdge.set(e, t);
      }
    }
    const fan = find(seg[3]);
    const cands = l.filter((s2) => tris.includes(s2[3]) && find(s2[3]) === fan);
    return cands.length === 1 ? cands[0] : null;
  };
  const done = new Set<[Vtx, Vtx, number, number]>();
  for (const start of rim) {
    if (done.has(start)) continue;
    const loop: [number, number, number, number, string][] = [];
    const sideOf = new Map<string, number>();
    let seg: [Vtx, Vtx, number, number] | null = start;
    let guard = 0;
    while (seg && !done.has(seg)) {
      done.add(seg);
      const p = seg[0].p;
      sideOf.set(seg[0].k, seg[2]);
      loop.push([p[0], p[1], p[2], 0, seg[0].k]);
      seg = wayOn(seg);
      if (guard++ > rim.length + 1) return null;
    }
    if (!seg || seg !== start) return null;
    // Each point with its way along the boundary; a loop crossing the outline's first corner
    // continues past the perimeter's end.
    loop.forEach((v) => {
      const s = sides[sideOf.get(v[4])!];
      v[3] = s.s0 + (v[0] - s.a[0]) * s.ux + (v[2] - s.a[1]) * s.uz;
    });
    for (let k = 1; k < loop.length; k++) {
      if (loop[k][3] < loop[k - 1][3] - way / 2) for (let j = k; j < loop.length; j++) loop[j][3] += way;
    }
    // The cap goes the other way round than the surface's open edges.
    const rev = loop.slice().reverse();
    const ears = capLoop(rev);
    if (!ears) return null;
    for (const [a, b, c] of ears) for (const v of [rev[a], rev[b], rev[c]]) out.push(v[0], v[1], v[2]);
  }
  return Float32Array.from(out);
}
