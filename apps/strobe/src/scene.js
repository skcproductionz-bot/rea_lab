// The scene document: a flat list of objects (tree order, each with a parent id), materials, and settings.
// Settings of objects and materials can carry keyframes in `keys`.

import { TYPES, MATERIAL_PARAMS, SCENE_PARAMS, RENDER_PARAMS, defaults } from './types.js';
import { evalTrack, setKey, removeKey, keyAt } from '../../../shared/motion/keyframes.js';

export const FORMAT = 'strobe-scene';

export class Scene {
  constructor() { this.clear(); }

  clear() {
    this.objects = [];
    this.materials = [];
    this.settings = { start: 0, end: 120, fps: 30, ...defaults(SCENE_PARAMS) };
    this.settingsKeys = {};
    this.render = defaults(RENDER_PARAMS);
    this.next = 1;
  }

  byId(id) { return this.objects.find((o) => o.id === id) || this.materials.find((m) => m.id === id) || null; }
  obj(id) { return this.objects.find((o) => o.id === id) || null; }
  children(id) { return this.objects.filter((o) => o.parent === id); }
  roots() { return this.objects.filter((o) => o.parent == null || !this.obj(o.parent)); }
  isDescendant(id, ofId) { for (let o = this.obj(id); o; o = this.obj(o.parent)) if (o.parent === ofId) return true; return false; }
  depth(id) { let d = 0; for (let o = this.obj(id); o && o.parent != null; o = this.obj(o.parent)) d++; return d; }

  uniqueName(base, list = this.objects) {
    const names = new Set(list.map((o) => o.name));
    if (!names.has(base)) return base;
    for (let n = 1; ; n++) if (!names.has(base + '.' + n)) return base + '.' + n;
  }

  add(type, { parent = null, params = {}, name, index } = {}) {
    const T = TYPES[type];
    if (!T) throw new Error('Unknown object type ' + type);
    const o = { id: 'o' + this.next++, type, name: this.uniqueName(name || T.label.replace(/ \(.*\)/, '')), parent, visible: true, params: { ...defaults(T.params), ...params }, keys: {} };
    if (index == null) this.objects.push(o); else this.objects.splice(index, 0, o);
    return o;
  }

  addMaterial(params = {}, name) {
    const m = { id: 'm' + this.next++, name: this.uniqueName(name || 'Material', this.materials), params: { ...defaults(MATERIAL_PARAMS), ...params }, keys: {} };
    this.materials.push(m);
    return m;
  }

  // Removes an object and everything under it, and clears links that pointed at them.
  remove(id) {
    const gone = new Set([id, ...this.objects.filter((o) => this.isDescendant(o.id, id)).map((o) => o.id)]);
    this.objects = this.objects.filter((o) => !gone.has(o.id));
    this.unlink(gone);
    return gone;
  }
  removeMaterial(id) {
    this.materials = this.materials.filter((m) => m.id !== id);
    for (const o of this.objects) if (o.params.mat === id) o.params.mat = '';
  }
  unlink(gone) {
    for (const o of this.objects) for (const [k, v] of Object.entries(o.params)) {
      if (Array.isArray(v) && v.some((x) => gone.has(x))) o.params[k] = v.filter((x) => !gone.has(x));
      else if (typeof v === 'string' && gone.has(v)) o.params[k] = '';
    }
  }

  // Moves `id` (with its subtree) to sit inside `parent` (null = top level), before `beforeId` (null = at the end).
  move(id, parent, beforeId = null) {
    if (id === parent || (parent && this.isDescendant(parent, id))) return false;
    const o = this.obj(id), sub = this.objects.filter((x) => x === o || this.isDescendant(x.id, id));
    this.objects = this.objects.filter((x) => !sub.includes(x));
    o.parent = parent;
    let at = beforeId ? this.objects.findIndex((x) => x.id === beforeId) : -1;
    if (at < 0) {
      // after the last descendant of the new parent (or at the very end)
      at = this.objects.length;
      if (parent) { const last = this.objects.map((x, j) => (x.id === parent || this.isDescendant(x.id, parent) ? j : -1)).filter((j) => j >= 0).pop(); at = last + 1; }
    }
    this.objects.splice(at, 0, ...sub);
    return true;
  }

  duplicate(id) {
    const map = new Map(), src = this.objects.filter((x) => x.id === id || this.isDescendant(x.id, id));
    const copies = src.map((s) => { const c = JSON.parse(JSON.stringify(s)); c.id = 'o' + this.next++; c.name = this.uniqueName(s.name); map.set(s.id, c.id); return c; });
    for (const c of copies) c.parent = map.get(c.parent) ?? c.parent;
    const end = this.objects.indexOf(src[src.length - 1]) + 1;
    this.objects.splice(end, 0, ...copies);
    return copies[0];
  }

  // ---- values over time ----
  value(ent, k, frame) {
    const keys = ent.keys?.[k];
    return keys && keys.length ? evalTrack(keys, frame) : ent.params[k];
  }
  values(ent, frame) {
    const out = { ...ent.params };
    for (const k in ent.keys || {}) if (ent.keys[k].length) out[k] = evalTrack(ent.keys[k], frame);
    return out;
  }
  // Sets a value. If the setting is animated (or autokey is on) the change becomes a key on this frame.
  set(ent, k, v, frame, { autokey = false, interp } = {}) {
    if ((ent.keys?.[k]?.length) || autokey) { ent.keys ||= {}; ent.keys[k] = setKey(ent.keys[k], frame, v, interp); }
    ent.params[k] = Array.isArray(v) ? v.slice() : v;
  }
  toggleKey(ent, k, frame, interp) {
    ent.keys ||= {};
    if (keyAt(ent.keys[k], frame)) { ent.keys[k] = removeKey(ent.keys[k], frame); if (!ent.keys[k].length) delete ent.keys[k]; }
    else ent.keys[k] = setKey(ent.keys[k], frame, this.value(ent, k, frame), interp);
  }
  keyFrames(ent) {
    const s = new Set();
    for (const k in ent?.keys || {}) for (const key of ent.keys[k]) s.add(key.f);
    return [...s].sort((a, b) => a - b);
  }
  sceneValues(frame) {
    const out = { ...this.settings };
    for (const k in this.settingsKeys) if (this.settingsKeys[k].length) out[k] = evalTrack(this.settingsKeys[k], frame);
    return out;
  }

  // ---- files ----
  toJSON(extra = {}) {
    return { format: FORMAT, version: 1, objects: this.objects, materials: this.materials, settings: this.settings, settingsKeys: this.settingsKeys, render: this.render, next: this.next, ...extra };
  }
  load(text) {
    const d = typeof text === 'string' ? JSON.parse(text) : text;
    if (d.format !== FORMAT) throw new Error('This is not a Strobe scene');
    this.clear();
    this.objects = (d.objects || []).filter((o) => TYPES[o.type]).map((o) => ({ ...o, params: { ...defaults(TYPES[o.type].params), ...o.params }, keys: o.keys || {} }));
    this.materials = (d.materials || []).map((m) => ({ ...m, params: { ...defaults(MATERIAL_PARAMS), ...m.params }, keys: m.keys || {} }));
    Object.assign(this.settings, d.settings || {});
    this.settingsKeys = d.settingsKeys || {};
    Object.assign(this.render, d.render || {});
    const ids = [...this.objects, ...this.materials].map((o) => +String(o.id).slice(1) || 0);
    this.next = Math.max(d.next || 1, ...ids.map((n) => n + 1), 1);
    return d;
  }
}
