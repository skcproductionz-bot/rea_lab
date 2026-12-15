// The timeline ruler: frame numbers, the playhead, and the selected object's keys as diamonds.
// Click or drag to scrub. Drag a diamond to move those keys; right-click a diamond to delete them.

export class Ruler {
  // app: { range() -> [start, end], frame(), setFrame(f), keyFrames() -> number[], moveKeys(from, to), deleteKeys(f), commit() }
  constructor(canvas, app) {
    this.c = canvas; this.app = app; this.drag = null;
    new ResizeObserver(() => this.draw()).observe(canvas);
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button === 2) return;
      canvas.setPointerCapture(e.pointerId);
      const k = this.hitKey(e);
      this.drag = k != null ? { key: k, at: k } : { scrub: true };
      if (this.drag.scrub) this.app.setFrame(this.frameAt(e));
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.drag) { canvas.style.cursor = this.hitKey(e) != null ? 'ew-resize' : 'pointer'; return; }
      const f = this.frameAt(e);
      if (this.drag.scrub) this.app.setFrame(f);
      else if (f !== this.drag.at) { this.app.moveKeys(this.drag.at, f); this.drag.at = f; this.app.setFrame(f); }
    });
    const end = () => { if (this.drag && !this.drag.scrub) this.app.commit(); this.drag = null; };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const k = this.hitKey(e);
      if (k != null) this.app.deleteKeys(k);
    });
  }

  x(f) { const [s, e] = this.app.range(), w = this.c.clientWidth; return 14 + ((f - s) / Math.max(1, e - s)) * (w - 28); }
  frameAt(e) {
    const [s, en] = this.app.range(), r = this.c.getBoundingClientRect(), w = r.width;
    return Math.max(s, Math.min(en, Math.round(s + ((e.clientX - r.left - 14) / (w - 28)) * (en - s))));
  }
  hitKey(e) {
    const r = this.c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (y < 22) return null;
    let best = null, bd = 7;
    for (const f of this.app.keyFrames()) { const d = Math.abs(this.x(f) - x); if (d < bd) { bd = d; best = f; } }
    return best;
  }

  draw() {
    const c = this.c, dpr = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
    if (!w) return;
    if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; }
    const g = c.getContext('2d'), [s, e] = this.app.range(), cs = getComputedStyle(document.documentElement);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#0e1316'; g.fillRect(0, 0, w, h);
    // ticks: pick a step that leaves ~50px between labels
    const span = Math.max(1, e - s), steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000];
    const step = steps.find((st) => (st / span) * (w - 28) >= 48) || 1000;
    g.font = '11px ' + (cs.getPropertyValue('--mono') || 'monospace');
    g.textAlign = 'center';
    for (let f = Math.ceil(s / step) * step; f <= e; f += step) {
      const x = this.x(f);
      g.fillStyle = '#2a363d'; g.fillRect(Math.round(x), 0, 1, 10);
      g.fillStyle = '#8fa1aa'; g.fillText(String(f), x, 20);
    }
    const minor = step >= 5 ? step / 5 : 0;
    if (minor) for (let f = Math.ceil(s / minor) * minor; f <= e; f += minor) { g.fillStyle = '#20292e'; g.fillRect(Math.round(this.x(f)), 0, 1, 5); }
    g.fillStyle = '#1b242a'; g.fillRect(14, 28, w - 28, 12);
    // keys
    for (const f of this.app.keyFrames()) {
      if (f < s || f > e) continue;
      const x = this.x(f), y = 34;
      g.fillStyle = '#ffb020';
      g.beginPath(); g.moveTo(x, y - 6); g.lineTo(x + 6, y); g.lineTo(x, y + 6); g.lineTo(x - 6, y); g.closePath(); g.fill();
    }
    // playhead
    const px = this.x(this.app.frame()), acc = cs.getPropertyValue('--acc').trim() || '#ff6b4a';
    g.fillStyle = acc; g.fillRect(Math.round(px) - 1, 0, 2, h);
    g.beginPath(); g.moveTo(px - 6, 0); g.lineTo(px + 6, 0); g.lineTo(px, 8); g.closePath(); g.fill();
  }
}
