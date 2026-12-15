// Point Script: a small per-point language in the spirit of VEX.
// `@name` reads or writes a point attribute; `v@name` / `f@name` create a new vector / number attribute.
// The code is rewritten into plain JavaScript once, then run for every point.

import { computeNormals, keepPoints, DEFAULTS, VECTOR_ATTRS } from './geometry.js';
import { perlin, fbm, hash } from './noise.js';

export class V {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  add(b) { return typeof b === 'number' ? new V(this.x + b, this.y + b, this.z + b) : new V(this.x + b.x, this.y + b.y, this.z + b.z); }
  sub(b) { return typeof b === 'number' ? new V(this.x - b, this.y - b, this.z - b) : new V(this.x - b.x, this.y - b.y, this.z - b.z); }
  mul(b) { return typeof b === 'number' ? new V(this.x * b, this.y * b, this.z * b) : new V(this.x * b.x, this.y * b.y, this.z * b.z); }
  len() { return Math.hypot(this.x, this.y, this.z); }
  norm() { const l = this.len() || 1; return this.mul(1 / l); }
  dot(b) { return this.x * b.x + this.y * b.y + this.z * b.z; }
  cross(b) { return new V(this.y * b.z - this.z * b.y, this.z * b.x - this.x * b.z, this.x * b.y - this.y * b.x); }
}

const clamp01 = (t) => Math.min(Math.max(t, 0), 1);
export const LIB = {
  vec: (x = 0, y = x, z = x) => new V(x, y, z),
  length: (v) => v.len(), normalize: (v) => v.norm(), dot: (a, b) => a.dot(b), cross: (a, b) => a.cross(b),
  noise: (x, y, z) => (typeof x === 'object' ? perlin(x.x, x.y, x.z) : perlin(x, y ?? 0, z ?? 0)),
  fbm: (v, o = 4) => fbm(v.x, v.y, v.z, o),
  rand: (n) => hash(n),
  fit: (v, a, b, c, d) => c + clamp01((v - a) / (b - a)) * (d - c),
  clamp: (v, a, b) => Math.min(Math.max(v, a), b),
  mix: (a, b, t) => (typeof a === 'object' ? a.add(b.sub(a).mul(t)) : a + (b - a) * t),
  smooth: (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); },
  sin: Math.sin, cos: Math.cos, tan: Math.tan, abs: Math.abs, floor: Math.floor, ceil: Math.ceil, pow: Math.pow,
  sqrt: Math.sqrt, min: Math.min, max: Math.max, atan2: Math.atan2, PI: Math.PI,
};
export const GLOBALS = ['ptnum', 'numpt', 'Time', 'Frame'];

export function compileScript(src) {
  const used = {};
  const body = src.replace(/(^|[^\w.])([vfi]?)@([A-Za-z_]\w*)/g, (m, pre, t, n) => {
    if (GLOBALS.includes(n)) return pre + '__' + n;
    if (!used[n] || t) used[n] = t === 'v' ? 3 : t === 'f' || t === 'i' ? 1 : used[n] || 0;
    return pre + 'A.' + n;
  });
  const fn = new Function('A', '__ptnum', '__numpt', '__Time', '__Frame', 'remove', 'LIB',
    '"use strict";const {' + Object.keys(LIB).join(',') + '}=LIB;\n' + body);
  return { fn, used };
}

export function runScript(g, src, ctx = { time: 0, frame: 1 }) {
  const { fn, used } = compileScript(src);
  const out = g.clone();
  const names = Object.keys(used).map((n) => {
    const ex = out.attrs[n];
    const size = used[n] || (ex ? ex.size : VECTOR_ATTRS.has(n) ? 3 : 1);
    if (n === 'N' && !ex) computeNormals(out);
    return [n, out.ensure(n, size, DEFAULTS[n] ?? 0)];
  });
  const A = {}, alive = new Uint8Array(out.np).fill(1);
  let dead = false;
  const remove = () => { dead = true; };
  for (let i = 0; i < out.np; i++) {
    for (const [n, a] of names) {
      const s = a.size, d = a.data;
      A[n] = s === 3 ? new V(d[i * 3], d[i * 3 + 1], d[i * 3 + 2]) : s === 1 ? d[i] : d.slice(i * s, i * s + s);
    }
    dead = false;
    fn(A, i, out.np, ctx.time, ctx.frame, remove, LIB);
    if (dead) alive[i] = 0;
    for (const [n, a] of names) {
      const s = a.size, d = a.data, v = A[n];
      if (s === 3) {
        if (typeof v === 'number') d[i * 3] = d[i * 3 + 1] = d[i * 3 + 2] = v;
        else if (Array.isArray(v)) { d[i * 3] = v[0]; d[i * 3 + 1] = v[1]; d[i * 3 + 2] = v[2]; }
        else if (v) { d[i * 3] = +v.x; d[i * 3 + 1] = +v.y; d[i * 3 + 2] = +v.z; }
      } else if (s === 1) d[i] = typeof v === 'object' ? v.x : +v;
    }
  }
  return alive.every((x) => x) ? out : keepPoints(out, alive);
}
