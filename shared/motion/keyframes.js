// Keyframe tracks: a sorted list of {f: frame, v: value, i: interpolation} per animated setting.
// Values can be numbers, number arrays (vectors), '#rrggbb' colours, or anything else (held, not blended).
// Interpolation is set per key and applies to the stretch after it:
//   smooth  cubic curve through the keys that never overshoots (monotone Hermite)
//   ease    slow out of this key and slow into the next
//   linear  straight line
//   step    hold this value until the next key

export const INTERP = ['smooth', 'ease', 'linear', 'step'];

const isColor = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const rgbToHex = (c) => '#' + c.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('');

function toNums(v) {
  if (typeof v === 'number') return [v];
  if (Array.isArray(v)) return v;
  if (isColor(v)) return hexToRgb(v);
  return null;
}
function fromNums(sample, n) {
  if (typeof sample === 'number') return n[0];
  if (Array.isArray(sample)) return n;
  return rgbToHex(n);
}

// Slope at key k for one component, limited so the curve never overshoots (Fritsch-Carlson).
function slope(keys, k, c) {
  const n = keys.length, val = (j) => toNums(keys[j].v)[c];
  if (n < 2) return 0;
  const d = (a, b) => (val(b) - val(a)) / (keys[b].f - keys[a].f);
  if (k === 0) return 0;
  if (k === n - 1) return 0;
  const d0 = d(k - 1, k), d1 = d(k, k + 1);
  if (d0 * d1 <= 0) return 0;
  return (2 * d0 * d1) / (d0 + d1); // harmonic mean keeps it monotone
}

export function evalTrack(keys, f) {
  if (!keys || !keys.length) return undefined;
  if (f <= keys[0].f) return keys[0].v;
  const last = keys[keys.length - 1];
  if (f >= last.f) return last.v;
  let k = 0;
  while (keys[k + 1].f <= f) k++;
  const a = keys[k], b = keys[k + 1], mode = a.i || 'smooth';
  const A = toNums(a.v), B = toNums(b.v);
  if (mode === 'step' || !A || !B || A.length !== B.length) return a.v;
  const span = b.f - a.f, t = (f - a.f) / span;
  let out;
  if (mode === 'linear') out = A.map((x, c) => x + (B[c] - x) * t);
  else if (mode === 'ease') { const s = t * t * (3 - 2 * t); out = A.map((x, c) => x + (B[c] - x) * s); }
  else {
    const t2 = t * t, t3 = t2 * t, h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
    out = A.map((x, c) => h00 * x + h10 * span * slope(keys, k, c) + h01 * B[c] + h11 * span * slope(keys, k + 1, c));
  }
  return fromNums(a.v, out);
}

// Returns a new sorted track with a key at frame f (replacing one already there).
export function setKey(keys, f, v, i) {
  const out = (keys || []).filter((k) => k.f !== f);
  const prev = (keys || []).find((k) => k.f === f);
  out.push({ f, v: Array.isArray(v) ? v.slice() : v, i: i || prev?.i || 'smooth' });
  return out.sort((a, b) => a.f - b.f);
}

export const removeKey = (keys, f) => (keys || []).filter((k) => k.f !== f);
export const keyAt = (keys, f) => (keys || []).find((k) => k.f === f);

// Moves every key at frame `from` to frame `to` (a key already at `to` is replaced).
export function moveKey(keys, from, to) {
  const k = keyAt(keys, from);
  if (!k || from === to) return keys;
  return setKey(removeKey(keys, from), to, k.v, k.i);
}
