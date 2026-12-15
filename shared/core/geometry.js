// The geometry data model: points with named attributes, and polygons that index into the points.
// Every attribute is a flat array with `size` numbers per point (P has 3, pscale has 1).

export const DEFAULTS = { Cd: [1, 1, 1], pscale: 1, N: [0, 1, 0] };
export const VECTOR_ATTRS = new Set(['P', 'N', 'Cd', 'v', 'up', 'rest']);

export class Geo {
  constructor() {
    this.np = 0;
    this.attrs = { P: { size: 3, data: [] } };
    this.prims = [];
  }
  clone() {
    const g = new Geo();
    g.np = this.np;
    g.attrs = {};
    for (const k in this.attrs) { const a = this.attrs[k]; g.attrs[k] = { size: a.size, data: a.data.slice() }; }
    g.prims = this.prims.map((p) => p.slice());
    return g;
  }
  addPoint(x, y, z) { this.attrs.P.data.push(x, y, z); return this.np++; }
  // Returns the attribute, creating it filled with `def` if it is missing or a different size.
  ensure(name, size, def) {
    let a = this.attrs[name];
    if (a && a.size === size) return a;
    const d = new Array(this.np * size);
    for (let i = 0; i < this.np; i++) for (let c = 0; c < size; c++) d[i * size + c] = Array.isArray(def) ? def[c] : def;
    return (this.attrs[name] = { size, data: d });
  }
  get bounds() {
    const P = this.attrs.P.data, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < this.np; i++) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], P[i * 3 + c]); hi[c] = Math.max(hi[c], P[i * 3 + c]); }
    return { lo, hi };
  }
  triangles() {
    const t = [];
    for (const pr of this.prims) for (let k = 1; k < pr.length - 1; k++) t.push(pr[0], pr[k], pr[k + 1]);
    return t;
  }
}

// Smooth point normals: area-weighted average of polygon normals (Newell's method).
export function computeNormals(g) {
  const P = g.attrs.P.data, N = new Array(g.np * 3).fill(0);
  for (const pr of g.prims) {
    if (pr.length < 3) continue;
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < pr.length; i++) {
      const a = pr[i] * 3, b = pr[(i + 1) % pr.length] * 3;
      nx += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]);
      ny += (P[a + 2] - P[b + 2]) * (P[a] + P[b]);
      nz += (P[a] - P[b]) * (P[a + 1] + P[b + 1]);
    }
    for (const i of pr) { N[i * 3] += nx; N[i * 3 + 1] += ny; N[i * 3 + 2] += nz; }
  }
  for (let i = 0; i < g.np; i++) {
    const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]);
    if (l > 0) { N[i * 3] /= l; N[i * 3 + 1] /= l; N[i * 3 + 2] /= l; } else N[i * 3 + 1] = 1;
  }
  g.attrs.N = { size: 3, data: N };
  return g;
}

// Welds points that sit at the same position.
export function fuse(g, eps = 1e-5) {
  const P = g.attrs.P.data, map = new Map(), remap = new Array(g.np), keep = [];
  for (let i = 0; i < g.np; i++) {
    const k = Math.round(P[i * 3] / eps) + ',' + Math.round(P[i * 3 + 1] / eps) + ',' + Math.round(P[i * 3 + 2] / eps);
    if (map.has(k)) remap[i] = map.get(k);
    else { map.set(k, keep.length); remap[i] = keep.length; keep.push(i); }
  }
  const out = new Geo();
  out.np = keep.length;
  out.attrs = {};
  for (const n in g.attrs) {
    const a = g.attrs[n], d = [];
    for (const i of keep) for (let c = 0; c < a.size; c++) d.push(a.data[i * a.size + c]);
    out.attrs[n] = { size: a.size, data: d };
  }
  out.prims = g.prims.map((pr) => {
    const r = [];
    for (const i of pr) { const j = remap[i]; if (r[r.length - 1] !== j) r.push(j); }
    if (r.length > 1 && r[0] === r[r.length - 1]) r.pop();
    return r;
  }).filter((r) => r.length >= 3);
  return out;
}

// Keeps only points where alive[i] is truthy, dropping polygons that lose a point.
export function keepPoints(g, alive) {
  const remap = new Int32Array(g.np).fill(-1), keep = [];
  for (let i = 0; i < g.np; i++) if (alive[i]) { remap[i] = keep.length; keep.push(i); }
  const out = new Geo();
  out.np = keep.length;
  out.attrs = {};
  for (const n in g.attrs) {
    const a = g.attrs[n], d = new Array(keep.length * a.size);
    let o = 0;
    for (const i of keep) for (let c = 0; c < a.size; c++) d[o++] = a.data[i * a.size + c];
    out.attrs[n] = { size: a.size, data: d };
  }
  out.prims = g.prims.filter((pr) => pr.every((i) => remap[i] >= 0)).map((pr) => pr.map((i) => remap[i]));
  return out;
}

// Joins geometries; attributes missing from one input are filled with defaults.
export function merge(list) {
  const out = new Geo();
  out.attrs = {};
  const names = {};
  for (const g of list) for (const n in g.attrs) names[n] = g.attrs[n].size;
  for (const n in names) out.attrs[n] = { size: names[n], data: [] };
  for (const g of list) {
    const base = out.np;
    for (const n in names) {
      const s = names[n], src = g.attrs[n], d = out.attrs[n].data;
      if (src && src.size === s) for (let i = 0; i < src.data.length; i++) d.push(src.data[i]);
      else { const df = DEFAULTS[n] ?? 0; for (let i = 0; i < g.np; i++) for (let c = 0; c < s; c++) d.push(Array.isArray(df) ? df[c] : df); }
    }
    for (const pr of g.prims) out.prims.push(pr.map((i) => i + base));
    out.np += g.np;
  }
  return out;
}

// Applies a 4x4 column-major matrix (array of 16) to P, and its normal matrix (3x3) to N.
export function transform(g, m, nm) {
  const P = g.attrs.P.data;
  for (let i = 0; i < g.np; i++) {
    const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
    const w = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
    P[i * 3] = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
    P[i * 3 + 1] = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
    P[i * 3 + 2] = (m[2] * x + m[6] * y + m[10] * z + m[14]) / w;
  }
  if (g.attrs.N && nm) {
    const N = g.attrs.N.data;
    for (let i = 0; i < g.np; i++) {
      const x = N[i * 3], y = N[i * 3 + 1], z = N[i * 3 + 2];
      let a = nm[0] * x + nm[3] * y + nm[6] * z, b = nm[1] * x + nm[4] * y + nm[7] * z, c = nm[2] * x + nm[5] * y + nm[8] * z;
      const l = Math.hypot(a, b, c) || 1;
      N[i * 3] = a / l; N[i * 3 + 1] = b / l; N[i * 3 + 2] = c / l;
    }
  }
  return g;
}

/* ---------------- shape generators (all polygons wind counter-clockwise seen from outside) ---------------- */

export function grid(sx, sz, rows, cols) {
  const g = new Geo();
  rows = Math.max(2, rows | 0); cols = Math.max(2, cols | 0);
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) g.addPoint((j / (cols - 1) - 0.5) * sx, 0, (i / (rows - 1) - 0.5) * sz);
  for (let i = 0; i < rows - 1; i++) for (let j = 0; j < cols - 1; j++) { const a = i * cols + j; g.prims.push([a, a + cols, a + cols + 1, a + 1]); }
  return g;
}

export function box(size, div) {
  div = Math.max(1, div | 0);
  const g = new Geo();
  const faces = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
  ];
  for (const [n, u, v] of faces) {
    const base = g.np;
    for (let i = 0; i <= div; i++) for (let j = 0; j <= div; j++) {
      const a = j / div - 0.5, b = i / div - 0.5;
      g.addPoint((n[0] * 0.5 + u[0] * a + v[0] * b) * size[0], (n[1] * 0.5 + u[1] * a + v[1] * b) * size[1], (n[2] * 0.5 + u[2] * a + v[2] * b) * size[2]);
    }
    const w = div + 1;
    for (let i = 0; i < div; i++) for (let j = 0; j < div; j++) { const a = base + i * w + j; g.prims.push([a, a + 1, a + w + 1, a + w]); }
  }
  return fuse(g);
}

export function sphere(r, rows, cols) {
  rows = Math.max(3, rows | 0); cols = Math.max(3, cols | 0);
  const g = new Geo();
  g.addPoint(0, r, 0);
  for (let i = 1; i < rows; i++) {
    const t = (Math.PI * i) / rows;
    for (let j = 0; j < cols; j++) { const p = (2 * Math.PI * j) / cols; g.addPoint(r * Math.sin(t) * Math.cos(p), r * Math.cos(t), -r * Math.sin(t) * Math.sin(p)); }
  }
  const bot = g.addPoint(0, -r, 0);
  const R = (i, j) => 1 + (i - 1) * cols + (((j % cols) + cols) % cols);
  for (let j = 0; j < cols; j++) g.prims.push([0, R(1, j), R(1, j + 1)]);
  for (let i = 1; i < rows - 1; i++) for (let j = 0; j < cols; j++) g.prims.push([R(i, j), R(i + 1, j), R(i + 1, j + 1), R(i, j + 1)]);
  for (let j = 0; j < cols; j++) g.prims.push([R(rows - 1, j), bot, R(rows - 1, j + 1)]);
  return g;
}

export function torus(R, r, rows, cols) {
  rows = Math.max(3, rows | 0); cols = Math.max(3, cols | 0);
  const g = new Geo();
  for (let i = 0; i < rows; i++) {
    const u = (2 * Math.PI * i) / rows;
    for (let j = 0; j < cols; j++) { const v = (2 * Math.PI * j) / cols, d = R + r * Math.cos(v); g.addPoint(d * Math.cos(u), r * Math.sin(v), -d * Math.sin(u)); }
  }
  const I = (i, j) => (i % rows) * cols + (j % cols);
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) g.prims.push([I(i, j), I(i + 1, j), I(i + 1, j + 1), I(i, j + 1)]);
  return g;
}

export function tube(r, h, rows, cols, caps) {
  rows = Math.max(2, rows | 0); cols = Math.max(3, cols | 0);
  const g = new Geo();
  for (let i = 0; i < rows; i++) {
    const y = h / 2 - (h * i) / (rows - 1);
    for (let j = 0; j < cols; j++) { const p = (2 * Math.PI * j) / cols; g.addPoint(r * Math.cos(p), y, -r * Math.sin(p)); }
  }
  const I = (i, j) => i * cols + (j % cols);
  for (let i = 0; i < rows - 1; i++) for (let j = 0; j < cols; j++) g.prims.push([I(i, j), I(i + 1, j), I(i + 1, j + 1), I(i, j + 1)]);
  if (caps) {
    const t = [], b = [];
    for (let j = 0; j < cols; j++) { t.push(I(0, j)); b.push(I(rows - 1, cols - 1 - j)); }
    g.prims.push(t, b);
  }
  return g;
}

export function line(len, n, dir) {
  n = Math.max(2, n | 0);
  const g = new Geo(), l = Math.hypot(...dir) || 1;
  for (let i = 0; i < n; i++) { const t = ((i / (n - 1)) * len) / l; g.addPoint(dir[0] * t, dir[1] * t, dir[2] * t); }
  return g;
}
