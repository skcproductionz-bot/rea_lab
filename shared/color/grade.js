// Colour maths for grading: primaries (lift/gamma/gain/offset), curves, HSL keys, .cube LUTs and LUT baking.
// Every grade is a pure "colour in, colour out" function, so a whole node tree can be baked into one 3D LUT
// that the GPU applies per pixel. Preview and export use the same baked LUT, so what you see is what you render.

export const LUMA = [0.2126, 0.7152, 0.0722]; // Rec.709 weights
export const luma = (c) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const mix = (a, b, t) => a + (b - a) * t;

/* ---------- colour wheels ---------- */
// A wheel stores an RGB offset that sums to zero (it shifts hue, not brightness).
// Puck position (x, y) in the unit disc <-> RGB offset, with red at 0°, green at 120°, blue at 240°.
export function wheelToRGB(x, y, strength = 1) {
  const m = Math.hypot(x, y) * strength, a = Math.atan2(y, x);
  return [0, 1, 2].map((i) => m * Math.cos(a - (i * 2 * Math.PI) / 3));
}
export function rgbToWheel(rgb, strength = 1) {
  const [r, g, b] = rgb, x = r - (g + b) / 2, y = ((g - b) * Math.sqrt(3)) / 2;
  return [x / 1.5 / strength, y / 1.5 / strength];
}

/* ---------- curves ---------- */
// Monotone cubic (Fritsch–Carlson) through sorted [x, y] points: smooth and never overshoots.
export function makeCurve(points) {
  const p = (points && points.length >= 2 ? points : [[0, 0], [1, 1]]).slice().sort((a, b) => a[0] - b[0]);
  if (p.length === 2 && p[0][0] === 0 && p[0][1] === 0 && p[1][0] === 1 && p[1][1] === 1) return null; // identity
  const n = p.length, xs = p.map((q) => q[0]), ys = p.map((q) => q[1]), d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

/* ---------- HSL ---------- */
export function rgbToHsl(c) {
  const [r, g, b] = c, mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (d < 1e-6) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, Math.min(1, s), l];
}

// Rotates a colour around the grey axis by `deg` degrees (keeps brightness roughly the same).
export function hueRotate(c, deg) {
  if (!deg) return c;
  const a = (deg * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a), k = (1 - cs) / 3, s3 = sn / Math.sqrt(3);
  const [r, g, b] = c;
  return [
    r * (cs + k) + g * (k - s3) + b * (k + s3),
    r * (k + s3) + g * (cs + k) + b * (k - s3),
    r * (k - s3) + g * (k + s3) + b * (cs + k),
  ];
}

/* ---------- the primary corrector ---------- */
// p: { lift, gamma, gain, offset: [r,g,b] wheel offsets; liftM, gammaM, gainM, offsetM masters;
//      contrast, pivot, sat, hue, temp, tint; curve, curveR, curveG, curveB: point lists }
export function makeCorrector(p) {
  const W = (k) => p[k] || [0, 0, 0], lift = W('lift'), gam = W('gamma'), gain = W('gain'), off = W('offset');
  const L = [0, 1, 2].map((i) => (p.liftM || 0) + lift[i]);
  const G = [0, 1, 2].map((i) => 1 + (p.gainM || 0) + gain[i]);
  const P = [0, 1, 2].map((i) => Math.pow(2, -2 * ((p.gammaM || 0) + gam[i])));
  const O = [0, 1, 2].map((i) => (p.offsetM || 0) + off[i]);
  const T = [1 + 0.25 * (p.temp || 0), 1 - 0.25 * (p.tint || 0), 1 - 0.25 * (p.temp || 0)];
  const con = p.contrast ?? 1, piv = p.pivot ?? 0.435, sat = p.sat ?? 1, hue = p.hue || 0;
  const cm = makeCurve(p.curve), cc = [makeCurve(p.curveR), makeCurve(p.curveG), makeCurve(p.curveB)];
  return (c) => {
    let o = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      let y = c[i] * T[i];
      y = y * G[i] + L[i] * (1 - y);
      y = y > 0 ? Math.pow(y, P[i]) : y;
      y += O[i];
      if (con !== 1) y = (y - piv) * con + piv;
      o[i] = y;
    }
    if (hue) o = hueRotate(o, hue);
    if (sat !== 1) { const l = luma(o); o = o.map((v) => l + (v - l) * sat); }
    if (cm || cc[0] || cc[1] || cc[2]) o = o.map((v, i) => { let y = cm ? cm(clamp01(v)) : v; return cc[i] ? cc[i](clamp01(y)) : y; });
    return o;
  };
}

/* ---------- HSL qualifier (a key that isolates a colour range) ---------- */
// Returns 0..1: how strongly the colour is selected. Soft edges avoid hard, buzzing outlines.
export function hslKey(c, p) {
  const [h, s, l] = rgbToHsl(c), soft = Math.max(1e-3, p.soft ?? 0.1);
  let dh = Math.abs(h - (p.hueC ?? 0)) % 360;
  if (dh > 180) dh = 360 - dh;
  const hw = (p.hueW ?? 30) / 2, hk = 1 - clamp01((dh - hw) / (soft * 180));
  const sk = clamp01((s - (p.satLo ?? 0.1)) / soft + 1) ;
  const lk = clamp01((l - (p.lumLo ?? 0)) / soft + 1) * clamp01(((p.lumHi ?? 1) - l) / soft + 1);
  return clamp01(hk) * clamp01(sk) * clamp01(lk);
}

/* ---------- .cube LUT files ---------- */
// Parses Adobe/Resolve-style .cube text (1D or 3D). Data runs with red changing fastest.
export function parseCube(text) {
  let size = 0, is3D = true, title = '';
  const dmin = [0, 0, 0], dmax = [1, 1, 1], vals = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const [k, ...rest] = line.split(/\s+/);
    if (k === 'TITLE') title = line.slice(5).trim().replace(/^"|"$/g, '');
    else if (k === 'LUT_3D_SIZE') { size = +rest[0]; is3D = true; }
    else if (k === 'LUT_1D_SIZE') { size = +rest[0]; is3D = false; }
    else if (k === 'DOMAIN_MIN') rest.slice(0, 3).forEach((v, i) => (dmin[i] = +v));
    else if (k === 'DOMAIN_MAX') rest.slice(0, 3).forEach((v, i) => (dmax[i] = +v));
    else if (/^[-+.\deE]/.test(k)) { vals.push(+k, +rest[0], +rest[1]); }
  }
  if (!size || size < 2) throw Error('This .cube file has no LUT size');
  const need = (is3D ? size ** 3 : size) * 3;
  if (vals.length < need) throw Error(`This .cube file is incomplete (${vals.length / 3} of ${need / 3} entries)`);
  return { title, size, is3D, dmin, dmax, data: Float32Array.from(vals.slice(0, need)) };
}

export function applyCube(lut, c) {
  const n = lut.size, d = lut.data, u = [0, 1, 2].map((i) => clamp01((c[i] - lut.dmin[i]) / (lut.dmax[i] - lut.dmin[i] || 1)) * (n - 1));
  if (!lut.is3D) return u.map((x, i) => { const a = Math.floor(x), b = Math.min(n - 1, a + 1), t = x - a; return mix(d[a * 3 + i], d[b * 3 + i], t); });
  const i0 = u.map(Math.floor), i1 = i0.map((v) => Math.min(n - 1, v + 1)), f = u.map((v, i) => v - i0[i]);
  const at = (r, g, b, ch) => d[(r + g * n + b * n * n) * 3 + ch];
  const out = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const c00 = mix(at(i0[0], i0[1], i0[2], ch), at(i1[0], i0[1], i0[2], ch), f[0]);
    const c10 = mix(at(i0[0], i1[1], i0[2], ch), at(i1[0], i1[1], i0[2], ch), f[0]);
    const c01 = mix(at(i0[0], i0[1], i1[2], ch), at(i1[0], i0[1], i1[2], ch), f[0]);
    const c11 = mix(at(i0[0], i1[1], i1[2], ch), at(i1[0], i1[1], i1[2], ch), f[0]);
    out[ch] = mix(mix(c00, c10, f[1]), mix(c01, c11, f[1]), f[2]);
  }
  return out;
}

// Samples fn over an n×n×n grid. Returns RGBA floats (red fastest), ready for a 3D texture.
export function bakeLUT(fn, n = 33) {
  const out = new Float32Array(n * n * n * 4);
  let o = 0;
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    const c = fn([r / (n - 1), g / (n - 1), b / (n - 1)]);
    out[o++] = c[0]; out[o++] = c[1]; out[o++] = c[2]; out[o++] = 1;
  }
  return out;
}

export function toCube(rgba, n, title = 'Grain grade') {
  const lines = [`TITLE "${title.replace(/"/g, '')}"`, `LUT_3D_SIZE ${n}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
  for (let i = 0; i < n * n * n; i++) lines.push([0, 1, 2].map((c) => (+rgba[i * 4 + c].toFixed(6)).toString()).join(' '));
  return lines.join('\n') + '\n';
}
