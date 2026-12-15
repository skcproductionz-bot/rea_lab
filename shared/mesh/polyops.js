// Polygon modelling operations on a Geo (points + polygons that index into them).
// Each operation takes a mesh and a selection and returns { geo, sel }: a new mesh (positions only)
// and the selection that makes sense afterwards, so a tool can keep working on the result.
// Faces are numbered by their index in geo.prims, edges are 'a-b' strings with a < b.

import { Geo } from '../core/geometry.js';

export const edgeKey = (a, b) => (a < b ? a + '-' + b : b + '-' + a);
export const parseEdge = (k) => k.split('-').map(Number);

const P3 = (P, i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

function build(points, prims) {
  const g = new Geo();
  for (const p of points) g.addPoint(p[0], p[1], p[2]);
  g.prims = prims;
  return g;
}
const pointsOf = (g) => Array.from({ length: g.np }, (_, i) => P3(g.attrs.P.data, i));

export function faceNormal(P, pr) {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < pr.length; i++) {
    const a = pr[i] * 3, b = pr[(i + 1) % pr.length] * 3;
    nx += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]);
    ny += (P[a + 2] - P[b + 2]) * (P[a] + P[b]);
    nz += (P[a] - P[b]) * (P[a + 1] + P[b + 1]);
  }
  return norm([nx, ny, nz]);
}
export function faceCenter(P, pr) {
  const c = [0, 0, 0];
  for (const i of pr) { c[0] += P[i * 3] / pr.length; c[1] += P[i * 3 + 1] / pr.length; c[2] += P[i * 3 + 2] / pr.length; }
  return c;
}

// Every edge of the mesh with the faces that use it.
export function edgeFaces(g) {
  const m = new Map();
  g.prims.forEach((pr, f) => pr.forEach((a, i) => { const k = edgeKey(a, pr[(i + 1) % pr.length]); if (!m.has(k)) m.set(k, []); m.get(k).push(f); }));
  return m;
}

// Points used by a selection of faces or edges, for moving components.
export function pointsOfFaces(g, faces) { const s = new Set(); for (const f of faces) for (const i of g.prims[f] || []) s.add(i); return s; }
export function pointsOfEdges(edges) { const s = new Set(); for (const e of edges) for (const i of parseEdge(e)) s.add(i); return s; }

// Extrude: pulls the selected faces out along their averaged normals and builds side walls.
// Connected faces extrude together, so their shared edges get no walls.
export function extrude(g, faces, dist = 0.3) {
  const P = g.attrs.P.data, pts = pointsOf(g), sel = new Set(faces), prims = g.prims.map((p) => p.slice());
  const dup = new Map(), nAcc = new Map();
  for (const f of sel) {
    const n = faceNormal(P, g.prims[f]);
    for (const i of g.prims[f]) { const a = nAcc.get(i) || [0, 0, 0]; nAcc.set(i, add(a, n)); }
  }
  for (const [i, n] of nAcc) { dup.set(i, pts.length); pts.push(add(pts[i], mul(norm(n), dist))); }
  // Boundary edges of the selected region keep the direction the face walks them in.
  const count = new Map();
  for (const f of sel) g.prims[f].forEach((a, k) => { const b = g.prims[f][(k + 1) % g.prims[f].length], key = edgeKey(a, b); count.set(key, (count.get(key) || 0) + 1); });
  for (const f of sel) {
    const pr = g.prims[f];
    pr.forEach((a, k) => {
      const b = pr[(k + 1) % pr.length];
      if (count.get(edgeKey(a, b)) === 1) prims.push([a, b, dup.get(b), dup.get(a)]);
    });
    prims[f] = pr.map((i) => dup.get(i));
  }
  return { geo: build(pts, prims), sel: [...sel] };
}

// Inset: shrinks each selected face towards its centre and rings it with new faces.
export function inset(g, faces, amount = 0.2) {
  const P = g.attrs.P.data, pts = pointsOf(g), prims = g.prims.map((p) => p.slice());
  const t = Math.min(Math.max(amount, 0), 0.99);
  for (const f of faces) {
    const pr = g.prims[f], c = faceCenter(P, pr), inner = pr.map((i) => { pts.push(add(pts[i], mul(sub(c, pts[i]), t))); return pts.length - 1; });
    pr.forEach((a, k) => { const n = (k + 1) % pr.length; prims.push([a, pr[n], inner[n], inner[k]]); });
    prims[f] = inner;
  }
  return { geo: build(pts, prims), sel: [...faces] };
}

// Bevel (chamfer): replaces each selected edge with a narrow face, cutting `width` into the faces beside it.
// Corners where bevels meet are closed with new polygons.
export function bevel(g, edges, width = 0.1) {
  const P = g.attrs.P.data, pts = pointsOf(g), sel = new Set(edges);
  const touched = new Set(); for (const e of sel) for (const i of parseEdge(e)) touched.add(i);
  const slideIds = new Map();
  const slide = (v, u) => {
    const k = v + '>' + u;
    if (!slideIds.has(k)) { const d = sub(pts[u], pts[v]), l = len(d); pts.push(add(pts[v], mul(d, Math.min(width, l * 0.45) / (l || 1)))); slideIds.set(k, pts.length - 1); }
    return slideIds.get(k);
  };
  // Pass 1: corners that sit next to a selected edge decide which slide points exist.
  const plan = g.prims.map((pr) => pr.map((v, k) => {
    if (!touched.has(v)) return null;
    const prev = pr[(k - 1 + pr.length) % pr.length], next = pr[(k + 1) % pr.length];
    const sp = sel.has(edgeKey(prev, v)), sn = sel.has(edgeKey(v, next));
    if (sp && sn) { const d = add(norm(sub(pts[prev], pts[v])), norm(sub(pts[next], pts[v]))); pts.push(add(pts[v], mul(d, width))); return { both: pts.length - 1 }; }
    if (sp) return { one: slide(v, next) };
    if (sn) return { one: slide(v, prev) };
    return { none: [prev, next] };
  }));
  const prims = [], cornerOf = new Map();
  g.prims.forEach((pr, f) => {
    const out = [];
    pr.forEach((v, k) => {
      const p = plan[f][k];
      let ids;
      if (!p) ids = [v];
      else if (p.both != null) ids = [p.both];
      else if (p.one != null) ids = [p.one];
      else {
        const a = slideIds.get(v + '>' + p.none[0]), b = slideIds.get(v + '>' + p.none[1]);
        ids = a == null && b == null ? [v] : [a ?? v, b ?? v];
      }
      cornerOf.set(f + ':' + v, ids);
      for (const id of ids) if (out[out.length - 1] !== id) out.push(id);
    });
    if (out.length > 1 && out[0] === out[out.length - 1]) out.pop();
    prims.push(out);
  });
  // One new face per selected edge, joining the cut points on its two sides.
  const ef = edgeFaces(g), newFaces = [];
  for (const e of sel) {
    const fs = ef.get(e);
    if (!fs || fs.length !== 2) continue;
    const [v, w] = parseEdge(e);
    // Face A walks v->w, face B walks w->v.
    const walks = (f, a, b) => { const pr = g.prims[f], k = pr.indexOf(a); return pr[(k + 1) % pr.length] === b; };
    const [A, B] = walks(fs[0], v, w) ? fs : [fs[1], fs[0]];
    const ca = (f, x) => { const ids = cornerOf.get(f + ':' + x); return ids[ids.length === 1 ? 0 : x === v ? ids.length - 1 : 0]; };
    const q = [ca(A, w), ca(A, v), ca(B, v), ca(B, w)];
    newFaces.push(prims.length);
    prims.push(q.filter((x, i) => q.indexOf(x) === i));
  }
  // Close any holes left at corners: every directed edge needs a partner walking the other way.
  const half = new Map(), boundaryBefore = new Set();
  for (const [k, fs] of ef) if (fs.length === 1) boundaryBefore.add(k);
  for (const pr of prims) pr.forEach((a, i) => half.set(a + '>' + pr[(i + 1) % pr.length], true));
  const nextOf = new Map();
  for (const pr of prims) pr.forEach((a, i) => {
    const b = pr[(i + 1) % pr.length];
    if (half.has(b + '>' + a)) return;
    if (a < g.np && b < g.np && boundaryBefore.has(edgeKey(a, b))) return;
    nextOf.set(b, a);
  });
  const seen = new Set();
  for (const start of nextOf.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let v = start;
    while (v != null && !seen.has(v) && loop.length < 64) { seen.add(v); loop.push(v); v = nextOf.get(v); }
    if (v === start && loop.length >= 3) prims.push(loop);
  }
  const clean = prims.filter((p) => p.length >= 3);
  return compact(build(pts, clean), newFaces.filter((f) => prims[f].length >= 3).map((f) => clean.indexOf(prims[f])));
}

// Loop cut: splits the ring of quads that crosses `edge`, adding a new edge loop at fraction t across each one.
export function loopCut(g, edge, t = 0.5) {
  const pts = pointsOf(g), ef = edgeFaces(g), prims = g.prims.map((p) => p.slice());
  const cuts = new Map(); // edge key -> new point
  const cutPoint = (a, b) => {
    const k = a + '>' + b, r = b + '>' + a;
    if (cuts.has(k)) return cuts.get(k);
    if (cuts.has(r)) return cuts.get(r);
    pts.push(add(pts[a], mul(sub(pts[b], pts[a]), t))); cuts.set(k, pts.length - 1); return pts.length - 1;
  };
  const done = new Set(), newEdges = [];
  const walk = (startEdge, fromFace) => {
    let [a, b] = startEdge, face = fromFace;
    while (face != null && !done.has(face)) {
      const pr = g.prims[face];
      if (pr.length !== 4) break;
      done.add(face);
      const k = pr.indexOf(a), dirFwd = pr[(k + 1) % 4] === b;
      // The opposite edge of the quad, walked so it lines up with a->b.
      const c = pr[(k + (dirFwd ? 3 : 1)) % 4], d = pr[(k + 2) % 4];
      const m1 = cutPoint(a, b), m2 = cutPoint(c, d);
      newEdges.push(edgeKey(m1, m2));
      // Replace the quad with two quads.
      if (dirFwd) prims[face] = [a, m1, m2, c], prims.push([m1, b, d, m2]);
      else prims[face] = [a, c, m2, m1], prims.push([m1, m2, d, b]);
      const nf = (ef.get(edgeKey(c, d)) || []).find((f) => f !== face);
      a = c; b = d; face = nf;
    }
  };
  const [a, b] = parseEdge(edge), fs = ef.get(edgeKey(a, b)) || [];
  if (fs[0] != null) walk([a, b], fs[0]);
  if (fs[1] != null) walk([a, b], fs[1]);
  // Faces next to the cut that are not quads (e.g. a triangle that stopped the ring) get the new point in their outline.
  for (const [k, id] of cuts) {
    const [x, y] = k.split('>').map(Number);
    for (const f of ef.get(edgeKey(x, y)) || []) {
      if (done.has(f)) continue;
      const pr = prims[f], i = pr.indexOf(x), j = pr.indexOf(y);
      if (i < 0 || j < 0 || pr.includes(id)) continue;
      if ((i + 1) % pr.length === j) pr.splice(i + 1, 0, id); else if ((j + 1) % pr.length === i) pr.splice(j + 1, 0, id);
    }
  }
  return { geo: build(pts, prims), sel: newEdges };
}

export function deleteFaces(g, faces) {
  const s = new Set(faces);
  return compact(build(pointsOf(g), g.prims.filter((_, f) => !s.has(f))), []);
}

// Drops points no polygon uses and renumbers; `sel` is a list of face indices that survives unchanged.
export function compact(g, sel) {
  const used = new Map(), pts = pointsOf(g), out = [];
  const prims = g.prims.map((pr) => pr.map((i) => { if (!used.has(i)) { used.set(i, out.length); out.push(pts[i]); } return used.get(i); }));
  return { geo: build(out, prims), sel };
}

// Edges of a face list as keys, for showing a face selection as edges.
export function edgesOfFaces(g, faces) { const s = new Set(); for (const f of faces) { const pr = g.prims[f]; pr.forEach((a, i) => s.add(edgeKey(a, pr[(i + 1) % pr.length]))); } return s; }

// Edge loop: from one edge, keeps walking straight through four-edge points in both directions.
export function edgeLoop(g, edge) {
  const ef = edgeFaces(g), at = new Map();
  for (const k of ef.keys()) for (const i of parseEdge(k)) { if (!at.has(i)) at.set(i, []); at.get(i).push(k); }
  const out = new Set([edge]);
  const go = (a, b) => {
    for (let guard = 0; guard < 10000; guard++) {
      const es = at.get(b) || [];
      if (es.length !== 4) return;
      const fs = new Set(ef.get(edgeKey(a, b)));
      const nxt = es.find((k) => k !== edgeKey(a, b) && !(ef.get(k) || []).some((f) => fs.has(f)));
      if (!nxt || out.has(nxt)) return;
      out.add(nxt);
      const [x, y] = parseEdge(nxt);
      [a, b] = x === b ? [x, y] : [y, x];
    }
  };
  const [a, b] = parseEdge(edge);
  go(a, b); go(b, a);
  return [...out];
}
