// Lathe's scene: a flat list of nodes (meshes, joints, cameras, groups), each with a parent,
// a local transform (translate, rotate in degrees, scale) and type-specific data, plus animation curves.
// Everything here is plain data so it saves as JSON and undo can snapshot it.

import { Geo } from '../../../shared/core/geometry.js';
import * as G from '../../../shared/core/geometry.js';
import { Channels } from '../../../shared/anim/curves.js';

export const CHANNELS = ['t.x', 't.y', 't.z', 'r.x', 'r.y', 'r.z', 's.x', 's.y', 's.z'];
const AX = { x: 0, y: 1, z: 2 };

export const geoToMesh = (g) => ({ P: Array.from(g.attrs.P.data, (v) => Math.round(v * 1e6) / 1e6), F: g.prims.map((p) => p.slice()) });
export function meshToGeo(m) { const g = new Geo(); g.np = m.P.length / 3; g.attrs.P.data = m.P.slice(); g.prims = m.F.map((p) => p.slice()); return g; }

export const PRIMITIVES = {
  cube: () => G.box([1, 1, 1], 1),
  sphere: () => G.sphere(0.5, 10, 16),
  cylinder: () => G.tube(0.5, 1, 2, 16, true),
  plane: () => G.grid(2, 2, 3, 3),
  torus: () => G.torus(0.6, 0.2, 20, 10),
};

export class Scene {
  constructor(json) {
    const d = json || {};
    this.nodes = (d.nodes || []).map((n) => ({ ...n }));
    this.next = d.next || 1;
    this.anim = new Channels(d.anim || {});
    this.start = d.start ?? 1; this.end = d.end ?? 120; this.fps = d.fps ?? 24; this.frame = d.frame ?? 1;
    this.lookThrough = d.lookThrough || null;
  }
  toJSON() { return { app: 'lathe', version: 1, nodes: this.nodes, next: this.next, anim: this.anim.toJSON(), start: this.start, end: this.end, fps: this.fps, frame: this.frame, lookThrough: this.lookThrough }; }

  get(id) { return this.nodes.find((n) => n.id === id); }
  children(id) { return this.nodes.filter((n) => n.parent === id); }
  descendants(id) { const out = []; const walk = (p) => { for (const c of this.children(p)) { out.push(c); walk(c.id); } }; walk(id); return out; }
  isAncestor(a, b) { for (let n = this.get(b); n; n = this.get(n.parent)) if (n.parent === a) return true; return false; }

  uniqueName(base) {
    const names = new Set(this.nodes.map((n) => n.name));
    if (!names.has(base)) return base;
    const stem = base.replace(/\d+$/, '');
    for (let i = 1; ; i++) if (!names.has(stem + i)) return stem + i;
  }
  add(type, name, extra = {}) {
    const n = { id: 'n' + this.next++, type, name: this.uniqueName(name), parent: null, t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1], vis: true, ...extra };
    this.nodes.push(n);
    return n;
  }
  addPrimitive(kind) { const n = this.add('mesh', kind, { mesh: geoToMesh(PRIMITIVES[kind]()) }); if (kind !== 'plane') n.t[1] = kind === 'torus' ? 0.2 : 0.5; return n; }

  remove(ids) {
    const kill = new Set();
    for (const id of ids) { kill.add(id); for (const d of this.descendants(id)) kill.add(d.id); }
    this.nodes = this.nodes.filter((n) => !kill.has(n.id));
    for (const id of kill) this.anim.deletePrefix(id + '.');
    // A mesh bound to a deleted joint loses its skin.
    for (const n of this.nodes) if (n.skin && n.skin.joints.some((j) => kill.has(j))) delete n.skin;
    if (kill.has(this.lookThrough)) this.lookThrough = null;
    return kill;
  }

  duplicate(id) {
    const src = this.get(id), map = new Map();
    const copy = (n, parent) => {
      const c = this.add(n.type, n.name, JSON.parse(JSON.stringify({ ...n, id: undefined, name: undefined, parent: undefined })));
      c.parent = parent; map.set(n.id, c.id);
      for (const [k, curve] of this.anim.withPrefix(n.id + '.')) this.anim.curve(c.id + k.slice(n.id.length)).keys = curve.toJSON();
      for (const ch of this.children(n.id)) if (!map.has(ch.id)) copy(ch, c.id);
      return c;
    };
    const top = copy(src, src.parent);
    // A copied skin follows copied joints when they came along, otherwise the original ones.
    for (const [, nid] of map) { const n = this.get(nid); if (n.skin) n.skin.joints = n.skin.joints.map((j) => map.get(j) || j); }
    return top;
  }

  // The node's local transform at a frame: keyed channels win over the stored value.
  local(n, f = this.frame) {
    const v = { t: n.t.slice(), r: n.r.slice(), s: n.s.slice() };
    for (const ch of CHANNELS) { const [k, a] = ch.split('.'), name = n.id + '.' + ch; if (this.anim.keyed(name)) v[k][AX[a]] = this.anim.eval(name, f); }
    return v;
  }
  // Writes a value: into the key at this frame when the channel is animated (or auto key is on), else into the node.
  setChannel(n, ch, value, { autoKey = false, f = this.frame } = {}) {
    const [k, a] = ch.split('.'), name = n.id + '.' + ch;
    n[k][AX[a]] = value;
    if (this.anim.keyed(name) || autoKey) this.anim.curve(name).set(f, value);
  }
  key(n, chans = CHANNELS, f = this.frame) {
    const v = this.local(n, f);
    for (const ch of chans) { const [k, a] = ch.split('.'); this.anim.curve(n.id + '.' + ch).set(f, v[k][AX[a]]); }
  }
  // Applies the animated pose to the stored values, so a non-animated channel never jumps back.
  settle(f = this.frame) { for (const n of this.nodes) Object.assign(n, this.local(n, f)); }

  // Parent-first order, so building and evaluating can walk the list once.
  ordered() {
    const out = [], seen = new Set();
    const visit = (n) => { if (seen.has(n.id)) return; seen.add(n.id); const p = n.parent && this.get(n.parent); if (p) visit(p); out.push(n); };
    this.nodes.forEach(visit);
    return out;
  }
}
