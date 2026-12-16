// The Lathe viewport: draws the scene, joints and cameras, picks objects and components,
// and hosts the move/rotate/scale manipulator. Helpers live on layer 1 so playblasts leave them out.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { buildObjects, meshGeometry, applyLocal, focalToFov, bindSkins } from './build.js';
import { edgeKey, parseEdge } from '../../../shared/mesh/polyops.js';
import { LiveTrace } from '../../../shared/render/pathtracer.js';

const HELPER = 1;
const helperize = (o) => { o.traverse((c) => c.layers.set(HELPER)); return o; };
const ACC = new THREE.Color('#ff9f43');

export class View {
  constructor(el) {
    this.el = el;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.prepend(this.renderer.domElement);
    this.three = new THREE.Scene();
    this.three.background = new THREE.Color('#2b3237');
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.05, 1000);
    this.camera.position.set(6, 4.5, 8);
    this.camera.layers.enable(HELPER);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 1, 0);
    this.controls.enableDamping = true;
    this.three.add(new THREE.HemisphereLight('#e8eef2', '#3a3530', 1.3));
    const sun = new THREE.DirectionalLight('#fff4e6', 2.0); sun.position.set(5, 9, 6); this.three.add(sun);
    const fill = new THREE.DirectionalLight('#cfe0ff', 0.6); fill.position.set(-6, 3, -4); this.three.add(fill);
    this.grid = helperize(new THREE.GridHelper(20, 20, '#59656c', '#3c464c'));
    this.three.add(this.grid);
    this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
    this.gizmo.setSize(0.9);
    this.three.add(helperize(this.gizmo.getHelper()));
    this.gizmo.addEventListener('dragging-changed', (e) => { this.controls.enabled = !e.value && !this.looking; });
    this.pivot = new THREE.Object3D(); this.three.add(this.pivot);
    this.root = null; this.map = new Map(); this.helpers = []; this.overlay = null;
    this.ray = new THREE.Raycaster(); this.ray.layers.enableAll(); this.ray.params.Points.threshold = 0.05;
    this.looking = null;
    new ResizeObserver(() => this.resize()).observe(el);
    const loop = () => { this.controls.update(); this.render(); requestAnimationFrame(loop); };
    loop();
  }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(h, 1); this.camera.updateProjectionMatrix();
  }
  activeCamera() { return (this.looking && this.map.get(this.looking)) || this.camera; }
  render() {
    const cam = this.activeCamera();
    if (cam !== this.camera) { cam.aspect = this.camera.aspect; cam.updateProjectionMatrix(); cam.layers.disable(HELPER); }
    if (this.live && this.live.render(this.three, cam)) return;
    this.renderer.render(this.three, cam);
  }

  // Path-traced preview of the view. Helpers live on layer 1, so the tracer leaves them out automatically.
  setTrace(on) {
    if (on && !this.live) {
      try { this.live = new LiveTrace(this.renderer); } catch (e) { this.onTraceStatus?.(`Path tracing is not available here: ${e.message}`); return false; }
      this.live.onStatus = (t) => this.onTraceStatus?.(t);
      if (!this.ground) {
        this.ground = new THREE.Mesh(new THREE.CircleGeometry(400, 64).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#5b646a', roughness: 0.9 }));
        this.ground.position.y = -0.001;
        this.three.add(this.ground);
      }
    } else if (!on && this.live) { this.live.dispose(); this.live = null; this.onTraceStatus?.(''); }
    if (this.ground) this.ground.visible = !!this.live;
    return !!this.live;
  }
  lookThrough(id) {
    this.looking = id && this.map.get(id) ? id : null;
    this.controls.enabled = !this.looking;
    this.gizmo.enabled = !this.looking;
    this.gizmo.getHelper().visible = !this.looking && !!this.gizmo.object;
  }

  // Rebuilds every object from the scene (after adding, deleting, parenting or editing a mesh).
  rebuild(scene) {
    this.gizmo.detach();
    if (this.root) { this.three.remove(this.root); this.root.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); }); }
    const { root, map } = buildObjects(scene);
    this.root = root; this.map = map; this.scene = scene; this.helpers = [];
    for (const n of scene.nodes) {
      const o = map.get(n.id);
      if (n.type === 'joint') this.addJointHelper(o, n);
      if (n.type === 'camera') this.addCameraHelper(o, n);
      if (n.type === 'group') { const a = helperize(new THREE.AxesHelper(0.4)); o.add(a); }
    }
    this.three.add(root);
    this.lookThrough(scene.lookThrough);
    this.sync(scene);
  }

  addJointHelper(o, n) {
    const mat = new THREE.MeshBasicMaterial({ color: '#4fb3ff', depthTest: false, transparent: true, opacity: 0.9 });
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), mat);
    ball.renderOrder = 10; ball.userData.pick = n.id; ball.userData.joint = true;
    o.add(helperize(ball));
    const bones = [];
    for (const c of this.scene.children(n.id).filter((c) => c.type === 'joint')) {
      const g = new THREE.ConeGeometry(0.05, 1, 4, 1); g.translate(0, 0.5, 0);
      const b = new THREE.Mesh(g, mat.clone()); b.material.opacity = 0.55; b.renderOrder = 9; b.userData.pick = n.id; b.userData.to = c.id;
      o.add(helperize(b)); bones.push(b);
    }
    this.helpers.push({ id: n.id, ball, bones, kind: 'joint' });
  }
  addCameraHelper(o, n) {
    const s = 0.25, L = [0, 0, 0, -s * 1.6, -s, -s * 2.4, 0, 0, 0, s * 1.6, -s, -s * 2.4, 0, 0, 0, s * 1.6, s, -s * 2.4, 0, 0, 0, -s * 1.6, s, -s * 2.4,
      -s * 1.6, -s, -s * 2.4, s * 1.6, -s, -s * 2.4, s * 1.6, -s, -s * 2.4, s * 1.6, s, -s * 2.4, s * 1.6, s, -s * 2.4, -s * 1.6, s, -s * 2.4, -s * 1.6, s, -s * 2.4, -s * 1.6, -s, -s * 2.4,
      -s * 0.6, s * 1.15, -s * 2.4, s * 0.6, s * 1.15, -s * 2.4, s * 0.6, s * 1.15, -s * 2.4, 0, s * 1.6, -s * 2.4, 0, s * 1.6, -s * 2.4, -s * 0.6, s * 1.15, -s * 2.4];
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(L, 3));
    const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: '#d8dde0' }));
    const proxy = new THREE.Mesh(new THREE.BoxGeometry(s * 3.2, s * 2.2, s * 2.4).translate(0, 0, -s * 1.2), new THREE.MeshBasicMaterial({ visible: false }));
    proxy.userData.pick = n.id;
    o.add(helperize(lines), helperize(proxy));
    this.helpers.push({ id: n.id, lines, kind: 'camera' });
  }

  // Moves everything to the scene's current frame.
  sync(scene) {
    for (const n of scene.nodes) {
      const o = this.map.get(n.id);
      if (!o) continue;
      applyLocal(o, scene.local(n));
      o.visible = n.vis !== false;
      if (n.type === 'camera') { o.fov = focalToFov(n.focal || 35); o.updateProjectionMatrix(); }
    }
    this.root?.updateMatrixWorld(true);
    for (const h of this.helpers) for (const b of h.bones || []) {
      const c = this.map.get(b.userData.to), d = c.position.clone(), l = d.length();
      b.visible = l > 1e-4;
      if (l > 1e-4) { b.scale.set(Math.min(1, l * 0.6), l, Math.min(1, l * 0.6)); b.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()); }
    }
  }

  // Highlights selected objects; component mode shows the active mesh's points, edges and faces.
  highlight(sel, comp) {
    for (const [id, o] of this.map) if (o.material?.emissive) o.material.emissive.set(sel.includes(id) ? '#3a2408' : '#000000');
    for (const h of this.helpers) {
      const on = sel.includes(h.id), c = on ? ACC : new THREE.Color(h.kind === 'joint' ? '#4fb3ff' : '#d8dde0');
      if (h.ball) { h.ball.material.color.copy(c); h.bones.forEach((b) => b.material.color.copy(c)); }
      if (h.lines) h.lines.material.color.copy(c);
    }
    this.setOverlay(sel, comp);
  }

  setOverlay(sel, comp) {
    if (this.overlay) { this.overlay.parent?.remove(this.overlay); this.overlay.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); this.overlay = null; }
    const id = sel[sel.length - 1], n = id && this.scene?.get(id), o = id && this.map.get(id);
    if (!n || n.type !== 'mesh' || n.skin || !o) return;
    const m = n.mesh, P = m.P, grp = new THREE.Group(), edges = new Set();
    m.F.forEach((pr) => pr.forEach((a, i) => edges.add(edgeKey(a, pr[(i + 1) % pr.length]))));
    const lineGeo = (keys) => { const a = []; for (const k of keys) for (const i of parseEdge(k)) a.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(a, 3)); return g; };
    const inComp = comp.mode !== 'object';
    grp.add(new THREE.LineSegments(lineGeo(edges), new THREE.LineBasicMaterial({ color: inComp ? '#1d2327' : '#ffb565', transparent: true, opacity: inComp ? 0.9 : 0.55 })));
    if (comp.mode === 'vertex') {
      const all = new THREE.BufferGeometry(); all.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
      grp.add(new THREE.Points(all, new THREE.PointsMaterial({ color: '#2a1d6b', size: 5, sizeAttenuation: false })));
      const s = []; for (const i of comp.items) s.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(s, 3));
      const pts = new THREE.Points(sg, new THREE.PointsMaterial({ color: ACC, size: 8, sizeAttenuation: false, depthTest: false })); pts.renderOrder = 5; grp.add(pts);
    }
    if (comp.mode === 'edge' && comp.items.size) {
      const l = new THREE.LineSegments(lineGeo(comp.items), new THREE.LineBasicMaterial({ color: ACC, depthTest: false })); l.renderOrder = 5; grp.add(l);
    }
    if (comp.mode === 'face' && comp.items.size) {
      const f = meshGeometry({ P, F: [...comp.items].map((i) => m.F[i]).filter(Boolean) });
      grp.add(new THREE.Mesh(f, new THREE.MeshBasicMaterial({ color: ACC, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false })));
    }
    o.add(helperize(grp));
    grp.userData.noTrace = true;
    this.overlay = grp;
  }

  // Replaces one mesh's triangles after its points moved, without rebuilding the scene.
  updateMesh(n) {
    const o = this.map.get(n.id);
    if (!o) return;
    o.geometry.dispose();
    o.geometry = meshGeometry(n.mesh, n.skin);
    if (n.skin) bindSkins(this.scene, this.map);
  }

  ndc(e) { const r = this.renderer.domElement.getBoundingClientRect(); return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); }
  // Joints and cameras win over meshes, so you can click a joint inside a body.
  pickObject(e) {
    this.ray.setFromCamera(this.ndc(e), this.activeCamera());
    const helpers = [], meshes = [];
    this.root?.traverse((o) => { if (o.userData.pick) helpers.push(o); else if (o.isMesh && o.userData.id && o.visible) meshes.push(o); });
    const h = this.ray.intersectObjects(helpers, false).find((x) => visibleUp(x.object));
    if (h) return h.object.userData.pick;
    const m = this.ray.intersectObjects(meshes, false).find((x) => visibleUp(x.object));
    return m ? m.object.userData.id : null;
  }
  // Finds the vertex, edge or face under the mouse on one mesh.
  pickComponent(e, n, mode) {
    const o = this.map.get(n.id);
    this.ray.setFromCamera(this.ndc(e), this.activeCamera());
    const hit = this.ray.intersectObject(o, false)[0];
    if (!hit) return null;
    const f = o.geometry.userData.triPrim[hit.faceIndex], pr = n.mesh.F[f];
    if (mode === 'face') return f;
    const local = o.worldToLocal(hit.point.clone()), P = n.mesh.P, V = (i) => new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
    if (mode === 'vertex') return pr.reduce((best, i) => (V(i).distanceTo(local) < V(best).distanceTo(local) ? i : best), pr[0]);
    let best = null, bd = Infinity;
    pr.forEach((a, i) => { const b = pr[(i + 1) % pr.length], seg = new THREE.Line3(V(a), V(b)), d = seg.closestPointToPoint(local, true, new THREE.Vector3()).distanceTo(local); if (d < bd) { bd = d; best = edgeKey(a, b); } });
    return best;
  }
  // A point on the plane through `at` facing the camera, for placing joints.
  pointOnViewPlane(e, at) {
    this.ray.setFromCamera(this.ndc(e), this.activeCamera());
    const n = this.activeCamera().getWorldDirection(new THREE.Vector3()), plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, at);
    return this.ray.ray.intersectPlane(plane, new THREE.Vector3());
  }

  frame(ids) {
    const box = new THREE.Box3();
    for (const id of ids.length ? ids : [...this.map.keys()].filter((k) => !this.map.get(k).isCamera)) { const o = this.map.get(id); if (o) box.expandByObject(o); if (o?.isBone || o?.isCamera) box.expandByPoint(o.getWorldPosition(new THREE.Vector3())); }
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3()), r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.6);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(c); this.camera.position.copy(c).addScaledVector(dir, r * 2.8);
  }
}

function visibleUp(o) { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; }
