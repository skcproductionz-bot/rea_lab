// Keyframe animation curves, shared by every app that animates something.
// A curve is a sorted list of keys {f, v, i} where f is the frame, v the value and i how the curve
// leaves this key: 'auto' (smooth, never overshoots), 'flat' (eases in and out), 'linear' or 'step'.
// Between two keys the value follows a cubic Hermite spline built from each key's slope.

export const INTERPS = ['auto', 'flat', 'linear', 'step'];

export class Curve {
  constructor(keys = []) { this.keys = keys.map((k) => ({ f: k.f, v: k.v, i: k.i || 'auto' })).sort((a, b) => a.f - b.f); }
  toJSON() { return this.keys.map((k) => ({ f: k.f, v: k.v, i: k.i })); }
  get empty() { return !this.keys.length; }

  // Adds a key, or replaces the value of the key already on that frame.
  set(f, v, i) {
    const k = this.keys.find((q) => q.f === f);
    if (k) { k.v = v; if (i) k.i = i; return k; }
    const nk = { f, v, i: i || 'auto' };
    this.keys.push(nk);
    this.keys.sort((a, b) => a.f - b.f);
    return nk;
  }
  remove(f) { const n = this.keys.length; this.keys = this.keys.filter((k) => k.f !== f); return n !== this.keys.length; }
  has(f) { return this.keys.some((k) => k.f === f); }
  sort() { this.keys.sort((a, b) => a.f - b.f); }

  // The slope (value per frame) the curve has at key n.
  slope(n) {
    const K = this.keys, k = K[n], a = K[n - 1], b = K[n + 1];
    if (k.i === 'flat' || k.i === 'step') return 0;
    if (k.i === 'linear') return b ? (b.v - k.v) / (b.f - k.f) : a ? (k.v - a.v) / (k.f - a.f) : 0;
    if (!a || !b) return 0;
    // Auto: a Catmull-Rom slope, flattened at peaks and valleys and clamped so the curve never overshoots.
    const d0 = (k.v - a.v) / (k.f - a.f), d1 = (b.v - k.v) / (b.f - k.f);
    if (d0 * d1 <= 0) return 0;
    const m = (b.v - a.v) / (b.f - a.f);
    return Math.sign(m) * Math.min(Math.abs(m), 3 * Math.abs(d0), 3 * Math.abs(d1));
  }

  // Value at any frame, fractional frames included. Before the first key and after the last the value holds.
  eval(f) {
    const K = this.keys;
    if (!K.length) return undefined;
    if (f <= K[0].f) return K[0].v;
    if (f >= K[K.length - 1].f) return K[K.length - 1].v;
    let lo = 0, hi = K.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (K[m].f <= f) lo = m; else hi = m; }
    const a = K[lo], b = K[hi], span = b.f - a.f, t = (f - a.f) / span;
    if (a.i === 'step') return a.v;
    if (a.i === 'linear' && (b.i === 'linear' || b.i === 'step')) return a.v + (b.v - a.v) * t;
    const m0 = (a.i === 'linear' ? (b.v - a.v) / span : this.slope(lo)) * span;
    const m1 = (b.i === 'linear' ? (b.v - a.v) / span : this.slope(hi)) * span;
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * a.v + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * b.v + (t3 - t2) * m1;
  }
}

// A set of named curves, e.g. "node3.t.x". Values with no curve fall back to whatever the caller already has.
export class Channels {
  constructor(json = {}) { this.map = new Map(Object.entries(json).map(([k, v]) => [k, new Curve(v)])); }
  toJSON() { const o = {}; for (const [k, c] of this.map) if (!c.empty) o[k] = c.toJSON(); return o; }
  get(name) { return this.map.get(name); }
  curve(name) { let c = this.map.get(name); if (!c) this.map.set(name, (c = new Curve())); return c; }
  keyed(name) { const c = this.map.get(name); return !!c && !c.empty; }
  eval(name, f, fallback) { const c = this.map.get(name); return c && !c.empty ? c.eval(f) : fallback; }
  // Every channel whose name starts with prefix, e.g. all channels of one object.
  withPrefix(prefix) { return [...this.map].filter(([k, c]) => k.startsWith(prefix) && !c.empty); }
  deletePrefix(prefix) { for (const k of [...this.map.keys()]) if (k.startsWith(prefix)) this.map.delete(k); }
  // Frames that carry a key on any channel with this prefix, sorted.
  keyFrames(prefix) { const s = new Set(); for (const [, c] of this.withPrefix(prefix)) for (const k of c.keys) s.add(k.f); return [...s].sort((a, b) => a - b); }
}
