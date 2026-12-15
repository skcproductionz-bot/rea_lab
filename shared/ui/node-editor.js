// A reusable node network editor: pan, zoom, drag nodes, wire ports, searchable add-node menu.
// It edits a core/graph.js Graph and reports changes through `onChange(kind)`:
//   'select' selection changed, 'graph' wiring or nodes changed (recook + undo step),
//   'display' display flag moved, 'move' a node was moved, 'view' pan or zoom changed.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export class NodeEditor {
  constructor(root, graph, categories, { onChange = () => {}, toast = () => {} } = {}) {
    this.root = root; this.graph = graph; this.cats = categories; this.onChange = onChange; this.toast = toast;
    this.view = { x: 20, y: 10, z: 1 };
    this.els = new Map();
    this.tmpWire = null; this.drag = null; this.mouse = { x: 0, y: 0 };
    root.classList.add('ne');
    root.innerHTML = '<div class="ne-bar"><button data-a="add">+ Add node</button><button data-a="fit">Fit</button></div><div class="ne-stage"><svg class="ne-wires" width="1" height="1"></svg></div>';
    this.stage = root.querySelector('.ne-stage');
    this.wires = root.querySelector('.ne-wires');
    this.menu = document.createElement('div');
    this.menu.className = 'ne-menu';
    this.menu.innerHTML = '<input placeholder="Search nodes" aria-label="Search nodes"><ul></ul>';
    document.body.appendChild(this.menu);
    this.msearch = this.menu.querySelector('input');
    this.mlist = this.menu.querySelector('ul');
    this.bind();
  }

  get types() { return this.graph.types; }

  applyView() { this.stage.style.transform = `translate(${this.view.x}px,${this.view.y}px) scale(${this.view.z})`; }
  toStage(cx, cy) { const r = this.root.getBoundingClientRect(); return { x: (cx - r.left - this.view.x) / this.view.z, y: (cy - r.top - this.view.y) / this.view.z }; }

  rebuild() {
    for (const el of this.els.values()) el.remove();
    this.els.clear();
    for (const nd of this.graph.nodes) {
      const T = this.types[nd.type], col = this.cats[T.cat]?.color || '#56656d', el = document.createElement('div');
      el.className = 'ne-node';
      el.dataset.id = nd.id;
      el.innerHTML = `<div class="hd" style="box-shadow:inset 4px 0 ${col}"><i style="background:${col}"></i><span></span><button class="fl" title="Show in viewport (R)" aria-label="Show in viewport"></button></div><div class="ft"></div>`
        + `<div class="ins">${nd.inputs.map((_, i) => `<div class="port in" data-i="${i}" title="${esc(T.inNames?.[i] || 'Input ' + (i + 1))}"></div>`).join('')}</div><div class="port out" title="Output"></div>`;
      el.querySelector('.hd span').textContent = nd.name;
      el.style.left = nd.x + 'px'; el.style.top = nd.y + 'px';
      if (T.ins > 1) el.style.minHeight = 16 + T.ins * 20 + 'px';
      this.stage.appendChild(el);
      this.els.set(nd.id, el);
    }
    this.applyView();
    this.drawWires();
    this.updateStatus();
  }

  // Refreshes flags, selection and the small status line under each node.
  updateStatus() {
    for (const nd of this.graph.nodes) {
      const el = this.els.get(nd.id);
      if (!el) continue;
      el.classList.toggle('err', !!nd.err);
      el.classList.toggle('disp', nd.id === this.graph.disp);
      el.classList.toggle('sel', nd.id === this.graph.sel);
      el.querySelector('.hd span').textContent = nd.name;
      const c = nd.cache;
      el.querySelector('.ft').textContent = nd.err ? nd.err.message : c ? (c.np != null ? c.np.toLocaleString() + ' pts' : 'ready') + (nd.ms != null ? ' · ' + nd.ms.toFixed(1) + ' ms' : '') : 'not cooked';
    }
  }

  portPos(nd, kind, i) {
    const el = this.els.get(nd.id);
    if (!el) return { x: 0, y: 0 };
    return kind === 'out' ? { x: nd.x + el.offsetWidth + 1, y: nd.y + el.offsetHeight / 2 } : { x: nd.x - 1, y: nd.y + 15 + i * 20 };
  }

  drawWires() {
    const curve = (a, b) => { const dx = Math.max(40, Math.abs(b.x - a.x) / 2); return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`; };
    let s = '';
    for (const nd of this.graph.nodes) nd.inputs.forEach((id, i) => { const src = id != null && this.graph.byId(id); if (src) s += `<path d="${curve(this.portPos(src, 'out'), this.portPos(nd, 'in', i))}"/>`; });
    if (this.tmpWire) s += `<path class="tmp" d="${curve(this.tmpWire.a, this.tmpWire.b)}"/>`;
    this.wires.innerHTML = s;
  }

  select(id) { this.graph.sel = id; this.updateStatus(); this.onChange('select'); }
  setDisplay(id) { this.graph.disp = id; this.onChange('display'); }
  deleteNode(id) { this.graph.deleteNode(id); this.rebuild(); this.onChange('graph'); }

  connect(src, dst, i) {
    if (!this.graph.connect(src, dst, i)) { this.toast('That would make a loop'); this.drawWires(); return; }
    this.drawWires(); this.onChange('graph');
  }

  addNode(type, pos, fromId) {
    const nd = this.graph.addNode(type, Math.round(pos.x), Math.round(pos.y));
    if (fromId != null && this.types[type].ins > 0) nd.inputs[0] = fromId;
    if (this.graph.disp == null || (fromId != null && fromId === this.graph.disp)) this.graph.disp = nd.id;
    this.graph.sel = nd.id;
    this.rebuild();
    this.onChange('graph');
    return nd;
  }

  fit() {
    const N = this.graph.nodes;
    if (!N.length) return;
    const xs = N.map((n) => n.x), ys = N.map((n) => n.y), x0 = Math.min(...xs) - 30, y0 = Math.min(...ys) - 50, x1 = Math.max(...xs) + 190, y1 = Math.max(...ys) + 100;
    const z = Math.min(1.3, Math.max(0.25, Math.min(this.root.clientWidth / (x1 - x0), this.root.clientHeight / (y1 - y0))));
    this.view = { z, x: (this.root.clientWidth - (x1 - x0) * z) / 2 - x0 * z, y: (this.root.clientHeight - (y1 - y0) * z) / 2 - y0 * z + 10 };
    this.applyView();
    this.onChange('view');
  }

  /* ---- add-node menu ---- */
  openMenu(cx, cy, fromId) {
    this.menuCtx = { pos: this.toStage(cx, cy), from: fromId };
    Object.assign(this.menu.style, { display: 'block', left: Math.min(cx, innerWidth - 250) + 'px', top: Math.max(8, Math.min(cy, innerHeight - 380)) + 'px' });
    this.msearch.value = ''; this.menuIdx = 0; this.renderMenu(); this.msearch.focus();
  }
  openMenuAtMouse() {
    const r = this.root.getBoundingClientRect(), m = this.mouse, inside = m.x >= r.left && m.x <= r.right && m.y >= r.top && m.y <= r.bottom;
    this.openMenu(inside ? m.x : r.left + r.width / 2, inside ? m.y : r.top + r.height / 2);
  }
  hideMenu() { this.menu.style.display = 'none'; this.menuCtx = null; }
  menuItems() {
    const q = this.msearch.value.toLowerCase();
    return Object.entries(this.types).filter(([, T]) => !q || T.label.toLowerCase().includes(q) || (this.cats[T.cat]?.label || '').toLowerCase().includes(q));
  }
  renderMenu() {
    const it = this.menuItems();
    this.menuIdx = Math.min(this.menuIdx, Math.max(it.length - 1, 0));
    this.mlist.innerHTML = it.map(([k, T], i) => `<li data-k="${k}" class="${i === this.menuIdx ? 'a' : ''}"><i style="background:${this.cats[T.cat]?.color}"></i>${esc(T.label)}<small>${esc(this.cats[T.cat]?.label || '')}</small></li>`).join('') || '<li>No match</li>';
  }
  pickMenu(k) { if (!this.menuCtx || !this.types[k]) return; const c = this.menuCtx; this.hideMenu(); this.addNode(k, c.pos, c.from); }

  bind() {
    const root = this.root, g = this.graph;
    root.querySelector('.ne-bar').addEventListener('click', (e) => {
      const a = e.target.dataset.a;
      if (a === 'add') { const r = e.target.getBoundingClientRect(); this.openMenu(r.left, r.bottom + 4); }
      if (a === 'fit') this.fit();
    });
    root.addEventListener('pointerdown', (e) => {
      this.hideMenu();
      const t = e.target, nodeEl = t.closest('.ne-node');
      if (t.closest('.ne-bar')) return;
      if (t.classList.contains('fl')) { this.setDisplay(+nodeEl.dataset.id); return; }
      if (t.classList.contains('out')) {
        const nd = g.byId(+nodeEl.dataset.id);
        this.drag = { kind: 'wire', from: nd.id }; this.tmpWire = { a: this.portPos(nd, 'out'), b: this.portPos(nd, 'out') };
        root.setPointerCapture(e.pointerId); return;
      }
      if (t.classList.contains('in')) {
        const nd = g.byId(+nodeEl.dataset.id), i = +t.dataset.i;
        if (nd.inputs[i] != null) {
          const src = g.byId(nd.inputs[i]);
          g.disconnect(nd.id, i); this.onChange('graph');
          this.drag = { kind: 'wire', from: src.id }; this.tmpWire = { a: this.portPos(src, 'out'), b: this.toStage(e.clientX, e.clientY) };
          this.drawWires(); root.setPointerCapture(e.pointerId);
        }
        return;
      }
      if (nodeEl) {
        const nd = g.byId(+nodeEl.dataset.id), p = this.toStage(e.clientX, e.clientY);
        this.select(nd.id);
        this.drag = { kind: 'node', nd, dx: p.x - nd.x, dy: p.y - nd.y, moved: false };
        root.setPointerCapture(e.pointerId); return;
      }
      this.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: this.view.x, vy: this.view.y };
      root.setPointerCapture(e.pointerId);
    });
    root.addEventListener('pointermove', (e) => {
      this.mouse = { x: e.clientX, y: e.clientY };
      const d = this.drag;
      if (!d) return;
      if (d.kind === 'pan') { this.view.x = d.vx + e.clientX - d.sx; this.view.y = d.vy + e.clientY - d.sy; this.applyView(); }
      else if (d.kind === 'node') {
        const p = this.toStage(e.clientX, e.clientY);
        d.nd.x = Math.round(p.x - d.dx); d.nd.y = Math.round(p.y - d.dy); d.moved = true;
        const el = this.els.get(d.nd.id); el.style.left = d.nd.x + 'px'; el.style.top = d.nd.y + 'px';
        this.drawWires();
      } else if (d.kind === 'wire') {
        this.tmpWire.b = this.toStage(e.clientX, e.clientY); this.drawWires();
        const hit = document.elementFromPoint(e.clientX, e.clientY);
        for (const el of this.stage.querySelectorAll('.port.in')) el.classList.toggle('hot', el === hit);
      }
    });
    root.addEventListener('pointerup', (e) => {
      const d = this.drag;
      if (!d) return;
      this.drag = null;
      if (d.kind === 'wire') {
        this.tmpWire = null;
        const t = document.elementFromPoint(e.clientX, e.clientY);
        if (t && t.classList.contains('in')) this.connect(d.from, +t.closest('.ne-node').dataset.id, +t.dataset.i);
        else if (t && root.contains(t) && !t.closest('.ne-node')) this.openMenu(e.clientX, e.clientY, d.from);
        this.drawWires();
      } else if (d.kind === 'node' && d.moved) this.onChange('move');
      else if (d.kind === 'pan') this.onChange('view');
    });
    root.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = root.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top, v = this.view;
      const z = Math.min(2.5, Math.max(0.25, v.z * Math.exp(-e.deltaY * 0.0015)));
      v.x = mx - ((mx - v.x) * z) / v.z; v.y = my - ((my - v.y) * z) / v.z; v.z = z;
      this.applyView(); this.onChange('view');
    }, { passive: false });
    root.addEventListener('contextmenu', (e) => { e.preventDefault(); this.openMenu(e.clientX, e.clientY); });
    this.msearch.addEventListener('input', () => { this.menuIdx = 0; this.renderMenu(); });
    this.msearch.addEventListener('keydown', (e) => {
      const it = this.menuItems();
      if (e.key === 'ArrowDown') { this.menuIdx = (this.menuIdx + 1) % it.length; this.renderMenu(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { this.menuIdx = (this.menuIdx - 1 + it.length) % it.length; this.renderMenu(); e.preventDefault(); }
      else if (e.key === 'Enter') { if (it[this.menuIdx]) this.pickMenu(it[this.menuIdx][0]); }
      else if (e.key === 'Escape') this.hideMenu();
    });
    this.mlist.addEventListener('click', (e) => { const li = e.target.closest('li[data-k]'); if (li) this.pickMenu(li.dataset.k); });
  }
}
