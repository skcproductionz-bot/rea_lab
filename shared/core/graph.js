// A node graph with dirty propagation and pull-based, cached cooking.
// Node types are plain objects: { label, cat, ins, params:[{k,label,t,def,...}], cook(inputs, params, ctx, node), time?(params) }.
// The graph knows nothing about geometry, so other apps can reuse it with their own node types.

export class Graph {
  constructor(types) {
    this.types = types;
    this.nodes = [];
    this.sel = null;   // selected node id
    this.disp = null;  // display (output) node id
    this.next = 1;
    this.ctx = { frame: 1, time: 0, fps: 24 };
    this.cookCount = 0;
  }

  byId(id) { return this.nodes.find((n) => n.id === id); }

  defaults(type) {
    const p = {};
    for (const q of this.types[type].params) p[q.k] = Array.isArray(q.def) ? q.def.slice() : q.def;
    return p;
  }

  addNode(type, x, y, params, name) {
    const T = this.types[type];
    if (!T) throw Error('Unknown node type ' + type);
    const base = name || T.label.toLowerCase().replace(/\s+/g, '');
    let nm = base, i = 1;
    while (this.nodes.some((n) => n.name === nm)) nm = base + ++i;
    const nd = { id: this.next++, type, name: nm, x, y, params: Object.assign(this.defaults(type), params || {}), inputs: new Array(T.ins).fill(null), dirty: true, ver: 0 };
    this.nodes.push(nd);
    return nd;
  }

  downstream(id) { return this.nodes.filter((n) => n.inputs.includes(id)); }

  // Marks a node and everything that depends on it as needing a recook.
  markDirty(nd) {
    if (!nd) return;
    const seen = new Set(), stack = [nd];
    while (stack.length) {
      const x = stack.pop();
      if (seen.has(x.id)) continue;
      seen.add(x.id);
      x.dirty = true;
      stack.push(...this.downstream(x.id));
    }
  }

  setParam(nd, k, v) { nd.params[k] = v; nd.ver++; this.markDirty(nd); }

  isTimeDependent(nd) { const t = this.types[nd.type].time; return t ? !!t(nd.params) : false; }

  reaches(from, target) {
    const st = [from], seen = new Set();
    while (st.length) {
      const x = st.pop();
      if (x === target) return true;
      if (seen.has(x)) continue;
      seen.add(x);
      const n = this.byId(x);
      if (n) st.push(...n.inputs.filter((v) => v != null));
    }
    return false;
  }

  // Returns false if the wire would create a loop.
  connect(srcId, dstId, i) {
    const d = this.byId(dstId);
    if (!d || srcId === dstId || this.reaches(srcId, dstId)) return false;
    d.inputs[i] = srcId;
    this.markDirty(d);
    return true;
  }

  disconnect(dstId, i) { const d = this.byId(dstId); if (d) { d.inputs[i] = null; this.markDirty(d); } }

  deleteNode(id) {
    for (const o of this.downstream(id)) { o.inputs = o.inputs.map((v) => (v === id ? null : v)); this.markDirty(o); }
    this.nodes = this.nodes.filter((n) => n.id !== id);
    if (this.disp === id) this.disp = null;
    if (this.sel === id) this.sel = null;
  }

  setFrame(frame) {
    this.ctx.frame = frame;
    this.ctx.time = (frame - 1) / this.ctx.fps;
    for (const nd of this.nodes) if (this.isTimeDependent(nd)) this.markDirty(nd);
  }

  // Pull-based cook: inputs first, cached results reused unless dirty.
  cook(nd, stack = new Set()) {
    if (stack.has(nd.id)) throw Error('Loop in the network at ' + nd.name);
    if (!nd.dirty && nd.cache !== undefined) { if (nd.err) throw nd.err; return nd.cache; }
    stack.add(nd.id);
    const T = this.types[nd.type];
    try {
      const ins = nd.inputs.map((id) => {
        if (id == null) return null;
        const s = this.byId(id);
        if (!s) return null;
        try { return this.cook(s, stack); } catch (e) { throw Error('Input "' + s.name + '" failed'); }
      });
      if (T.ins > 0 && !T.optionalInputs && !ins[0]) throw Error('Connect something to the first input');
      const t0 = performance.now();
      nd.cache = T.cook(ins, nd.params, this.ctx, nd);
      nd.ms = performance.now() - t0;
      nd.err = null;
      this.cookCount++;
    } catch (e) { nd.cache = null; nd.err = e; nd.ms = 0; }
    nd.dirty = false;
    stack.delete(nd.id);
    if (nd.err) throw nd.err;
    return nd.cache;
  }

  cookDisplay() {
    this.cookCount = 0;
    const d = this.byId(this.disp);
    if (!d) return { node: null, result: null, error: null };
    try { return { node: d, result: this.cook(d), error: null }; } catch (e) { return { node: d, result: null, error: e }; }
  }

  toJSON(extra = {}) {
    return {
      format: 'studio-graph', version: 1,
      nodes: this.nodes.map(({ id, type, name, x, y, params, inputs }) => ({ id, type, name, x, y, params, inputs })),
      sel: this.sel, disp: this.disp, next: this.next, ...extra,
    };
  }

  load(data) {
    const d = typeof data === 'string' ? JSON.parse(data) : data;
    if (!d || !Array.isArray(d.nodes)) throw Error('This file is not a node graph');
    this.nodes = d.nodes.filter((n) => this.types[n.type]).map((n) => {
      const T = this.types[n.type];
      return { ...n, params: Object.assign(this.defaults(n.type), n.params), inputs: Object.assign(new Array(T.ins).fill(null), n.inputs || []).slice(0, T.ins), dirty: true, ver: 0 };
    });
    this.sel = d.sel ?? null;
    this.disp = d.disp ?? null;
    this.next = Math.max(d.next || 1, ...this.nodes.map((n) => n.id + 1), 1);
    return d;
  }

  clear() { this.nodes = []; this.sel = this.disp = null; this.next = 1; }
}

// Snapshot-based undo. `get` returns a string, `set` restores one.
export class History {
  constructor(get, set, limit = 200) { this.get = get; this.set = set; this.limit = limit; this.undoStack = []; this.redoStack = []; this.last = null; this.timer = 0; }
  reset() { this.undoStack = []; this.redoStack = []; this.last = this.get(); }
  commit() {
    clearTimeout(this.timer);
    const s = this.get();
    if (s === this.last) return false;
    if (this.last != null) this.undoStack.push(this.last);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
    this.last = s;
    return true;
  }
  commitSoon(ms = 400) { clearTimeout(this.timer); this.timer = setTimeout(() => this.commit(), ms); }
  undo() { this.commit(); if (!this.undoStack.length) return false; this.redoStack.push(this.last); this.last = this.undoStack.pop(); this.set(this.last); return true; }
  redo() { if (!this.redoStack.length) return false; this.undoStack.push(this.last); this.last = this.redoStack.pop(); this.set(this.last); return true; }
}
