// Splines as curves (for drawing and sweeping) and as filled 2D shapes (for extruding), plus the sweep mesh.

import * as THREE from 'three';

const TAU = Math.PI * 2;

// fonts: { name: THREE.Font }, filled in by the app (fonts are big, so tests can skip them).
export const fonts = {};

export function textShapes(v) {
  const font = fonts[v.font] || Object.values(fonts)[0];
  if (!font || !v.text) return [];
  const shapes = font.generateShapes(String(v.text), v.size);
  // align horizontally, centre vertically on the cap height
  let lo = Infinity, hi = -Infinity, ylo = Infinity, yhi = -Infinity;
  for (const s of shapes) for (const p of s.getPoints(4)) { lo = Math.min(lo, p.x); hi = Math.max(hi, p.x); ylo = Math.min(ylo, p.y); yhi = Math.max(yhi, p.y); }
  if (!isFinite(lo)) return shapes;
  const dx = v.align === 'left' ? -lo : v.align === 'right' ? -hi : -(lo + hi) / 2, dy = -(ylo + yhi) / 2;
  const shift = (path) => { for (const c of path.curves) for (const k of ['v0', 'v1', 'v2', 'v3']) if (c[k]) { c[k].x += dx; c[k].y += dy; } };
  for (const s of shapes) { shift(s); for (const h of s.holes) shift(h); }
  return shapes;
}

// Closed 2D shapes in the XY plane, or [] for splines that are open curves (helix).
export function splineShapes(type, v) {
  if (type === 'circle') { const s = new THREE.Shape(); s.absarc(0, 0, v.radius, 0, TAU, false); return [s]; }
  if (type === 'rectangle') {
    const w = v.w / 2, h = v.h / 2, r = Math.min(w, h) * v.round, s = new THREE.Shape();
    s.moveTo(-w + r, -h); s.lineTo(w - r, -h); if (r) s.absarc(w - r, -h + r, r, -Math.PI / 2, 0);
    s.lineTo(w, h - r); if (r) s.absarc(w - r, h - r, r, 0, Math.PI / 2);
    s.lineTo(-w + r, h); if (r) s.absarc(-w + r, h - r, r, Math.PI / 2, Math.PI);
    s.lineTo(-w, -h + r); if (r) s.absarc(-w + r, -h + r, r, Math.PI, Math.PI * 1.5);
    return [s];
  }
  if (type === 'star' || type === 'polygon') {
    const n = type === 'star' ? v.points * 2 : v.sides, s = new THREE.Shape();
    for (let i = 0; i < n; i++) {
      const a = Math.PI / 2 + (i / n) * TAU, r = type === 'star' ? (i % 2 ? v.inner : v.outer) : v.radius;
      i ? s.lineTo(Math.cos(a) * r, Math.sin(a) * r) : s.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    s.closePath();
    return [s];
  }
  if (type === 'text') return textShapes(v);
  return [];
}

// Curves as point lists: [{ pts: Vector3[], closed }]. One entry per outline (text has many).
export function splineCurves(type, v, detail = 64) {
  if (type === 'helix') {
    const n = Math.max(8, Math.round(detail * v.turns)), pts = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n, a = t * v.turns * TAU, r = v.r0 + (v.r1 - v.r0) * t;
      pts.push(new THREE.Vector3(Math.cos(a) * r, t * v.height - v.height / 2, Math.sin(a) * r));
    }
    return [{ pts, closed: false }];
  }
  const out = [];
  for (const s of splineShapes(type, v)) {
    const ring = (path) => { const p = path.getPoints(Math.max(2, detail / 4)); if (p.length > 2 && p[0].distanceTo(p[p.length - 1]) < 1e-6) p.pop(); return p.map((q) => new THREE.Vector3(q.x, q.y, 0)); };
    out.push({ pts: ring(s), closed: true });
    for (const h of s.holes) out.push({ pts: ring(h), closed: true });
  }
  return out;
}

// Resamples a polyline to n evenly spaced points between fractions a and b of its length.
export function resample(pts, closed, n, a = 0, b = 1) {
  const P = closed ? [...pts, pts[0]] : pts, len = [0];
  for (let i = 1; i < P.length; i++) len.push(len[i - 1] + P[i].distanceTo(P[i - 1]));
  const L = len[len.length - 1], out = [];
  if (L <= 0) return pts.map((p) => p.clone());
  let j = 1;
  for (let i = 0; i < n; i++) {
    const d = (a + (b - a) * (n === 1 ? 0 : i / (n - 1))) * L;
    while (j < len.length - 1 && len[j] < d) j++;
    while (j > 1 && len[j - 1] > d) j--;
    const t = (d - len[j - 1]) / Math.max(1e-9, len[j] - len[j - 1]);
    out.push(P[j - 1].clone().lerp(P[j], Math.min(1, Math.max(0, t))));
  }
  return out;
}

// Sweeps a closed 2D profile (Vector2[]) along a 3D path. Frames are carried along with parallel transport so the profile does not flip.
export function sweepGeometry(profile, path, closedPath, v) {
  const a = v.start / 100, b = Math.max(a + 1e-4, v.end / 100);
  const full = closedPath && a <= 0 && b >= 1;
  const n = Math.max(2, Math.round(v.segs * (b - a)) + 1);
  let C = resample(path, closedPath, n, a, b);
  if (full) C = C.slice(0, -1);
  const m = C.length, T = [], N = [], B = [];
  for (let i = 0; i < m; i++) {
    const prev = C[full ? (i - 1 + m) % m : Math.max(0, i - 1)], next = C[full ? (i + 1) % m : Math.min(m - 1, i + 1)];
    T.push(next.clone().sub(prev).normalize());
  }
  const t0 = T[0], ref = Math.abs(t0.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  N.push(new THREE.Vector3().crossVectors(ref, t0).cross(t0).normalize().negate());
  for (let i = 1; i < m; i++) {
    const q = new THREE.Quaternion().setFromUnitVectors(T[i - 1], T[i]);
    N.push(N[i - 1].clone().applyQuaternion(q).normalize());
  }
  for (let i = 0; i < m; i++) B.push(new THREE.Vector3().crossVectors(T[i], N[i]));
  const k = profile.length, pos = [], idx = [];
  for (let i = 0; i < m; i++) {
    const u = m === 1 ? 0 : i / (m - 1), sc = v.profileScale * (1 + (v.endScale - 1) * u), tw = (v.twist * Math.PI / 180) * u, cs = Math.cos(tw), sn = Math.sin(tw);
    for (let j = 0; j < k; j++) {
      const x = (profile[j].x * cs - profile[j].y * sn) * sc, y = (profile[j].x * sn + profile[j].y * cs) * sc;
      pos.push(C[i].x + N[i].x * x + B[i].x * y, C[i].y + N[i].y * x + B[i].y * y, C[i].z + N[i].z * x + B[i].z * y);
    }
  }
  const rings = full ? m : m - 1;
  for (let i = 0; i < rings; i++) for (let j = 0; j < k; j++) {
    const i2 = (i + 1) % m, j2 = (j + 1) % k, A = i * k + j, Bq = i * k + j2, Cq = i2 * k + j2, D = i2 * k + j;
    idx.push(A, D, Bq, Bq, D, Cq);
  }
  if (v.caps && !full) {
    const tris = THREE.ShapeUtils.triangulateShape(profile, []);
    const cap = (ring, flip) => {
      const base = pos.length / 3;
      for (let j = 0; j < k; j++) pos.push(pos[(ring * k + j) * 3], pos[(ring * k + j) * 3 + 1], pos[(ring * k + j) * 3 + 2]);
      for (const t of tris) flip ? idx.push(base + t[0], base + t[1], base + t[2]) : idx.push(base + t[0], base + t[2], base + t[1]);
    };
    const ccw = THREE.ShapeUtils.isClockWise(profile) ? 1 : 0;
    cap(0, !ccw); cap(m - 1, !!ccw);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
