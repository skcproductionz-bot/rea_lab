// Motion graphics maths with no rendering: where clones go, how effectors change them, and how strong a field is.
// A clone is { i, t, p:[x,y,z], r:[x,y,z] degrees, s:[x,y,z], c:[r,g,b], cw } in the cloner's own space.
// cw is how much effector colour the clone carries (0 = keep its material colour).

import { rng, perlin } from '../../../shared/core/noise.js';

const DEG = Math.PI / 180;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (x) => x * x * (3 - 2 * x);

const clone = (i, p, r = [0, 0, 0]) => ({ i, t: 0, p, r, s: [1, 1, 1], c: [1, 1, 1], cw: 0 });

// samples: for 'object' mode, an array of {p:[..], n:[..]} already in the cloner's space.
export function layoutClones(v, templates, samples = []) {
  const out = [];
  if (v.mode === 'linear') {
    for (let i = 0; i < v.count; i++) out.push(clone(i, v.offset.map((o) => o * i), v.stepRot.map((o) => o * i)));
  } else if (v.mode === 'grid') {
    const [cx, cy, cz] = v.grid.map((n) => Math.max(1, Math.round(n))), sz = v.size, at = (k, n, s) => (n > 1 ? (k / (n - 1) - 0.5) * s : 0);
    let i = 0;
    for (let y = 0; y < cy; y++) for (let z = 0; z < cz; z++) for (let x = 0; x < cx; x++) out.push(clone(i++, [at(x, cx, sz[0]), at(y, cy, sz[1]), at(z, cz, sz[2])]));
  } else if (v.mode === 'radial') {
    const n = v.count, full = Math.abs(v.a1 - v.a0) >= 360 - 1e-6;
    for (let i = 0; i < n; i++) {
      const a = (v.a0 + (v.a1 - v.a0) * (n === 1 ? 0 : i / (full ? n : n - 1))) * DEG, c = Math.cos(a) * v.radius, s = Math.sin(a) * v.radius;
      let p, r = [0, 0, 0];
      if (v.plane === 'xy') { p = [c, s, 0]; if (v.align) r = [0, 0, a / DEG - 90]; }
      else if (v.plane === 'zy') { p = [0, s, c]; if (v.align) r = [-(a / DEG) + 90, 0, 0]; }
      else { p = [c, 0, s]; if (v.align) r = [0, -a / DEG + 90, 0]; }
      out.push(clone(i, p, r));
    }
  } else if (v.mode === 'object') {
    for (let i = 0; i < samples.length; i++) {
      const sm = samples[i];
      out.push(clone(i, sm.p.slice(), v.align ? alignToNormal(sm.n) : [0, 0, 0]));
    }
  }
  const n = Math.max(1, templates), pick = rng((v.seed || 1) * 7 + 3);
  for (const c of out) c.t = v.pick === 'random' ? Math.floor(pick() * n) % n : c.i % n;
  return out;
}

// Euler XYZ (degrees) that turns the up axis (0,1,0) onto normal n.
export function alignToNormal(n) {
  const [x, y, z] = n, l = Math.hypot(x, y, z) || 1;
  const nx = x / l, ny = y / l, nz = z / l;
  // three.js XYZ order turns up by Z first, then X: up -> (−sin z, cos z·cos x, cos z·sin x)
  const rz = Math.asin(Math.max(-1, Math.min(1, -nx)));
  const rx = Math.atan2(nz, ny);
  return [rx / DEG, 0, rz / DEG];
}

// Picks points spread over triangles (area weighted) or at the vertices. tri: flat array of positions per triangle corner (9 per tri), nrm: same for normals.
export function sampleSurface(pos, nrm, count, seed, onPoints = false) {
  const out = [], R = rng(seed * 13 + 5), nt = pos.length / 9;
  if (!nt) return out;
  if (onPoints) {
    const seen = new Set();
    for (let k = 0; k < pos.length / 3 && out.length < count; k++) {
      const key = pos[k * 3].toFixed(4) + ',' + pos[k * 3 + 1].toFixed(4) + ',' + pos[k * 3 + 2].toFixed(4);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ p: [pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]], n: [nrm[k * 3], nrm[k * 3 + 1], nrm[k * 3 + 2]] });
    }
    return out;
  }
  const cum = new Float64Array(nt);
  let tot = 0;
  for (let t = 0; t < nt; t++) {
    const o = t * 9, ax = pos[o + 3] - pos[o], ay = pos[o + 4] - pos[o + 1], az = pos[o + 5] - pos[o + 2], bx = pos[o + 6] - pos[o], by = pos[o + 7] - pos[o + 1], bz = pos[o + 8] - pos[o + 2];
    tot += Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx) / 2;
    cum[t] = tot;
  }
  for (let k = 0; k < count; k++) {
    const r = R() * tot;
    let lo = 0, hi = nt - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < r) lo = m + 1; else hi = m; }
    let u = R(), w = R();
    if (u + w > 1) { u = 1 - u; w = 1 - w; }
    const o = lo * 9, a = 1 - u - w, p = [0, 1, 2].map((c) => pos[o + c] * a + pos[o + 3 + c] * u + pos[o + 6 + c] * w), n = [0, 1, 2].map((c) => nrm[o + c] * a + nrm[o + 3 + c] * u + nrm[o + 6 + c] * w);
    out.push({ p, n });
  }
  return out;
}

// ---- fields ----
// f: evaluated field values; local: the clone's position in the field's own space (after its inverse transform); time in seconds.
export function fieldWeight(type, f, local, world, time) {
  let w;
  const [x, y, z] = local, inner = 1 - f.falloff;
  const ramp = (q) => (q <= inner ? 1 : q >= 1 ? 0 : 1 - smooth((q - inner) / Math.max(1e-6, 1 - inner)));
  if (type === 'sphereField') w = ramp(Math.hypot(x, y, z) / Math.max(1e-6, f.radius));
  else if (type === 'boxField') w = ramp(Math.max(Math.abs(x) / Math.max(1e-6, f.size[0] / 2), Math.abs(y) / Math.max(1e-6, f.size[1] / 2), Math.abs(z) / Math.max(1e-6, f.size[2] / 2)));
  else if (type === 'linearField') {
    const t = clamp01(x / Math.max(1e-6, f.length) + 0.5);
    const soft = Math.max(1e-6, f.falloff);
    w = clamp01((t - (1 - soft) / 2) / soft);
    w = smooth(w);
  } else if (type === 'noiseField') {
    const s = f.nscale, n = perlin(world[0] * s + 17.3, world[1] * s + time * f.speed, world[2] * s - 4.1);
    w = clamp01(0.5 + n * f.contrast);
  } else w = 1;
  return f.invert ? 1 - w : w;
}

// ---- effectors ----
const RAMPS = { linear: (x) => x, ease: smooth, in: (x) => x * x, out: (x) => 1 - (1 - x) * (1 - x) };
function hsl(h, s, l) {
  const k = (n) => (n + h * 12) % 12, a = s * Math.min(l, 1 - l);
  return [0, 8, 4].map((n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)));
}
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

function push(c, e, m, mr = m, ms = m, mc = Math.abs(m), color) {
  for (let a = 0; a < 3; a++) {
    c.p[a] += e.P[a] * m;
    c.r[a] += e.R[a] * mr;
    c.s[a] *= Math.max(0, 1 + (e.S[a] + e.U) * ms);
  }
  if (e.colorOn && mc > 0) {
    const col = color || hexRgb(e.color), w = Math.min(1, mc);
    if (c.cw <= 0) c.c = col.slice(); else for (let a = 0; a < 3; a++) c.c[a] += (col[a] - c.c[a]) * w;
    c.cw += (1 - c.cw) * w;
  }
}

// Changes clones in place. weight(clone) gives the field weight (0..1) at that clone. ctx: {time, count}.
export function applyEffector(type, e, clones, weight, ctx) {
  const n = clones.length;
  for (let k = 0; k < n; k++) {
    const c = clones[k], w = e.strength * weight(c);
    if (w <= 0) continue;
    if (type === 'plain') push(c, e, w);
    else if (type === 'step') push(c, e, w * (RAMPS[e.ramp] || RAMPS.linear)(n > 1 ? k / (n - 1) : 1));
    else if (type === 'wave') { const s = Math.sin(2 * Math.PI * (e.freq * (n ? k / n : 0) + e.speed * ctx.time + e.phase)) * w; push(c, e, s, s, s, Math.max(0, s)); }
    else if (type === 'random') {
      let r3;
      if (e.mode === 'noise') { const q = e.nscale, t = ctx.time * e.speed; r3 = [0, 1, 2].map((a) => perlin(c.p[0] * q + a * 31.7 + e.seed, c.p[1] * q + t, c.p[2] * q - a * 13.1) * 1.8); }
      else { const R = rng(e.seed * 1009 + c.i * 7919 + 1); r3 = [R() * 2 - 1, R() * 2 - 1, R() * 2 - 1]; }
      for (let a = 0; a < 3; a++) { c.p[a] += e.P[a] * r3[a] * w; c.r[a] += e.R[a] * r3[(a + 1) % 3] * w; }
      const sr = r3[2];
      for (let a = 0; a < 3; a++) c.s[a] *= Math.max(0, 1 + (e.S[a] + e.U) * sr * w);
      if (e.colorOn) { const R = rng(e.seed * 31 + c.i * 104729 + 7); push(c, { P: [0, 0, 0], R: [0, 0, 0], S: [0, 0, 0], U: 0, colorOn: true }, 0, 0, 0, w, hsl(R(), 0.7, 0.56)); }
    }
  }
}

// Delay: blends each clone with where it was a few frames ago. past(frameOffset) returns the clone list at that earlier time.
export function applyDelay(e, clones, weight, past) {
  const N = 6, samples = [];
  for (let s = 1; s <= N; s++) samples.push(past((e.frames * s) / N));
  for (let k = 0; k < clones.length; k++) {
    const c = clones[k], w = e.strength * weight(c);
    if (w <= 0) continue;
    const acc = { p: c.p.slice(), r: c.r.slice(), s: c.s.slice() };
    let tw = 1;
    for (let s = 0; s < N; s++) {
      const o = samples[s][k];
      if (!o) continue;
      const sw = Math.exp(-(s + 1) * 2.2 / N);
      for (let a = 0; a < 3; a++) { acc.p[a] += o.p[a] * sw; acc.r[a] += o.r[a] * sw; acc.s[a] += o.s[a] * sw; }
      tw += sw;
    }
    for (let a = 0; a < 3; a++) {
      c.p[a] += (acc.p[a] / tw - c.p[a]) * w;
      c.r[a] += (acc.r[a] / tw - c.r[a]) * w;
      c.s[a] += (acc.s[a] / tw - c.s[a]) * w;
    }
  }
}
