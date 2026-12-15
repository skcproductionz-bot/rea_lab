// Graph editor: draws animation curves over time and lets you select, move and retime keys.
// Curves come from the app: [{ id, label, color, curve }] where curve is an anim/curves.js Curve.
// Drag a key to move it (frames snap to whole numbers), drag empty space to box-select,
// right-drag or Alt-drag to pan, scroll to zoom (Shift: time only, Ctrl: values only), F to frame.

export class GraphEditor {
  constructor(el, { getCurves, getFrame, onFrame, onChange } = {}) {
    Object.assign(this, { el, getCurves, getFrame, onFrame, onChange });
    this.view = { f0: 0, f1: 120, v0: -2, v1: 4 };
    this.sel = new Set(); // "curveId|keyIndexObject"
    this.cv = document.createElement('canvas'); this.cv.className = 'ge-canvas'; this.cv.tabIndex = 0;
    el.appendChild(this.cv);
    this.ctx = this.cv.getContext('2d');
    new ResizeObserver(() => this.draw()).observe(el);
    this.cv.addEventListener('pointerdown', (e) => this.down(e));
    this.cv.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    this.cv.addEventListener('keydown', (e) => { if (e.key === 'f' || e.key === 'F') { this.frameAll(); e.preventDefault(); } });
    this.cv.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  get size() { return { w: this.el.clientWidth, h: this.el.clientHeight }; }
  X(f) { const { w } = this.size; return 40 + ((f - this.view.f0) / (this.view.f1 - this.view.f0)) * (w - 50); }
  Y(v) { const { h } = this.size; return 22 + (1 - (v - this.view.v0) / (this.view.v1 - this.view.v0)) * (h - 32); }
  F(x) { const { w } = this.size; return this.view.f0 + ((x - 40) / (w - 50)) * (this.view.f1 - this.view.f0); }
  V(y) { const { h } = this.size; return this.view.v0 + (1 - (y - 22) / (h - 32)) * (this.view.v1 - this.view.v0); }

  selectedKeys() { const out = []; for (const c of this.getCurves()) for (const k of c.curve.keys) if (this.sel.has(k)) out.push({ c, k }); return out; }
  frameAll() {
    let f0 = Infinity, f1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    const list = this.sel.size ? this.selectedKeys().map((x) => x.k) : this.getCurves().flatMap((c) => c.curve.keys);
    for (const k of list) { f0 = Math.min(f0, k.f); f1 = Math.max(f1, k.f); v0 = Math.min(v0, k.v); v1 = Math.max(v1, k.v); }
    if (!isFinite(f0)) return;
    if (f1 - f0 < 10) { f0 -= 5; f1 += 5; }
    if (v1 - v0 < 0.5) { v0 -= 0.5; v1 += 0.5; }
    const pf = (f1 - f0) * 0.08, pv = (v1 - v0) * 0.15;
    this.view = { f0: f0 - pf, f1: f1 + pf, v0: v0 - pv, v1: v1 + pv };
    this.draw();
  }

  hit(x, y) {
    for (const c of this.getCurves()) for (const k of c.curve.keys) if (Math.abs(this.X(k.f) - x) < 6 && Math.abs(this.Y(k.v) - y) < 6) return { c, k };
    return null;
  }

  down(e) {
    this.cv.focus();
    const r = this.cv.getBoundingClientRect(), x0 = e.clientX - r.left, y0 = e.clientY - r.top;
    this.cv.setPointerCapture(e.pointerId);
    const move = (fn) => { const mv = (ev) => fn(ev.clientX - r.left, ev.clientY - r.top, ev); this.cv.addEventListener('pointermove', mv); this.cv.addEventListener('pointerup', (ev) => { this.cv.removeEventListener('pointermove', mv); this.up?.(ev); this.up = null; }, { once: true }); };
    if (e.button === 2 || e.button === 1 || e.altKey) {
      const v = { ...this.view };
      move((x, y) => {
        const df = ((x - x0) / (this.size.w - 50)) * (v.f1 - v.f0), dv = ((y - y0) / (this.size.h - 32)) * (v.v1 - v.v0);
        this.view = { f0: v.f0 - df, f1: v.f1 - df, v0: v.v0 + dv, v1: v.v1 + dv }; this.draw();
      });
      return;
    }
    if (y0 < 20) { // the ruler sets the current frame
      const set = (x) => this.onFrame?.(Math.round(this.F(x)));
      set(x0); move((x) => set(x));
      return;
    }
    const h = this.hit(x0, y0);
    if (h) {
      if (e.shiftKey) { if (this.sel.has(h.k)) this.sel.delete(h.k); else this.sel.add(h.k); }
      else if (!this.sel.has(h.k)) { this.sel.clear(); this.sel.add(h.k); }
      this.onChange?.('select');
      const keys = this.selectedKeys(), start = keys.map(({ k }) => ({ f: k.f, v: k.v }));
      let moved = false;
      move((x, y) => {
        const df = Math.round(this.F(x) - this.F(x0)), dv = this.V(y) - this.V(y0);
        keys.forEach(({ k }, i) => { k.f = start[i].f + df; k.v = start[i].v + dv; });
        for (const c of new Set(keys.map((q) => q.c))) c.curve.sort();
        moved = true; this.onChange?.('live'); this.draw();
      });
      this.up = () => {
        if (!moved) return;
        // Two keys on one frame: the moved key wins.
        for (const c of new Set(keys.map((q) => q.c))) { const seen = new Map(); for (const k of c.curve.keys) { if (seen.has(k.f) && !this.sel.has(k)) continue; seen.set(k.f, k); } c.curve.keys = [...seen.values()].sort((a, b) => a.f - b.f); }
        this.onChange?.('edit');
      };
      this.draw();
      return;
    }
    if (!e.shiftKey) this.sel.clear();
    this.box = [x0, y0, x0, y0];
    move((x, y) => { this.box[2] = x; this.box[3] = y; this.draw(); });
    this.up = () => {
      const [a, b, c, d] = this.box, lx = Math.min(a, c), hx = Math.max(a, c), ly = Math.min(b, d), hy = Math.max(b, d);
      for (const cu of this.getCurves()) for (const k of cu.curve.keys) { const x = this.X(k.f), y = this.Y(k.v); if (x >= lx && x <= hx && y >= ly && y <= hy) this.sel.add(k); }
      this.box = null; this.onChange?.('select'); this.draw();
    };
    this.draw();
  }

  wheel(e) {
    e.preventDefault();
    const r = this.cv.getBoundingClientRect(), f = this.F(e.clientX - r.left), v = this.V(e.clientY - r.top), s = Math.exp(e.deltaY * 0.0015);
    const vw = this.view;
    if (!e.ctrlKey) { vw.f0 = f + (vw.f0 - f) * s; vw.f1 = f + (vw.f1 - f) * s; }
    if (!e.shiftKey) { vw.v0 = v + (vw.v0 - v) * s; vw.v1 = v + (vw.v1 - v) * s; }
    this.draw();
  }

  setInterp(i) { for (const { k } of this.selectedKeys()) k.i = i; this.onChange?.('edit'); this.draw(); }
  deleteSelected() {
    let n = 0;
    for (const c of this.getCurves()) { const before = c.curve.keys.length; c.curve.keys = c.curve.keys.filter((k) => !this.sel.has(k)); n += before - c.curve.keys.length; }
    this.sel.clear(); if (n) this.onChange?.('edit'); this.draw(); return n;
  }

  draw() {
    const dpr = window.devicePixelRatio || 1, { w, h } = this.size;
    if (!w || !h) return;
    if (this.cv.width !== w * dpr || this.cv.height !== h * dpr) { this.cv.width = w * dpr; this.cv.height = h * dpr; }
    const c = this.ctx, css = getComputedStyle(this.el), acc = css.getPropertyValue('--acc').trim() || '#ff9f43', mono = css.getPropertyValue('--mono') || 'monospace';
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = '#0b0f11'; c.fillRect(0, 0, w, h);
    c.font = '10.5px ' + mono;
    const nice = (span, px) => { const raw = span / Math.max(1, px), p = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw); };
    const { f0, f1, v0, v1 } = this.view, fs = Math.max(1, nice(f1 - f0, (w - 50) / 60)), vs = nice(v1 - v0, (h - 32) / 34);
    c.textAlign = 'right';
    for (let v = Math.ceil(v0 / vs) * vs; v <= v1; v += vs) {
      const y = Math.round(this.Y(v)) + 0.5;
      c.fillStyle = Math.abs(v) < vs / 2 ? '#3a4a52' : '#1a2328'; c.fillRect(40, y, w - 40, 1);
      c.fillStyle = '#6d7f88'; c.fillText(+v.toFixed(3) + '', 36, y + 3.5);
    }
    c.textAlign = 'center';
    c.fillStyle = '#151c20'; c.fillRect(0, 0, w, 20);
    for (let f = Math.ceil(f0 / fs) * fs; f <= f1; f += fs) {
      const x = Math.round(this.X(f)) + 0.5;
      c.fillStyle = '#1a2328'; c.fillRect(x, 20, 1, h);
      c.fillStyle = '#8fa1aa'; c.fillText(String(f), x, 14);
    }
    const fr = this.getFrame?.();
    if (fr != null) { c.fillStyle = acc; c.fillRect(Math.round(this.X(fr)) - 1, 0, 2, h); }
    for (const cu of this.getCurves()) {
      const K = cu.curve.keys;
      if (!K.length) continue;
      c.strokeStyle = cu.color; c.lineWidth = 1.5; c.beginPath();
      const step = (f1 - f0) / (w / 2);
      for (let f = f0, first = true; f <= f1 + step; f += step, first = false) { const x = this.X(f), y = this.Y(cu.curve.eval(f)); if (first) c.moveTo(x, y); else c.lineTo(x, y); }
      c.stroke();
      for (const k of K) {
        const x = this.X(k.f), y = this.Y(k.v), s = this.sel.has(k);
        c.fillStyle = s ? '#ffd23f' : '#0b0f11'; c.strokeStyle = s ? '#ffd23f' : cu.color; c.lineWidth = 1.5;
        c.beginPath(); c.rect(x - 3.5, y - 3.5, 7, 7); c.fill(); c.stroke();
      }
    }
    if (this.box) { const [a, b, cc, d] = this.box; c.strokeStyle = acc; c.setLineDash([4, 3]); c.strokeRect(a, b, cc - a, d - b); c.setLineDash([]); }
    if (!this.getCurves().some((cu) => cu.curve.keys.length)) {
      c.fillStyle = '#6d7f88'; c.textAlign = 'center'; c.font = '13px ' + (css.getPropertyValue('--sans') || 'sans-serif');
      c.fillText('Select an animated object to see its curves. Press S in the viewport to set a key.', w / 2, h / 2);
    }
  }
}
