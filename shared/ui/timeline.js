// A frame ruler with a playhead and key ticks. Drag anywhere on it to scrub.

export class Timeline {
  constructor(el, { onFrame, getKeys = () => [] } = {}) {
    this.el = el; this.onFrame = onFrame; this.getKeys = getKeys;
    this.start = 1; this.end = 120; this.frame = 1;
    this.cv = document.createElement('canvas'); this.cv.className = 'tl-canvas';
    el.appendChild(this.cv);
    this.ctx = this.cv.getContext('2d');
    new ResizeObserver(() => this.draw()).observe(el);
    const pick = (e) => {
      const r = this.cv.getBoundingClientRect(), f = Math.round(this.start + ((e.clientX - r.left - 10) / (r.width - 20)) * (this.end - this.start));
      this.onFrame?.(Math.max(this.start, Math.min(this.end, f)));
    };
    this.cv.addEventListener('pointerdown', (e) => { this.cv.setPointerCapture(e.pointerId); pick(e); const mv = (ev) => pick(ev); this.cv.addEventListener('pointermove', mv); this.cv.addEventListener('pointerup', () => this.cv.removeEventListener('pointermove', mv), { once: true }); });
  }
  set(frame, start = this.start, end = this.end) { this.frame = frame; this.start = start; this.end = end; this.draw(); }
  draw() {
    const dpr = window.devicePixelRatio || 1, w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    if (this.cv.width !== w * dpr || this.cv.height !== h * dpr) { this.cv.width = w * dpr; this.cv.height = h * dpr; }
    const c = this.ctx, css = getComputedStyle(this.el), acc = css.getPropertyValue('--acc').trim() || '#ff9f43';
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const span = Math.max(1, this.end - this.start), X = (f) => 10 + ((f - this.start) / span) * (w - 20);
    const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((s) => ((w - 20) / span) * s >= 46) || 1000;
    c.font = '11px ' + (css.getPropertyValue('--mono') || 'monospace');
    c.textAlign = 'center';
    for (let f = Math.ceil(this.start / step) * step; f <= this.end; f += step) {
      c.fillStyle = '#2a363d'; c.fillRect(Math.round(X(f)), 0, 1, h - 16);
      c.fillStyle = '#8fa1aa'; c.fillText(String(f), X(f), h - 4);
    }
    c.fillStyle = '#ff5d6c';
    for (const f of this.getKeys()) if (f >= this.start && f <= this.end) c.fillRect(Math.round(X(f)) - 1.5, 4, 3, h - 22);
    const x = X(this.frame);
    c.fillStyle = acc; c.globalAlpha = 0.35; c.fillRect(x - 4, 0, 8, h - 16); c.globalAlpha = 1;
    c.fillRect(Math.round(x) - 1, 0, 2, h - 16);
  }
}
