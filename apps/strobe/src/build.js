// Turns the scene at one frame into a three.js object tree.
// Helpers that should show in the viewport but never in a render (spline lines, field shapes, light icons) go on layer 1.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { TYPES } from './types.js';
import { splineShapes, splineCurves, sweepGeometry } from './splines.js';
import { layoutClones, applyEffector, applyDelay, fieldWeight, sampleSurface } from './mograph.js';

const DEG = Math.PI / 180;
export const HELPER = 1;
let areaReady = false;

// Geometry and materials are kept between frames and rebuilt only when their settings change.
export class Caches {
  constructor() { this.geo = new Map(); this.mat = new Map(); this.tick = 0; }
  geometry(key, make) {
    let e = this.geo.get(key);
    if (!e) { e = { g: make() }; this.geo.set(key, e); }
    e.t = this.tick;
    return e.g;
  }
  // Frees geometry the latest build did not use, once the cache gets big.
  sweep() {
    if (this.geo.size < 160) return;
    for (const [k, e] of this.geo) if (e.t !== this.tick) { e.g.dispose(); this.geo.delete(k); }
  }
}

function helperify(o) { o.traverse((c) => c.layers.set(HELPER)); return o; }
const lineMat = (color) => new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85, depthTest: true });

export class Evaluator {
  constructor(scene, frame, caches, { selected = null } = {}) {
    this.scene = scene; this.frame = frame; this.caches = caches; this.selected = selected;
    this.fps = scene.settings.fps || 30;
    this.time = frame / this.fps;
    this.vals = new Map();
    this.worlds = new Map();
    this.others = new Map();
    this.stats = { clones: 0, objects: 0 };
  }

  at(frame) {
    if (frame === this.frame) return this;
    let e = this.others.get(frame);
    if (!e) { e = new Evaluator(this.scene, frame, this.caches); this.others.set(frame, e); }
    return e;
  }

  v(ent) {
    let v = this.vals.get(ent.id);
    if (!v) { v = this.scene.values(ent, this.frame); this.vals.set(ent.id, v); }
    return v;
  }

  local(ent) {
    const v = this.v(ent), m = new THREE.Matrix4();
    if (!v.pos) return m;
    const r = v.rot || [0, 0, 0], s = v.scl || [1, 1, 1];
    return m.compose(new THREE.Vector3(...v.pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0] * DEG, r[1] * DEG, r[2] * DEG)), new THREE.Vector3(...s));
  }
  world(ent) {
    let w = this.worlds.get(ent.id);
    if (w) return w;
    const p = ent.parent && this.scene.obj(ent.parent);
    w = p ? this.world(p).clone().multiply(this.local(ent)) : this.local(ent);
    this.worlds.set(ent.id, w);
    return w;
  }

  // ---- materials ----
  materialId(ent) {
    for (let o = ent; o; o = this.scene.obj(o.parent)) if (o.params.mat) return o.params.mat;
    return '';
  }
  material(id, forClones = false) {
    const key = id + (forClones ? ':c' : ''), m = this.scene.byId(id);
    let mat = this.caches.mat.get(key);
    if (!mat) { mat = new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide }); mat.userData.mid = id; this.caches.mat.set(key, mat); }
    const v = m ? this.scene.values(m, this.frame) : { color: '#c9cfd3', metalness: 0, roughness: 0.45, clearcoat: 0, transmission: 0, ior: 1.5, emissive: '#ffffff', glow: 0, opacity: 1 };
    mat.color.set(forClones ? '#ffffff' : v.color);
    mat.metalness = v.metalness; mat.roughness = v.roughness; mat.clearcoat = v.clearcoat;
    mat.transmission = v.transmission; mat.ior = v.ior; mat.thickness = v.transmission ? 0.5 : 0;
    mat.emissive.set(v.emissive); mat.emissiveIntensity = v.glow;
    mat.opacity = v.opacity; mat.transparent = v.opacity < 1;
    mat.userData.base = v.color;
    return mat;
  }

  mesh(ent, geo) {
    const m = new THREE.Mesh(geo, this.material(this.materialId(ent)));
    m.castShadow = m.receiveShadow = true;
    return m;
  }

  // ---- the tree ----
  build() {
    const root = new THREE.Group();
    this.caches.tick++;
    for (const ent of this.scene.roots()) { const o = this.node(ent); if (o) root.add(o); }
    return root;
  }

  place(o, ent) {
    const v = this.v(ent);
    if (v.pos) o.position.set(...v.pos);
    if (v.rot) o.rotation.set(v.rot[0] * DEG, v.rot[1] * DEG, v.rot[2] * DEG);
    if (v.scl) o.scale.set(...v.scl);
    o.userData.oid = ent.id;
    return o;
  }

  node(ent, consumed = false, withKids = true) {
    if (!ent.visible) return null;
    const T = TYPES[ent.type], v = this.v(ent);
    this.stats.objects++;
    let o = null, kids = true;
    switch (T.cat) {
      case 'primitive': o = ent.type === 'null' ? new THREE.Group() : this.mesh(ent, this.primitive(ent.type, v)); break;
      case 'spline': o = consumed ? null : this.splineLines(ent, v); break;
      case 'generator': o = this.generator(ent, v); kids = false; break;
      case 'field': o = consumed ? null : this.fieldShape(ent, v); break;
      case 'effector': return null;
      case 'scene': o = this.sceneObject(ent, v); break;
    }
    if (!o) return null;
    this.place(o, ent);
    if (kids && withKids) for (const c of this.scene.children(ent.id)) { const k = this.node(c); if (k) o.add(k); }
    return o;
  }

  primitive(type, v) {
    const key = type + JSON.stringify(v, ['size', 'round', 'segs', 'radius', 'height', 'caps', 'bottom', 'top', 'ring', 'pipe', 'w', 'h']);
    return this.caches.geometry(key, () => {
      switch (type) {
        case 'cube': return v.round > 0 ? new RoundedBoxGeometry(...v.size, v.segs, Math.min(...v.size) / 2 * v.round) : new THREE.BoxGeometry(...v.size);
        case 'sphere': return new THREE.SphereGeometry(v.radius, v.segs, Math.max(2, v.segs >> 1));
        case 'cylinder': return new THREE.CylinderGeometry(v.radius, v.radius, v.height, v.segs, 1, !v.caps);
        case 'cone': return new THREE.CylinderGeometry(v.top, v.bottom, v.height, v.segs);
        case 'torus': return new THREE.TorusGeometry(v.ring, v.pipe, Math.max(3, v.segs >> 1), v.segs);
        case 'plane': return new THREE.PlaneGeometry(v.w, v.h, v.segs, v.segs).rotateX(-Math.PI / 2);
        case 'capsule': return new THREE.CapsuleGeometry(v.radius, v.height, 8, 24);
      }
      return new THREE.BufferGeometry();
    });
  }

  splineLines(ent, v) {
    const g = new THREE.Group(), col = ent.id === this.selected ? '#ffd23f' : '#c9a3ff';
    for (const c of splineCurves(ent.type, v)) {
      const geo = new THREE.BufferGeometry().setFromPoints(c.pts);
      g.add(c.closed ? new THREE.LineLoop(geo, lineMat(col)) : new THREE.Line(geo, lineMat(col)));
    }
    return helperify(g);
  }

  fieldShape(ent, v) {
    const col = ent.id === this.selected ? '#ffd23f' : '#b59a2a';
    let geo;
    if (ent.type === 'sphereField') geo = new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(v.radius, 2));
    else if (ent.type === 'boxField') geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(...v.size));
    else if (ent.type === 'linearField') {
      const L = v.length / 2;
      geo = new THREE.BufferGeometry().setFromPoints([[-L, 0, 0], [L, 0, 0], [L, 0, 0], [L - 0.3, 0.2, 0], [L, 0, 0], [L - 0.3, -0.2, 0], [-L, -1, 0], [-L, 1, 0], [L, -1, 0], [L, 1, 0]].map((p) => new THREE.Vector3(...p)));
    } else geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
    return helperify(new THREE.LineSegments(geo, lineMat(col)));
  }

  sceneObject(ent, v) {
    if (ent.type === 'floor') {
      const geo = this.caches.geometry('floor', () => new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2));
      const cached = (k, make) => this.caches.mat.get(k) || this.caches.mat.set(k, make()).get(k);
      const m = v.shadowOnly ? new THREE.Mesh(geo, cached('shadow', () => new THREE.ShadowMaterial({ opacity: 0.35 })))
        : this.materialId(ent) ? this.mesh(ent, geo) : new THREE.Mesh(geo, cached('floor', () => new THREE.MeshStandardMaterial({ color: '#30383d', roughness: 0.9 })));
      m.receiveShadow = true; m.castShadow = false;
      return m;
    }
    if (ent.type === 'camera') {
      const g = new THREE.Group(), cam = new THREE.PerspectiveCamera(v.fov, 16 / 9, 0.05, 2000);
      g.add(cam); g.userData.camera = cam;
      if (v.target) { const t = this.scene.obj(v.target); if (t) g.userData.lookAt = new THREE.Vector3().setFromMatrixPosition(this.world(t)); }
      const icon = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.ConeGeometry(0.4, 0.7, 4, 1, true).rotateX(Math.PI / 2).rotateZ(Math.PI / 4).translate(0, 0, -0.35)), lineMat(ent.id === this.selected ? '#ffd23f' : '#9aa7ad'));
      g.add(helperify(icon));
      return g;
    }
    // light
    const g = new THREE.Group(), col = new THREE.Color(v.color);
    let L;
    if (v.kind === 'point') { L = new THREE.PointLight(col, v.intensity, 0, 2); }
    else if (v.kind === 'spot') { L = new THREE.SpotLight(col, v.intensity, 0, v.angle * DEG, v.soft, 2); }
    else if (v.kind === 'sun') { L = new THREE.DirectionalLight(col, v.intensity / 10); const s = L.shadow.camera; s.left = s.bottom = -15; s.right = s.top = 15; s.near = 0.1; s.far = 120; }
    else {
      if (!areaReady) { RectAreaLightUniformsLib.init(); areaReady = true; }
      L = new THREE.RectAreaLight(col, v.intensity / 4, v.w, v.h);
    }
    if (L.shadow && v.shadows && v.kind !== 'area') { L.castShadow = true; L.shadow.mapSize.set(2048, 2048); L.shadow.bias = -0.0004; L.shadow.normalBias = 0.02; L.shadow.radius = 4; }
    if (L.target) { L.target.position.set(0, 0, -1); g.add(L.target); }
    g.add(L);
    const icon = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), new THREE.MeshBasicMaterial({ color: ent.id === this.selected ? '#ffd23f' : col }));
    g.add(helperify(icon));
    if (v.kind !== 'point') g.add(helperify(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1.2)]), lineMat('#ffd23f'))));
    g.userData.light = true;
    return g;
  }

  // ---- generators ----
  generator(ent, v) {
    const kids = this.scene.children(ent.id).filter((c) => c.visible);
    if (ent.type === 'extrude') {
      const g = new THREE.Group();
      for (const c of kids) {
        if (TYPES[c.type].cat !== 'spline') continue;
        const cv = this.v(c), shapes = splineShapes(c.type, cv);
        if (!shapes.length) continue;
        const key = 'ext' + c.type + JSON.stringify(cv, ['radius', 'w', 'h', 'round', 'points', 'outer', 'inner', 'sides', 'text', 'size', 'font', 'align']) + [v.depth, v.bevel, v.bevelSegs];
        const geo = this.caches.geometry(key, () => {
          const b = Math.min(v.bevel, v.depth / 2);
          return new THREE.ExtrudeGeometry(shapes, { depth: Math.max(0.0001, v.depth - b * 2), bevelEnabled: b > 0, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: v.bevelSegs, curveSegments: 14 }).translate(0, 0, -(v.depth - b * 2) / 2);
        });
        g.add(this.place(this.mesh(c.params.mat ? c : ent, geo), c));
      }
      return g;
    }
    if (ent.type === 'sweep') {
      const sp = kids.filter((c) => TYPES[c.type].cat === 'spline');
      if (sp.length < 2) return new THREE.Group();
      const [prof, path] = sp, pv = this.v(prof), qv = this.v(path);
      const pc = splineCurves(prof.type, pv, 48)[0], qc = splineCurves(path.type, qv, 96)[0];
      if (!pc || !qc) return new THREE.Group();
      const key = 'swp' + JSON.stringify([prof.type, pv, path.type, qv, v.start, v.end, v.endScale, v.twist, v.profileScale, v.segs, v.caps]);
      const geo = this.caches.geometry(key, () => {
        const pm = this.local(path), pts = qc.pts.map((p) => p.clone().applyMatrix4(pm));
        return sweepGeometry(pc.pts.map((p) => new THREE.Vector2(p.x, p.y)), pts, qc.closed, v);
      });
      return this.mesh(ent, geo);
    }
    if (ent.type === 'lathe') {
      const sp = kids.find((c) => TYPES[c.type].cat === 'spline');
      if (!sp) return new THREE.Group();
      const sv = this.v(sp), c = splineCurves(sp.type, sv, 64)[0];
      if (!c) return new THREE.Group();
      const key = 'lathe' + JSON.stringify([sp.type, sv, v.angle, v.segs]);
      const geo = this.caches.geometry(key, () => {
        const m = this.local(sp), pts = c.pts.map((p) => { const q = p.clone().applyMatrix4(m); return new THREE.Vector2(Math.abs(q.x), q.y); });
        if (c.closed) pts.push(pts[0].clone());
        return new THREE.LatheGeometry(pts, v.segs, 0, v.angle * DEG);
      });
      return this.mesh(ent, geo);
    }
    // cloner and array: copies of the children, drawn instanced
    const templates = kids.map((c) => this.template(c)).filter(Boolean);
    if (!templates.length) return new THREE.Group();
    const clones = ent.type === 'array' ? this.arrayClones(v) : this.clones(ent, templates.length);
    this.stats.clones += clones.length;
    return this.instance(ent, templates, clones);
  }

  arrayClones(v) {
    const out = [];
    for (let i = 0; i < v.copies; i++) {
      const a = (i / v.copies) * Math.PI * 2, y = v.amp * Math.sin(a * v.freq + this.time * v.speed * Math.PI * 2);
      out.push({ i, t: i, p: [Math.cos(a) * v.radius, y, Math.sin(a) * v.radius], r: [0, -a / DEG + 90, 0], s: [1, 1, 1], c: [1, 1, 1], cw: 0 });
    }
    return out;
  }

  // Builds one child as a set of parts: {geo, mat, mats: Matrix4[], colors|null} relative to the child's own origin.
  template(ent) {
    const o = this.node(ent, true);
    if (!o) return null;
    o.updateMatrixWorld(true);
    const parts = [];
    o.traverse((m) => {
      if (!m.isMesh || m.layers.mask !== 1 || !m.geometry) return;
      if (m.isInstancedMesh) {
        const mats = [], colors = m.instanceColor ? [] : null, tmp = new THREE.Matrix4();
        for (let k = 0; k < m.count; k++) {
          m.getMatrixAt(k, tmp); mats.push(m.matrixWorld.clone().multiply(tmp));
          if (colors) colors.push(new THREE.Color().fromArray(m.instanceColor.array, k * 3));
        }
        parts.push({ geo: m.geometry, mat: m.material, mats, colors, nested: true });
        m.dispose();
      } else parts.push({ geo: m.geometry, mat: m.material, mats: [m.matrixWorld.clone()], colors: null });
    });
    return { ent, parts };
  }

  // Lays out a cloner's clones and runs its effectors. upto limits how many effectors run (for Delay).
  clones(ent, nTemplates, upto = Infinity) {
    const v = this.v(ent);
    let samples = [];
    if (v.mode === 'object') samples = this.surfaceSamples(ent, v);
    const clones = layoutClones(v, nTemplates, samples);
    const cw = this.world(ent), effs = (v.effectors || []).map((id) => this.scene.obj(id)).filter((e) => e && e.visible && TYPES[e.type].cat === 'effector');
    for (let k = 0; k < effs.length && k < upto; k++) {
      const e = effs[k], ev = this.v(e), weight = this.weigher(ev.fields, cw);
      if (e.type === 'delay') applyDelay(ev, clones, weight, (back) => this.at(Math.max(this.scene.settings.start, this.frame - back)).clones(ent, nTemplates, k));
      else applyEffector(e.type, ev, clones, weight, { time: this.time });
    }
    return clones;
  }

  // Returns clone => field weight (strongest of the ticked fields, or 1 when none are).
  weigher(fieldIds, clonerWorld) {
    const fields = (fieldIds || []).map((id) => this.scene.obj(id)).filter((f) => f && f.visible && TYPES[f.type].cat === 'field');
    if (!fields.length) return () => 1;
    const inv = fields.map((f) => this.world(f).clone().invert()), fv = fields.map((f) => this.v(f)), p = new THREE.Vector3(), q = new THREE.Vector3();
    return (c) => {
      p.set(c.p[0], c.p[1], c.p[2]).applyMatrix4(clonerWorld);
      let w = 0;
      for (let k = 0; k < fields.length; k++) {
        q.copy(p).applyMatrix4(inv[k]);
        w = Math.max(w, fieldWeight(fields[k].type, fv[k], [q.x, q.y, q.z], [p.x, p.y, p.z], this.time));
      }
      return w;
    };
  }

  surfaceSamples(ent, v) {
    const t = v.target && this.scene.obj(v.target);
    if (!t || t.id === ent.id || this.scene.isDescendant(t.id, ent.id)) return [];
    const o = this.node(t, true, false);
    if (!o) return [];
    // into the cloner's space: cloner⁻¹ · target parent world · (target local already on o)
    const parentW = t.parent ? this.world(this.scene.obj(t.parent)) : new THREE.Matrix4();
    const toCloner = this.world(ent).clone().invert().multiply(parentW);
    o.updateMatrixWorld(true);
    const pos = [], nrm = [], a = new THREE.Vector3(), n = new THREE.Vector3(), nm = new THREE.Matrix3();
    o.traverse((m) => {
      if (!m.isMesh || m.isInstancedMesh || m.layers.mask !== 1) return;
      const M = toCloner.clone().multiply(m.matrixWorld);
      nm.getNormalMatrix(M);
      const g = m.geometry, P = g.attributes.position, N = g.attributes.normal, I = g.index;
      const cnt = I ? I.count : P.count;
      for (let k = 0; k < cnt; k++) {
        const j = I ? I.getX(k) : k;
        a.fromBufferAttribute(P, j).applyMatrix4(M); pos.push(a.x, a.y, a.z);
        if (N) { n.fromBufferAttribute(N, j).applyMatrix3(nm).normalize(); nrm.push(n.x, n.y, n.z); } else nrm.push(0, 1, 0);
      }
    });
    return sampleSurface(pos, nrm, v.count, v.seed, v.spread === 'points');
  }

  instance(ent, templates, clones) {
    const g = new THREE.Group(), byT = templates.map(() => []);
    for (const c of clones) byT[c.t % templates.length].push(c);
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), P = new THREE.Vector3(), S = new THREE.Vector3(), base = new THREE.Color(), cc = new THREE.Color();
    templates.forEach((tp, ti) => {
      const list = byT[ti];
      if (!list.length) return;
      const tinted = list.some((c) => c.cw > 0);
      for (const part of tp.parts) {
        const n = list.length * part.mats.length;
        const colored = tinted || part.colors;
        const mid = part.mat.userData.mid ?? '';
        const mat = colored && part.mat.isMeshPhysicalMaterial ? this.material(mid, true) : part.mat;
        const im = new THREE.InstancedMesh(part.geo, mat, n);
        im.castShadow = im.receiveShadow = true;
        base.set(part.mat.userData.base || '#c9cfd3');
        let k = 0;
        for (const c of list) {
          E.set(c.r[0] * DEG, c.r[1] * DEG, c.r[2] * DEG);
          M.compose(P.fromArray(c.p), Q.setFromEuler(E), S.fromArray(c.s));
          for (let j = 0; j < part.mats.length; j++, k++) {
            im.setMatrixAt(k, M.clone().multiply(part.mats[j]));
            if (colored) {
              const b = part.colors ? part.colors[j] : base;
              cc.setRGB(c.c[0], c.c[1], c.c[2]);
              im.setColorAt(k, b.clone().lerp(cc, c.cw));
            }
          }
        }
        im.instanceMatrix.needsUpdate = true;
        im.computeBoundingSphere();
        im.userData.oid = ent.id;
        g.add(im);
      }
    });
    return g;
  }
}

// Finds the camera that renders: the first visible Camera object, if any.
export function sceneCamera(root) {
  let cam = null;
  root.traverse((o) => { if (!cam && o.userData.camera && o.visible) cam = o; });
  if (!cam) return null;
  root.updateMatrixWorld(true);
  if (cam.userData.lookAt) {
    // aim the group at the target, keeping its position
    const pos = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld), m = new THREE.Matrix4().lookAt(pos, cam.userData.lookAt, new THREE.Vector3(0, 1, 0));
    const q = new THREE.Quaternion().setFromRotationMatrix(m), pq = new THREE.Quaternion();
    cam.parent?.getWorldQuaternion(pq);
    cam.quaternion.copy(pq.invert().multiply(q));
    cam.updateMatrixWorld(true);
  }
  return cam.userData.camera;
}

export function disposeTree(root) {
  root?.traverse((o) => {
    if (o.isInstancedMesh) o.dispose();
    if (o.layers.mask !== 1) { o.geometry?.dispose(); o.material?.dispose?.(); }
    if (o.isLight && o.shadow?.map) o.shadow.dispose();
  });
}
