// The Color page: a node tree per clip (shared node editor), colour wheels, curves and video scopes.

import { Graph } from '../../../shared/core/graph.js';
import { NodeEditor } from '../../../shared/ui/node-editor.js';
import { ParamPanel } from '../../../shared/ui/param-panel.js';
import { COLOR_TYPES, COLOR_CATEGORIES, defaultGrade } from '../../../shared/color/color-nodes.js';
import { wheelToRGB, rgbToWheel, makeCurve, bakeLUT } from '../../../shared/color/grade.js';

const WHEELS = [
  { k: 'lift', label: 'Lift', hint: 'shadows', strength: 0.25, range: [-0.5, 0.5] },
  { k: 'gamma', label: 'Gamma', hint: 'midtones', strength: 0.3, range: [-1, 1] },
  { k: 'gain', label: 'Gain', hint: 'highlights', strength: 0.5, range: [-1, 1.5] },
  { k: 'offset', label: 'Offset', hint: 'everything', strength: 0.25, range: [-0.5, 0.5] },
];

// Cooks a grade (a saved node graph) into the colour function of its output node.
export function gradeFunction(grade, luts) {
  const g = new Graph(COLOR_TYPES);
  g.ctx.luts = luts;
  g.load(grade);
  const r = g.cookDisplay();
  if (r.error) throw r.error;
  return r.result ? r.result.fn : (c) => c;
}
export function bakeGrade(grade, luts, n = 33) { return bakeLUT(gradeFunction(grade, luts), n); }

class Wheel {
  constructor(host, spec, onInput) {
    this.spec = spec; this.onInput = onInput; this.val = [0, 0, 0]; this.master = 0;
    host.insertAdjacentHTML('beforeend', `<div class="wheel"><div class="wl"><b>${spec.label}</b><small>${spec.hint}</small><button class="rs" title="Reset ${spec.label}">Reset</button></div><canvas width="260" height="260" aria-label="${spec.label} colour wheel"></canvas><input type="range" min="${spec.range[0]}" max="${spec.range[1]}" step="0.005" value="0" aria-label="${spec.label} master"><div class="wv"></div></div>`);
    const el = (this.el = host.lastElementChild);
    this.cv = el.querySelector('canvas'); this.sl = el.querySelector('input'); this.vals = el.querySelector('.wv');
    const pick = (e) => {
      const r = this.cv.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * 2 - 1, y = -(((e.clientY - r.top) / r.height) * 2 - 1);
      const m = Math.hypot(x, y), k = m > 1 ? 1 / m : 1, fine = e.shiftKey ? 0.25 : 1;
      if (this.drag) { const dx = (x * k - this.drag.x) * fine, dy = (y * k - this.drag.y) * fine; this.drag.x = x * k; this.drag.y = y * k; this.puck = [Math.max(-1, Math.min(1, this.puck[0] + dx)), Math.max(-1, Math.min(1, this.puck[1] + dy))]; }
      this.val = wheelToRGB(this.puck[0], this.puck[1], spec.strength); this.draw(); this.onInput(spec.k, this.val, this.master);
    };
    this.cv.addEventListener('pointerdown', (e) => { this.cv.setPointerCapture(e.pointerId); const r = this.cv.getBoundingClientRect(); this.drag = { x: ((e.clientX - r.left) / r.width) * 2 - 1, y: -(((e.clientY - r.top) / r.height) * 2 - 1) }; });
    this.cv.addEventListener('pointermove', (e) => { if (this.drag) pick(e); });
    this.cv.addEventListener('pointerup', () => { this.drag = null; this.onInput(spec.k, this.val, this.master, true); });
    this.cv.addEventListener('dblclick', () => this.reset());
    el.querySelector('.rs').onclick = () => this.reset();
    this.sl.oninput = () => { this.master = +this.sl.value; this.draw(); this.onInput(spec.k, this.val, this.master); };
    this.sl.onchange = () => this.onInput(spec.k, this.val, this.master, true);
    this.sl.ondblclick = () => { this.master = 0; this.sl.value = 0; this.draw(); this.onInput(spec.k, this.val, this.master, true); };
  }
  reset() { this.set([0, 0, 0], 0); this.onInput(this.spec.k, this.val, this.master, true); }
  set(val, master) { this.val = val.slice(); this.master = master; this.puck = rgbToWheel(val, this.spec.strength); this.sl.value = master; this.draw(); }
  enable(on) { this.el.classList.toggle('off', !on); }
  draw() {
    const g = this.cv.getContext('2d'), W = 260, R = 120, c = W / 2;
    if (!Wheel.bg) {
      const img = g.createImageData(W, W);
      for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
        const dx = (x - c) / R, dy = -(y - c) / R, m = Math.hypot(dx, dy), o = (y * W + x) * 4;
        if (m > 1) continue;
        const rgb = wheelToRGB(dx, dy, 0.55);
        for (let i = 0; i < 3; i++) img.data[o + i] = Math.max(0, Math.min(255, (0.2 + rgb[i] * m) * 255));
        img.data[o + 3] = m > 0.985 ? (1 - m) * 255 * 60 : 255;
      }
      Wheel.bg = img;
    }
    g.putImageData(Wheel.bg, 0, 0);
    g.strokeStyle = '#ffffff30'; g.beginPath(); g.moveTo(c - 8, c); g.lineTo(c + 8, c); g.moveTo(c, c - 8); g.lineTo(c, c + 8); g.stroke();
    const [px, py] = this.puck || [0, 0];
    g.lineWidth = 2.5; g.strokeStyle = '#fff'; g.beginPath(); g.arc(c + px * R, c - py * R, 8, 0, Math.PI * 2); g.stroke();
    this.vals.textContent = this.val.map((v) => (v + this.master >= 0 ? '+' : '') + (v + this.master).toFixed(2)).join('  ');
  }
}

class CurveEditor {
  constructor(host, onInput) {
    this.onInput = onInput; this.ch = 'curve'; this.pts = { curve: [[0, 0], [1, 1]], curveR: [[0, 0], [1, 1]], curveG: [[0, 0], [1, 1]], curveB: [[0, 0], [1, 1]] };
    host.insertAdjacentHTML('beforeend', `<div class="curves"><div class="seg">${[['curve', 'Y'], ['curveR', 'R'], ['curveG', 'G'], ['curveB', 'B']].map(([k, l]) => `<button data-ch="${k}" class="${k === 'curve' ? 'on' : ''}">${l}</button>`).join('')}<button data-ch="reset" title="Reset this curve">Reset</button></div><canvas width="440" height="440" aria-label="Curves: click to add a point, drag to move, double-click a point to remove it"></canvas></div>`);
    const el = (this.el = host.lastElementChild);
    this.cv = el.querySelector('canvas');
    el.querySelector('.seg').onclick = (e) => {
      const k = e.target.dataset.ch;
      if (!k) return;
      if (k === 'reset') { this.pts[this.ch] = [[0, 0], [1, 1]]; this.emit(true); return; }
      this.ch = k; for (const b of el.querySelectorAll('[data-ch]')) b.classList.toggle('on', b.dataset.ch === k); this.draw();
    };
    const at = (e) => { const r = this.cv.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height))]; };
    this.cv.addEventListener('pointerdown', (e) => {
      const [x, y] = at(e), P = this.pts[this.ch];
      let i = P.findIndex((q) => Math.hypot(q[0] - x, q[1] - y) < 0.04);
      if (i < 0) { P.push([x, y]); P.sort((a, b) => a[0] - b[0]); i = P.findIndex((q) => q[0] === x && q[1] === y); }
      this.drag = i; this.cv.setPointerCapture(e.pointerId); this.emit();
    });
    this.cv.addEventListener('pointermove', (e) => {
      if (this.drag == null) return;
      const [x, y] = at(e), P = this.pts[this.ch], i = this.drag;
      const lo = i === 0 ? 0 : P[i - 1][0] + 0.01, hi = i === P.length - 1 ? 1 : P[i + 1][0] - 0.01;
      P[i] = [i === 0 || i === P.length - 1 ? P[i][0] : Math.max(lo, Math.min(hi, x)), y];
      this.emit();
    });
    this.cv.addEventListener('pointerup', () => { this.drag = null; this.emit(true); });
    this.cv.addEventListener('dblclick', (e) => {
      const [x, y] = at(e), P = this.pts[this.ch], i = P.findIndex((q) => Math.hypot(q[0] - x, q[1] - y) < 0.04);
      if (i > 0 && i < P.length - 1) { P.splice(i, 1); this.emit(true); }
    });
  }
  set(p) { for (const k of Object.keys(this.pts)) this.pts[k] = (p[k] || [[0, 0], [1, 1]]).map((q) => q.slice()); this.draw(); }
  enable(on) { this.el.classList.toggle('off', !on); }
  emit(done) { this.draw(); this.onInput(this.ch, this.pts[this.ch].map((q) => q.slice()), done); }
  draw() {
    const g = this.cv.getContext('2d'), W = 440, col = { curve: '#e8e8e8', curveR: '#ff6b6b', curveG: '#69db7c', curveB: '#5c9dff' };
    g.fillStyle = '#121416'; g.fillRect(0, 0, W, W);
    g.strokeStyle = '#2a2f34'; g.lineWidth = 1; g.beginPath();
    for (let i = 1; i < 4; i++) { g.moveTo((i * W) / 4, 0); g.lineTo((i * W) / 4, W); g.moveTo(0, (i * W) / 4); g.lineTo(W, (i * W) / 4); }
    g.stroke();
    for (const k of Object.keys(this.pts)) {
      if (k === this.ch) continue;
      const f = makeCurve(this.pts[k]); if (!f) continue;
      g.strokeStyle = col[k] + '55'; g.beginPath(); for (let x = 0; x <= W; x += 2) { const y = f(x / W); x ? g.lineTo(x, W - y * W) : g.moveTo(x, W - y * W); } g.stroke();
    }
    const f = makeCurve(this.pts[this.ch]) || ((x) => x);
    g.strokeStyle = col[this.ch]; g.lineWidth = 2.5; g.beginPath();
    for (let x = 0; x <= W; x += 2) { const y = Math.max(0, Math.min(1, f(x / W))); x ? g.lineTo(x, W - y * W) : g.moveTo(x, W - y * W); }
    g.stroke();
    g.fillStyle = '#fff';
    for (const [x, y] of this.pts[this.ch]) { g.beginPath(); g.arc(x * W, W - y * W, 7, 0, Math.PI * 2); g.fill(); }
  }
}

// Video scopes, computed from a small render of the graded frame.
export function drawScope(cv, mode, px, w, h) {
  const W = cv.width, H = cv.height, g = cv.getContext('2d'), img = g.createImageData(W, H), d = img.data;
  const acc = new Float32Array(W * H * 3), put = (x, y, ch, v = 1) => { if (x >= 0 && y >= 0 && x < W && y < H) acc[(y * W + x) * 3 + ch] += v; };
  if (mode === 'histogram') {
    const bins = [new Float32Array(256), new Float32Array(256), new Float32Array(256)];
    for (let i = 0; i < px.length; i += 4) for (let c = 0; c < 3; c++) bins[c][px[i + c]]++;
    const mx = Math.max(...bins.map((b) => Math.max(...b.slice(2, 254)))) || 1;
    for (let c = 0; c < 3; c++) for (let b = 0; b < 256; b++) { const x = Math.floor((b / 256) * W), top = H - Math.min(H, (bins[c][b] / mx) * H * 0.95); for (let y = Math.floor(top); y < H; y++) put(x, y, c, 4); }
  } else if (mode === 'vector') {
    const R = Math.min(W, H) / 2 - 6, cx = W / 2, cy = H / 2;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i] / 255, gg = px[i + 1] / 255, b = px[i + 2] / 255, Y = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
      const cb = (b - Y) / 1.8556, cr = (r - Y) / 1.5748;
      const x = Math.round(cx + cb * 2 * R), y = Math.round(cy - cr * 2 * R);
      put(x, y, 0, r * 2 + 0.6); put(x, y, 1, gg * 2 + 0.6); put(x, y, 2, b * 2 + 0.6);
    }
  } else {
    const parade = mode === 'parade', pw = parade ? Math.floor(W / 3) : W;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, sx = Math.floor((x / w) * pw);
      if (parade) for (let c = 0; c < 3; c++) put(c * pw + sx, H - 1 - Math.round((px[i + c] / 255) * (H - 1)), c, 3);
      else { const Y = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; const yy = H - 1 - Math.round((Y / 255) * (H - 1)); put(sx, yy, 0, 2); put(sx, yy, 1, 2); put(sx, yy, 2, 2); }
    }
  }
  const gain = (mode === 'vector' ? 60 : 900) / Math.max(1, (w * h) / 100);
  for (let i = 0; i < W * H; i++) {
    for (let c = 0; c < 3; c++) d[i * 4 + c] = Math.min(255, Math.sqrt(acc[i * 3 + c] * gain) * 70);
    d[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  g.strokeStyle = '#ffffff22'; g.fillStyle = '#ffffff55'; g.font = '10px ui-monospace, Menlo, monospace';
  if (mode === 'vector') {
    const R = Math.min(W, H) / 2 - 6, cx = W / 2, cy = H / 2;
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.moveTo(cx - R, cy); g.lineTo(cx + R, cy); g.moveTo(cx, cy - R); g.lineTo(cx, cy + R); g.stroke();
    // Skin tone line (about 123° on a standard vectorscope).
    g.strokeStyle = '#ffb36b66'; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos((-123 * Math.PI) / 180) * R, cy + Math.sin((-123 * Math.PI) / 180) * R); g.stroke();
    for (const [n, r, gg, b] of [['R', 0.75, 0, 0], ['G', 0, 0.75, 0], ['B', 0, 0, 0.75], ['Cy', 0, 0.75, 0.75], ['Mg', 0.75, 0, 0.75], ['Yl', 0.75, 0.75, 0]]) {
      const Y = 0.2126 * r + 0.7152 * gg + 0.0722 * b, x = cx + ((b - Y) / 1.8556) * 2 * R, y = cy - ((r - Y) / 1.5748) * 2 * R;
      g.strokeRect(x - 5, y - 5, 10, 10); g.fillText(n, x + 7, y + 3);
    }
  } else if (mode !== 'histogram') {
    for (const v of [0, 25, 50, 75, 100]) { const y = H - 1 - (v / 100) * (H - 1); g.beginPath(); g.moveTo(0, y + 0.5); g.lineTo(W, y + 0.5); g.stroke(); g.fillText(String(v), 3, Math.max(10, y - 2)); }
  }
}

export class ColorPage {
  constructor(els, { luts, onGrade, toast }) {
    Object.assign(this, { els, luts, onGrade, toast });
    this.graph = new Graph(COLOR_TYPES);
    this.graph.ctx.luts = luts;
    this.clip = null;
    this.editor = new NodeEditor(els.nodes, this.graph, COLOR_CATEGORIES, { onChange: (k) => this.changed(k), toast });
    this.panel = new ParamPanel(els.ptitle, els.params, this.graph, {
      onEdit: (nd, k, v) => { this.graph.setParam(nd, k, v); this.save(false); },
      onRename: () => { this.editor.updateStatus(); this.save(true); },
      onDelete: (nd) => { if (nd.type === 'source') return toast('Every grade starts from the Source node'); this.editor.deleteNode(nd.id); },
      onDisplay: (nd) => this.editor.setDisplay(nd.id),
    });
    this.wheels = WHEELS.map((s) => new Wheel(els.wheels, s, (k, val, master, done) => this.editCorrector({ [k]: val, [k + 'M']: master }, done)));
    this.curves = new CurveEditor(els.curves, (k, pts, done) => this.editCorrector({ [k]: pts }, done));
    this.bindSync();
  }

  corrector() { const nd = this.graph.byId(this.graph.sel); return nd && nd.type === 'corrector' ? nd : null; }
  editCorrector(patch, done) {
    let nd = this.corrector();
    if (!nd) { nd = this.graph.nodes.find((n) => n.id === this.graph.disp && n.type === 'corrector') || this.graph.nodes.find((n) => n.type === 'corrector'); if (!nd) return this.toast('Add a Corrector node to use the wheels and curves'); this.graph.sel = nd.id; this.editor.updateStatus(); }
    Object.assign(nd.params, patch); nd.ver++; this.graph.markDirty(nd);
    this.save(!!done, true);
  }

  // Shows the wheels and curves of the selected corrector (or the output corrector).
  bindSync() {
    const nd = this.corrector() || this.graph.nodes.find((n) => n.type === 'corrector' && n.id === this.graph.disp);
    for (const w of this.wheels) { w.enable(!!nd); w.set(nd ? nd.params[w.spec.k] : [0, 0, 0], nd ? nd.params[w.spec.k + 'M'] : 0); }
    this.curves.enable(!!nd); this.curves.set(nd ? nd.params : {});
    this.els.which.textContent = nd ? 'Wheels and curves edit node "' + nd.name + '"' : 'Select a Corrector node to use the wheels and curves';
  }

  setClip(clip) {
    this.clip = clip;
    this.els.root.classList.toggle('noclip', !clip);
    if (!clip) { this.graph.clear(); this.editor.rebuild(); this.panel.render(); this.bindSync(); return; }
    if (clip.grade) this.graph.load(clip.grade); else defaultGrade(this.graph);
    this.editor.rebuild(); this.panel.render(); this.cookStatus(); this.bindSync();
    requestAnimationFrame(() => this.editor.fit());
  }

  cookStatus() { this.graph.cookDisplay(); this.editor.updateStatus(); }

  changed(kind) {
    if (kind === 'select') { this.panel.render(); this.bindSync(); return; }
    if (kind === 'view' || kind === 'move') { if (this.clip) this.clip.grade = this.graph.toJSON(); return; }
    this.panel.render(); this.bindSync(); this.save(true);
  }

  save(commit, fromWidgets = false) {
    if (!this.clip) return;
    this.clip.grade = this.graph.toJSON();
    this.cookStatus();
    if (!fromWidgets) this.bindSync();
    this.onGrade(this.clip, commit);
  }

  reset() { if (!this.clip) return; defaultGrade(this.graph); this.editor.rebuild(); this.panel.render(); this.bindSync(); this.save(true); requestAnimationFrame(() => this.editor.fit()); }

  addLUTNode(id) {
    if (!this.clip) return this.toast('Pick a clip first');
    const g = this.graph, out = g.byId(g.disp) || g.nodes[g.nodes.length - 1];
    const nd = g.addNode('lut', (out?.x || 0) + 200, out?.y || 60, { lut: id });
    if (out) { nd.inputs[0] = out.id; for (const o of g.downstream(out.id)) if (o !== nd) o.inputs = o.inputs.map((v) => (v === out.id ? nd.id : v)); }
    if (!out || g.disp === out.id) g.disp = nd.id;
    g.sel = nd.id;
    this.editor.rebuild(); this.panel.render(); this.bindSync(); this.save(true);
    requestAnimationFrame(() => this.editor.fit());
  }
}
