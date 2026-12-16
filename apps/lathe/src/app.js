// Lathe: 3D modelling, rigging and animation. Wires the scene, viewport, outliner, attribute editor,
// timeline and graph editor together, and talks to Electron through window.native.

import './app.css';
import * as THREE from 'three';
import { History } from '../../../shared/core/graph.js';
import { extrude, inset, bevel, loopCut, deleteFaces, edgeLoop, pointsOfFaces, pointsOfEdges, edgesOfFaces } from '../../../shared/mesh/polyops.js';
import { Timeline } from '../../../shared/ui/timeline.js';
import { GraphEditor } from '../../../shared/ui/graph-editor.js';
import { recordCanvas, videoType } from '../../../shared/io/playblast.js';
import { Scene, CHANNELS, meshToGeo, geoToMesh } from './scene.js';
import { View } from './view.js';
import { bindSkin, jointSet } from './rig.js';
import { toGLB, toSceneOBJ } from './exporters.js';
import { optimizeGLB } from '../../../shared/io/optimize-client.js';
import { buildDemo } from './demo.js';
import { registerLatheAutomation } from './automation.js';
import { edgeKey } from '../../../shared/mesh/polyops.js';
import pkg from '../package.json';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const native = window.native || null;
if (!native) document.body.classList.add('web');
const R2D = 180 / Math.PI;

let toastT = 0;
function toast(m) { const t = $('toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => (t.style.display = 'none'), 3800); }

/* ---------- state ---------- */
const AUTOSAVE = 'lathe.autosave.v1';
let scene = new Scene();
let sel = [];                                   // selected node ids, the last one is the primary
let comp = { mode: 'object', items: new Set() }; // component mode and selected vertices / edges / faces
let tool = 'translate', space = 'world', autoKey = false, jointTool = false, lastJoint = null;
let lastOp = null, playing = false, filePath = null, dirty = false;
const hiddenCurves = new Set();

const view = new View($('view'));
const primary = () => scene.get(sel[sel.length - 1]);

/* ---------- history and files ---------- */
const serialize = () => JSON.stringify(scene.toJSON());
function load(text, keepSel = false) {
  const d = typeof text === 'string' ? JSON.parse(text) : text;
  if (d.app !== 'lathe') throw new Error('Not a Lathe scene');
  scene = new Scene(d);
  if (!keepSel) { sel = []; comp.items.clear(); }
  sel = sel.filter((id) => scene.get(id));
  if (!primary() || primary().type !== 'mesh') comp.mode = 'object';
  comp.items = new Set([...comp.items].filter(() => comp.mode !== 'object'));
  lastOp = null;
  rebuild();
}
const history = new History(serialize, (s) => { load(s, true); markDirty(); });
history.commit = ((orig) => function () { const changed = orig.call(this); if (changed) markDirty(); try { localStorage.setItem(AUTOSAVE, this.last); } catch (e) { /* storage full */ } return changed; })(history.commit);
const commit = () => history.commit();

function markDirty() { dirty = true; updateTitle(); }
function updateTitle() {
  const name = filePath ? filePath.split(/[\\/]/).pop() : 'Untitled';
  $('file').textContent = name + (dirty ? ' (edited)' : '');
  document.title = name + (dirty ? ' • ' : ' — ') + 'Lathe';
  native?.setDocument({ path: filePath, dirty });
}

async function saveBytes(defaultName, filters, data, mime) {
  if (native) {
    const p = await native.saveDialog({ defaultName, filters });
    if (!p) return null;
    await native.writeFile(p, data);
    return p;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type: mime || 'application/octet-stream' }));
  a.download = defaultName; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return defaultName;
}
async function save(as) {
  scene.settle();
  const text = serialize();
  if (native && filePath && !as) { await native.writeFile(filePath, text); }
  else { const p = await saveBytes('scene.lathe', [{ name: 'Lathe scene', extensions: ['lathe'] }], text, 'application/json'); if (!p) return false; filePath = native ? p : null; }
  dirty = false; updateTitle(); toast('Saved'); return true;
}
async function confirmDiscard() { return !dirty || !native || native.confirm('Discard unsaved changes to this scene?'); }
async function open() {
  if (!(await confirmDiscard())) return;
  if (native) {
    const r = await native.openFile({ filters: [{ name: 'Lathe scene', extensions: ['lathe', 'json'] }] });
    if (!r) return;
    try { load(r.text); filePath = r.path; history.reset(); dirty = false; updateTitle(); } catch (e) { toast('Could not open that file: ' + e.message); }
    return;
  }
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.lathe,.json';
  inp.onchange = async () => { try { load(await inp.files[0].text()); history.reset(); dirty = false; updateTitle(); } catch (e) { toast('Could not open that file: ' + e.message); } };
  inp.click();
}
async function newScene(demo, force = false) {
  if (!force && !(await confirmDiscard())) return;
  scene = demo ? buildDemo() : new Scene();
  sel = []; comp = { mode: 'object', items: new Set() }; lastOp = null; filePath = null;
  rebuild(); view.frame([]); history.reset(); dirty = false; updateTitle(); commit();
}

async function exportGLB(level) {
  if (typeof level !== 'string') level = 'clean'; // toolbar buttons pass a click event
  try { const p = await saveBytes('scene.glb', [{ name: 'GLB', extensions: ['glb'] }], (await optimizeGLB(await toGLB(scene), level)).data, 'model/gltf-binary'); if (p) toast('Exported GLB with ' + (scene.anim.map.size ? 'animation, ' : '') + 'meshes, joints and cameras'); }
  catch (e) { toast('Export failed: ' + e.message); }
}
async function exportOBJ() { const p = await saveBytes('scene.obj', [{ name: 'OBJ', extensions: ['obj'] }], toSceneOBJ(scene), 'text/plain'); if (p) toast('Exported OBJ'); }

/* ---------- refresh ---------- */
function rebuild() {
  view.rebuild(scene);
  refreshSelection();
  renderTimeline();
}
function refreshSelection() {
  view.highlight(sel, comp);
  attachGizmo();
  renderOutliner(); renderAttrs(); renderModes(); renderCurves(); renderHud();
}
function setFrame(f) {
  scene.frame = Math.round(f);
  view.sync(scene);
  if (comp.mode !== 'object') placePivot();
  $('fnum').value = scene.frame;
  timeline.set(scene.frame, scene.start, scene.end);
  graph.draw(); updateAttrValues();
}
function renderTimeline() {
  $('fstart').value = scene.start; $('fend').value = scene.end; $('fps').value = String(scene.fps); $('fnum').value = scene.frame;
  timeline.set(scene.frame, scene.start, scene.end);
}

/* ---------- selection ---------- */
function select(ids, add = false) {
  if (add) { for (const id of ids) { const i = sel.indexOf(id); if (i >= 0) sel.splice(i, 1); else sel.push(id); } }
  else sel = ids.slice();
  if (comp.mode !== 'object' && primary()?.type !== 'mesh') comp.mode = 'object';
  comp.items.clear();
  refreshSelection();
  if (curveList().length) graph.frameAll();
}
function setMode(mode) {
  const n = primary();
  if (mode !== 'object' && (!n || n.type !== 'mesh')) { toast('Select a mesh first to edit its ' + mode + 's'); return; }
  if (mode !== 'object' && n.skin) { toast('This mesh is bound to joints. Unbind it (Rig tab) to edit its shape.'); return; }
  // Keep a matching selection when switching: faces -> their edges or points.
  const m = n && meshToGeo(n.mesh);
  let items = new Set();
  if (m && comp.items.size) {
    if (comp.mode === 'face' && mode === 'edge') items = edgesOfFaces(m, comp.items);
    if (comp.mode === 'face' && mode === 'vertex') items = pointsOfFaces(m, comp.items);
    if (comp.mode === 'edge' && mode === 'vertex') items = pointsOfEdges(comp.items);
  }
  comp = { mode, items };
  jointTool = false;
  refreshSelection();
}

/* ---------- manipulator ---------- */
function compPoints(n = primary()) {
  if (!n || comp.mode === 'object') return new Set();
  if (comp.mode === 'vertex') return new Set(comp.items);
  if (comp.mode === 'edge') return pointsOfEdges(comp.items);
  return pointsOfFaces(meshToGeo(n.mesh), comp.items);
}
function placePivot() {
  const n = primary(), o = n && view.map.get(n.id), pts = compPoints(n);
  if (!o || !pts.size) return false;
  const c = new THREE.Vector3(), P = n.mesh.P;
  for (const i of pts) c.add(new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]));
  c.divideScalar(pts.size).applyMatrix4(o.matrixWorld);
  view.pivot.position.copy(c);
  view.pivot.quaternion.copy(space === 'local' ? o.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion());
  view.pivot.scale.set(1, 1, 1);
  view.pivot.updateMatrixWorld(true);
  return true;
}
function attachGizmo() {
  const g = view.gizmo, n = primary();
  g.detach();
  if (tool === 'select' || jointTool || view.looking || !n) return;
  g.setMode(tool); g.setSpace(tool === 'scale' ? 'local' : space);
  if (comp.mode === 'object') { const o = view.map.get(n.id); if (o) g.attach(o); }
  else if (placePivot()) g.attach(view.pivot);
}
let drag = null;
view.gizmo.addEventListener('mouseDown', () => {
  const n = primary();
  if (!n) return;
  if (comp.mode === 'object') { drag = { n }; return; }
  const o = view.map.get(n.id);
  drag = { n, P: n.mesh.P.slice(), pts: compPoints(n), pivot: view.pivot.matrixWorld.clone(), world: o.matrixWorld.clone() };
});
view.gizmo.addEventListener('objectChange', () => {
  if (!drag) return;
  const n = drag.n;
  if (comp.mode === 'object') {
    const o = view.map.get(n.id), cur = scene.local(n);
    const vals = { t: o.position.toArray(), r: [o.rotation.x * R2D, o.rotation.y * R2D, o.rotation.z * R2D], s: o.scale.toArray() };
    for (const ch of CHANNELS) {
      const [k, a] = ch.split('.'), i = 'xyz'.indexOf(a), v = Math.round(vals[k][i] * 1e5) / 1e5;
      if (Math.abs(v - cur[k][i]) > 1e-6) scene.setChannel(n, ch, v, { autoKey });
    }
    view.sync(scene); updateAttrValues(); timeline.draw(); renderCurves();
    return;
  }
  view.pivot.updateMatrixWorld(true);
  const D = view.pivot.matrixWorld.clone().multiply(drag.pivot.clone().invert());
  const L = drag.world.clone().invert().multiply(D).multiply(drag.world), v = new THREE.Vector3(), P = n.mesh.P;
  for (const i of drag.pts) { v.set(drag.P[i * 3], drag.P[i * 3 + 1], drag.P[i * 3 + 2]).applyMatrix4(L); P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z; }
  view.updateMesh(n); view.setOverlay(sel, comp);
});
view.gizmo.addEventListener('mouseUp', () => {
  if (!drag) return;
  if (comp.mode !== 'object') { drag.n.mesh.P = drag.n.mesh.P.map((x) => Math.round(x * 1e6) / 1e6); lastOp = null; renderAttrs(); }
  drag = null; commit(); placePivot();
});

/* ---------- viewport clicks ---------- */
const canvas = view.renderer.domElement;
let downAt = null;
canvas.addEventListener('pointerdown', (e) => { downAt = view.gizmo.axis ? null : { x: e.clientX, y: e.clientY }; });
canvas.addEventListener('pointerup', (e) => {
  if (!downAt || e.button !== 0 || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4) return;
  downAt = null;
  if (view.looking) return;
  if (jointTool) return placeJoint(e);
  const n = primary(), add = e.shiftKey || e.metaKey || e.ctrlKey;
  if (comp.mode !== 'object' && n?.type === 'mesh') {
    const hit = view.pickComponent(e, n, comp.mode);
    if (hit == null) { if (!add) comp.items.clear(); }
    else if (add) { if (comp.items.has(hit)) comp.items.delete(hit); else comp.items.add(hit); }
    else comp.items = new Set([hit]);
    lastOp = null; refreshSelection(); return;
  }
  const id = view.pickObject(e);
  select(id ? [id] : [], add && !!id);
});
canvas.addEventListener('dblclick', (e) => {
  const n = primary();
  if (comp.mode !== 'edge' || !n) return;
  const hit = view.pickComponent(e, n, 'edge');
  if (hit == null) return;
  for (const k of edgeLoop(meshToGeo(n.mesh), hit)) comp.items.add(k);
  refreshSelection();
});

function placeJoint(e) {
  const parent = scene.get(lastJoint) || (primary()?.type === 'joint' ? primary() : null);
  const po = parent && view.map.get(parent.id);
  const at = po ? po.getWorldPosition(new THREE.Vector3()) : view.controls.target.clone();
  const p = view.pointOnViewPlane(e, at);
  if (!p) return;
  const j = scene.add('joint', 'joint1');
  if (parent) { j.parent = parent.id; po.updateMatrixWorld(true); p.applyMatrix4(po.matrixWorld.clone().invert()); }
  j.t = p.toArray().map((x) => Math.round(x * 1e4) / 1e4);
  lastJoint = j.id; sel = [j.id];
  rebuild(); commit();
  renderHud();
}
function setJointTool(on) {
  jointTool = on; lastJoint = null;
  if (on && comp.mode !== 'object') comp = { mode: 'object', items: new Set() };
  refreshSelection();
  if (on) toast('Click in the viewport to place joints. Each new joint is a child of the last. Press Enter or Esc to finish.');
}

/* ---------- create ---------- */
function created(n) { sel = [n.id]; comp = { mode: 'object', items: new Set() }; lastOp = null; rebuild(); commit(); }
function addPrimitive(kind) {
  const n = scene.addPrimitive(kind);
  const t = view.controls.target;
  if (Math.hypot(t.x, t.z) > 0.01) { n.t[0] = Math.round(t.x * 100) / 100; n.t[2] = Math.round(t.z * 100) / 100; }
  created(n);
}
function cameraFromView(n) {
  const c = view.camera;
  n.t = c.position.toArray().map((x) => Math.round(x * 1e4) / 1e4);
  n.r = [c.rotation.x * R2D, c.rotation.y * R2D, c.rotation.z * R2D].map((x) => Math.round(x * 1e3) / 1e3);
  if (scene.anim.withPrefix(n.id + '.').length || autoKey) scene.key(n, CHANNELS.slice(0, 6));
}
function addCamera() { const n = scene.add('camera', 'camera1', { focal: 35 }); cameraFromView(n); created(n); }
function addGroup() {
  const n = scene.add('group', 'group1');
  // Grouping a selection puts the selected objects under the new group.
  for (const id of sel) { const m = scene.get(id); if (m && !sel.includes(m.parent)) m.parent = n.id; }
  n.parent = null; created(n);
}

/* ---------- modelling ---------- */
// Runs a mesh operation, remembering the mesh before it so the "Adjust last" slider can redo it with a new amount.
let opAmount = null; // set by the control socket to run an operation with a given amount
function runOp(name, label, param, fn) {
  const n = primary();
  if (!n || n.type !== 'mesh') return toast('Select a mesh first');
  if (n.skin) return toast('Unbind the skin to edit this mesh');
  const before = n.mesh, beforeSel = new Set(comp.items), apply = (v) => {
    const r = fn(meshToGeo(before), [...beforeSel], v);
    if (!r) return false;
    n.mesh = geoToMesh(r.geo); comp.items = new Set(r.sel);
    return true;
  };
  const value = opAmount ?? param.value;
  if (!apply(value)) return;
  lastOp = { name, label, ...param, value, apply };
  if (name === 'extrude') { tool = 'translate'; }
  view.updateMesh(n); refreshSelection(); commit();
}
function needs(mode, what) { if (comp.mode !== mode || !comp.items.size) { toast(`Select ${what} first (${mode} mode, key ${{ vertex: 2, edge: 3, face: 4 }[mode]})`); return false; } return true; }
const ops = {
  extrude: () => needs('face', 'faces') && runOp('extrude', 'Extrude distance', { value: 0.3, min: -2, max: 2, step: 0.01 }, (g, s, v) => extrude(g, s, v)),
  inset: () => needs('face', 'faces') && runOp('inset', 'Inset amount', { value: 0.25, min: 0, max: 0.95, step: 0.01 }, (g, s, v) => inset(g, s, v)),
  bevel: () => {
    if (comp.mode === 'face' && comp.items.size) setMode('edge');
    if (!needs('edge', 'edges')) return;
    runOp('bevel', 'Bevel width', { value: 0.08, min: 0.005, max: 0.5, step: 0.005 }, (g, s, v) => { const r = bevel(g, s, v); return { geo: r.geo, sel: [] }; });
  },
  loopCut: () => {
    if (!needs('edge', 'an edge')) return;
    runOp('loopCut', 'Cut position', { value: 0.5, min: 0.02, max: 0.98, step: 0.01 }, (g, s, v) => loopCut(g, s[s.length - 1], v));
  },
  edgeLoop: () => { const n = primary(); if (!needs('edge', 'an edge')) return; const g = meshToGeo(n.mesh); for (const e of [...comp.items]) for (const k of edgeLoop(g, e)) comp.items.add(k); refreshSelection(); },
  deleteFaces: () => { if (!needs('face', 'faces')) return; const n = primary(); n.mesh = geoToMesh(deleteFaces(meshToGeo(n.mesh), [...comp.items]).geo); comp.items.clear(); lastOp = null; view.updateMesh(n); refreshSelection(); commit(); },
};

/* ---------- objects ---------- */
function deleteSelected() {
  if (comp.mode === 'face' && comp.items.size) return ops.deleteFaces();
  if (comp.mode !== 'object' || !sel.length) return;
  scene.remove(sel); sel = []; rebuild(); commit();
}
function duplicate() {
  if (!sel.length || comp.mode !== 'object') return;
  const ids = sel.filter((id) => !sel.some((o) => o !== id && scene.isAncestor(o, id))).map((id) => scene.duplicate(id).id);
  sel = ids; rebuild(); commit(); toast('Duplicated. Move it with W.');
}
// Parents keep their children where they are in the world (when the child is not animated).
function reparent(ids, parentId) {
  let changed = false;
  for (const id of ids) {
    const n = scene.get(id);
    if (!n || id === parentId || (parentId && scene.isAncestor(id, parentId)) || n.parent === parentId) continue;
    const o = view.map.get(id), po = parentId && view.map.get(parentId);
    if (o && !scene.anim.withPrefix(id + '.').length) {
      const m = (po ? po.matrixWorld.clone().invert() : new THREE.Matrix4()).multiply(o.matrixWorld), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
      m.decompose(p, q, s);
      const e = new THREE.Euler().setFromQuaternion(q, 'XYZ'), r4 = (x) => Math.round(x * 1e4) / 1e4;
      n.t = p.toArray().map(r4); n.r = [e.x * R2D, e.y * R2D, e.z * R2D].map(r4); n.s = s.toArray().map(r4);
    }
    n.parent = parentId || null; changed = true;
  }
  if (changed) { rebuild(); commit(); }
}
function parentSelection() { if (sel.length < 2) return toast('Select the children, then the new parent last, then press P'); reparent(sel.slice(0, -1), sel[sel.length - 1]); }

/* ---------- rigging ---------- */
function bind() {
  const meshes = sel.map((id) => scene.get(id)).filter((n) => n?.type === 'mesh'), joints = jointSet(scene, sel);
  if (!meshes.length || !joints.length) return toast('Select a mesh and the root joint (Shift-click to select both), then Bind skin');
  for (const m of meshes) bindSkin(scene, m.id, joints);
  comp = { mode: 'object', items: new Set() };
  sel = [joints[0]]; rebuild(); commit();
  toast(`Bound ${meshes.length} mesh${meshes.length > 1 ? 'es' : ''} to ${joints.length} joints. Rotate a joint (E) to bend it.`);
}
function unbind() {
  const meshes = sel.map((id) => scene.get(id)).filter((n) => n?.skin);
  if (!meshes.length) return toast('Select a bound mesh to unbind');
  for (const m of meshes) delete m.skin;
  rebuild(); commit(); toast('Unbound. The mesh is back in its original shape.');
}

/* ---------- animation ---------- */
function setKey(chans = CHANNELS) {
  if (!sel.length) return toast('Select something to key');
  for (const id of sel) scene.key(scene.get(id), chans);
  timeline.draw(); renderCurves(); updateAttrValues(); commit();
}
function deleteKeysHere() {
  let n = 0;
  for (const id of sel) for (const [, c] of scene.anim.withPrefix(id + '.')) if (c.remove(scene.frame)) n++;
  if (n) { scene.settle(); setFrame(scene.frame); renderCurves(); commit(); }
  toast(n ? 'Deleted keys on frame ' + scene.frame : 'No keys on this frame');
}
function stepKey(dir) {
  const frames = sel.length ? [...new Set(sel.flatMap((id) => scene.anim.keyFrames(id + '.')))].sort((a, b) => a - b) : [];
  const f = dir > 0 ? frames.find((x) => x > scene.frame) : frames.reverse().find((x) => x < scene.frame);
  if (f != null) setFrame(f);
}
let playT = 0;
function play(on = !playing) {
  playing = on; $('play').textContent = on ? 'Pause' : 'Play'; $('play').classList.toggle('on', on);
  if (!on) { scene.settle(); return; }
  let last = performance.now(), acc = 0;
  const tick = (now) => {
    if (!playing) return;
    acc += now - last; last = now;
    const step = 1000 / scene.fps;
    if (acc >= step) { const n = Math.floor(acc / step); acc -= n * step; let f = scene.frame + n; if (f > scene.end) f = scene.start; setFrame(f); }
    playT = requestAnimationFrame(tick);
  };
  cancelAnimationFrame(playT); playT = requestAnimationFrame(tick);
}

const timeline = new Timeline($('ruler'), {
  onFrame: (f) => { play(false); setFrame(f); scene.settle(); },
  getKeys: () => [...new Set(sel.flatMap((id) => scene.anim.keyFrames(id + '.')))],
});
const COLORS = { x: '#ff6b6b', y: '#7bd88f', z: '#5aa9ff' };
const LABEL = { t: 'Translate', r: 'Rotate', s: 'Scale' };
function curveList(all = false) {
  const out = [];
  for (const id of sel) {
    const n = scene.get(id);
    for (const [name, curve] of scene.anim.withPrefix(id + '.')) {
      if (!all && hiddenCurves.has(name)) continue;
      const [, k, a] = name.split('.');
      out.push({ id: name, label: `${n.name} ${LABEL[k]} ${a.toUpperCase()}`, color: COLORS[a], curve });
    }
  }
  return out;
}
const graph = new GraphEditor($('graphCanvas'), {
  getCurves: () => curveList(),
  getFrame: () => scene.frame,
  onFrame: (f) => { setFrame(f); scene.settle(); },
  onChange: (kind) => {
    if (kind === 'select') return;
    view.sync(scene); timeline.draw(); updateAttrValues();
    if (kind === 'edit') { scene.settle(); commit(); }
  },
});
function renderCurves() {
  const list = curveList(true);
  $('chanList').innerHTML = list.length ? list.map((c) => `<label><input type="checkbox" data-c="${esc(c.id)}" ${hiddenCurves.has(c.id) ? '' : 'checked'}><i style="background:${c.color}"></i>${esc(c.label)}</label>`).join('') : '<p class="dim">No animated channels on the selection.</p>';
  graph.draw();
}
$('chanList').addEventListener('change', (e) => { const c = e.target.dataset.c; if (!c) return; if (e.target.checked) hiddenCurves.delete(c); else hiddenCurves.add(c); graph.draw(); });

/* ---------- playblast ---------- */
async function playblast() {
  const cams = scene.nodes.filter((n) => n.type === 'camera');
  $('pbCam').innerHTML = '<option value="">Perspective view</option>' + cams.map((c) => `<option value="${c.id}" ${c.id === (scene.lookThrough || cams[0]?.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  $('pbInfo').textContent = `Frames ${scene.start} to ${scene.end} at ${scene.fps} fps. Saves as ${videoType()?.startsWith('video/mp4') ? 'MP4 (H.264)' : 'WebM'}.`;
  $('pbProg').value = 0; $('pbGo').disabled = false;
  $('pbDlg').classList.add('open');
}
let pbAbort = null;
async function runPlayblast(toPath = null, size = null, cam = null) {
  const [w, h] = size || $('pbRes').value.split('x').map(Number), camId = cam ?? $('pbCam').value;
  let saved = null;
  play(false);
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const r = new THREE.WebGLRenderer({ canvas: cv, antialias: true, preserveDrawingBuffer: true });
  r.setPixelRatio(1); r.setSize(w, h, false);
  const prev = scene.frame;
  pbAbort = new AbortController();
  $('pbGo').disabled = true;
  try {
    const { blob, ext } = await recordCanvas(cv, {
      fps: scene.fps, from: scene.start, to: scene.end, signal: pbAbort.signal,
      drawFrame: (f) => {
        setFrame(f);
        let cam;
        if (camId) { cam = view.map.get(camId).clone(); view.map.get(camId).getWorldPosition(cam.position); view.map.get(camId).getWorldQuaternion(cam.quaternion); }
        else cam = view.camera.clone();
        cam.aspect = w / h; cam.layers.set(0); cam.updateProjectionMatrix();
        r.render(view.three, cam);
      },
      onProgress: (p) => { $('pbProg').value = p; },
    });
    if (!pbAbort.signal.aborted) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      // From the control socket: written to exactly the path given (the result says which format it holds).
      const p = toPath ? (await native.writeFile(toPath, bytes), toPath)
        : await saveBytes('playblast.' + ext, [{ name: 'Video', extensions: [ext] }], bytes, blob.type);
      if (p) { toast('Playblast saved'); saved = { path: p, bytes: bytes.byteLength, format: ext }; }
    }
  } catch (e) { toast('Playblast failed: ' + e.message); if (toPath) { r.dispose(); pbAbort = null; setFrame(prev); throw e; } }
  r.dispose(); pbAbort = null;
  setFrame(prev);
  $('pbDlg').classList.remove('open');
  return saved;
}

/* ---------- outliner ---------- */
const ICON = { mesh: '▣', joint: '●', camera: '◧', group: '◇' };
function renderOutliner() {
  const rows = [];
  const walk = (parent, depth) => {
    for (const n of scene.nodes.filter((x) => (x.parent || null) === parent)) {
      rows.push(`<li draggable="true" data-id="${n.id}" class="${sel.includes(n.id) ? 'sel' : ''} ${n.vis === false ? 'hid' : ''}" style="padding-left:${10 + depth * 16}px">
        <i class="t-${n.type}">${ICON[n.type]}</i><span>${esc(n.name)}</span>${n.skin ? '<small title="Bound to joints">skin</small>' : ''}${scene.anim.withPrefix(n.id + '.').length ? '<small class="k" title="Animated">key</small>' : ''}
        <button class="eye" data-eye="${n.id}" title="Show or hide" aria-label="Show or hide ${esc(n.name)}">${n.vis === false ? '–' : '◉'}</button></li>`);
      walk(n.id, depth + 1);
    }
  };
  walk(null, 0);
  $('outliner').innerHTML = rows.length ? `<ul>${rows.join('')}</ul>` : '<p class="empty">The scene is empty. Add a cube from the Create shelf, or open File › Demo scene.</p>';
}
const ol = $('outliner');
ol.addEventListener('click', (e) => {
  const eye = e.target.closest('[data-eye]');
  if (eye) { const n = scene.get(eye.dataset.eye); n.vis = n.vis === false; view.sync(scene); renderOutliner(); commit(); return; }
  const li = e.target.closest('li');
  if (!li) { if (e.target === ol) select([]); return; }
  select([li.dataset.id], e.shiftKey || e.metaKey || e.ctrlKey);
});
ol.addEventListener('dblclick', (e) => {
  const li = e.target.closest('li'); if (!li) return;
  const n = scene.get(li.dataset.id), span = li.querySelector('span');
  const inp = document.createElement('input'); inp.value = n.name; inp.className = 'rename'; span.replaceWith(inp); inp.focus(); inp.select();
  const done = (ok) => { if (ok && inp.value.trim() && inp.value.trim() !== n.name) { n.name = scene.uniqueName(inp.value.trim()); commit(); } renderOutliner(); renderAttrs(); };
  inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') done(true); if (ev.key === 'Escape') done(false); ev.stopPropagation(); });
  inp.addEventListener('blur', () => done(true));
});
let dragIds = null;
ol.addEventListener('dragstart', (e) => { const id = e.target.closest('li')?.dataset.id; dragIds = sel.includes(id) ? sel.slice() : [id]; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); });
ol.addEventListener('dragover', (e) => { e.preventDefault(); ol.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop')); e.target.closest('li')?.classList.add('drop'); });
ol.addEventListener('dragleave', (e) => e.target.closest?.('li')?.classList.remove('drop'));
ol.addEventListener('drop', (e) => { e.preventDefault(); const li = e.target.closest('li'); if (dragIds) reparent(dragIds, li ? li.dataset.id : null); dragIds = null; });

/* ---------- attribute editor ---------- */
const fmt = (v) => String(Math.round(v * 1000) / 1000);
function renderAttrs() {
  const n = primary(), box = $('attrs');
  if (!n) { box.innerHTML = '<div class="pp-title"><h2>Nothing selected</h2><p>Click an object in the viewport or the outliner.</p></div>' + opPanel(); return; }
  const rows = ['t', 'r', 's'].map((k) => `<div class="trow"><label>${LABEL[k]}</label>${['x', 'y', 'z'].map((a) => `<input type="number" step="${k === 'r' ? 1 : 0.1}" data-ch="${k}.${a}" aria-label="${LABEL[k]} ${a}">`).join('')}<button class="kb" data-key="${k}" title="Key ${LABEL[k].toLowerCase()} on this frame" aria-label="Key ${LABEL[k]}">◆</button></div>`).join('');
  let extra = '';
  if (n.type === 'mesh') {
    extra = `<h4>Mesh</h4><p class="dim">${n.mesh.P.length / 3} points, ${n.mesh.F.length} faces</p>
      <div class="prm"><label>Colour</label><input type="color" data-color value="${n.color || '#b9c2c7'}"></div>`;
    if (n.skin) extra += `<h4>Skin</h4><p class="dim">Bound to ${n.skin.joints.length} joints: ${n.skin.joints.map((j) => esc(scene.get(j)?.name || '?')).join(', ')}.</p><button data-act="unbind">Unbind skin</button>`;
  }
  if (n.type === 'camera') extra = `<h4>Camera</h4><div class="prm"><label>Focal length (mm)</label><input type="number" min="8" max="300" step="1" data-focal value="${n.focal || 35}"></div>
    <div class="btns"><button data-act="look">${scene.lookThrough === n.id ? 'Stop looking through' : 'Look through'}</button><button data-act="fromView">Match current view</button></div>`;
  if (n.type === 'joint') extra = `<h4>Joint</h4><p class="dim">Rotate joints (E) to pose a bound mesh. Joint tool: click to add children.</p>`;
  box.innerHTML = `<div class="pp-title"><input class="pp-name" data-name value="${esc(n.name)}" aria-label="Name"><p>${n.type}${sel.length > 1 ? ` · ${sel.length} selected` : ''}</p></div>
    <div class="pp-body"><h4>Transform</h4>${rows}<label class="chk"><input type="checkbox" data-vis ${n.vis === false ? '' : 'checked'}> Visible</label>${extra}</div>` + opPanel();
  updateAttrValues();
}
function opPanel() {
  if (!lastOp) return '';
  return `<div class="op"><h4>Adjust last: ${esc(lastOp.label)}</h4><div class="row"><input type="range" data-op min="${lastOp.min}" max="${lastOp.max}" step="${lastOp.step}" value="${lastOp.value}"><input type="number" data-op min="${lastOp.min}" max="${lastOp.max}" step="${lastOp.step}" value="${lastOp.value}"></div></div>`;
}
function updateAttrValues() {
  const n = primary(); if (!n) return;
  const v = scene.local(n);
  for (const inp of $('attrs').querySelectorAll('[data-ch]')) {
    const [k, a] = inp.dataset.ch.split('.'), i = 'xyz'.indexOf(a), name = n.id + '.' + inp.dataset.ch;
    if (document.activeElement !== inp) inp.value = fmt(v[k][i]);
    const c = scene.anim.get(name), keyed = !!c && !c.empty;
    inp.classList.toggle('keyed', keyed); inp.classList.toggle('onkey', keyed && c.has(scene.frame));
  }
}
$('attrs').addEventListener('change', (e) => {
  const n = primary(), t = e.target;
  if (t.dataset.op != null) return;
  if (!n) return;
  if (t.dataset.ch) { const v = parseFloat(t.value); if (!isFinite(v)) return updateAttrValues(); scene.setChannel(n, t.dataset.ch, v, { autoKey }); view.sync(scene); updateAttrValues(); timeline.draw(); renderCurves(); placePivot(); }
  else if (t.dataset.name != null) { const v = t.value.trim(); if (v && v !== n.name) n.name = scene.uniqueName(v); renderOutliner(); }
  else if (t.dataset.vis != null) { n.vis = t.checked; view.sync(scene); renderOutliner(); }
  else if (t.dataset.focal != null) { n.focal = Math.max(8, Math.min(300, +t.value || 35)); view.sync(scene); }
  else if (t.dataset.color != null) { n.color = t.value; view.map.get(n.id)?.material.color.set(t.value); }
  commit();
});
// Enter commits a field and hands the keyboard back to the viewport shortcuts.
$('attrs').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.target.blur(); });
$('attrs').addEventListener('input', (e) => {
  if (e.target.dataset.op == null || !lastOp) return;
  const v = parseFloat(e.target.value); if (!isFinite(v)) return;
  lastOp.value = v;
  $('attrs').querySelectorAll('[data-op]').forEach((x) => { if (x !== e.target) x.value = v; });
  lastOp.apply(v); view.updateMesh(primary()); view.highlight(sel, comp); attachGizmo(); history.commitSoon();
});
$('attrs').addEventListener('click', (e) => {
  const n = primary(), b = e.target.closest('button'); if (!b || !n) return;
  if (b.dataset.key) setKey(['x', 'y', 'z'].map((a) => b.dataset.key + '.' + a));
  if (b.dataset.act === 'unbind') unbind();
  if (b.dataset.act === 'look') lookThrough(scene.lookThrough === n.id ? null : n.id);
  if (b.dataset.act === 'fromView') { cameraFromView(n); view.sync(scene); updateAttrValues(); commit(); }
});
function lookThrough(id) {
  scene.lookThrough = id; view.lookThrough(id); attachGizmo(); renderAttrs(); renderHud(); commit();
}

/* ---------- toolbars ---------- */
function renderModes() {
  document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === comp.mode));
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === tool && !jointTool));
  $('space').textContent = space === 'world' ? 'World' : 'Local';
  $('autokey').classList.toggle('on', autoKey);
  document.querySelector('[data-cmd="jointTool"]')?.classList.toggle('on', jointTool);
}
function renderHud() {
  const n = primary();
  let s = n ? `<b>${esc(n.name)}</b>` : 'Nothing selected';
  if (comp.mode !== 'object') s += ` · ${comp.items.size} ${comp.mode}${comp.items.size === 1 ? '' : comp.mode === 'vertex' ? 'es' : 's'} · Shift-click adds`;
  if (comp.mode === 'edge') s += ', double-click selects a loop';
  if (jointTool) s = '<b>Joint tool</b> · click to place joints · Enter to finish';
  if (scene.lookThrough) s = `Looking through <b>${esc(scene.get(scene.lookThrough)?.name || '')}</b> · Esc to return`;
  $('hud').innerHTML = s;
}
function setTool(t) { tool = t; jointTool = false; refreshSelection(); }

const COMMANDS = {
  cube: () => addPrimitive('cube'), sphere: () => addPrimitive('sphere'), cylinder: () => addPrimitive('cylinder'), plane: () => addPrimitive('plane'), torus: () => addPrimitive('torus'),
  camera: addCamera, group: addGroup,
  extrude: ops.extrude, inset: ops.inset, bevel: ops.bevel, loopCut: ops.loopCut, edgeLoop: ops.edgeLoop, deleteFaces: ops.deleteFaces, duplicate, delete: deleteSelected,
  jointTool: () => setJointTool(!jointTool), bind, unbind, parent: parentSelection, unparent: () => reparent(sel, null),
  setKey: () => setKey(), keyT: () => setKey(CHANNELS.slice(0, 3)), keyR: () => setKey(CHANNELS.slice(3, 6)), delKeys: deleteKeysHere,
  graph: () => { document.body.classList.toggle('nograph'); setTimeout(() => graph.draw(), 0); },
  playblast, exportGLB, exportGLBCompact: () => exportGLB('compact'), exportOBJ,
};
document.querySelectorAll('[data-shelf]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('[data-shelf]').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.shelf-group').forEach((g) => (g.hidden = g.dataset.group !== b.dataset.shelf));
}));
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-cmd],[data-mode],[data-tool]');
  if (!b) return;
  if (b.dataset.cmd) COMMANDS[b.dataset.cmd]?.();
  if (b.dataset.mode) setMode(b.dataset.mode);
  if (b.dataset.tool) setTool(b.dataset.tool);
});
$('space').addEventListener('click', () => { space = space === 'world' ? 'local' : 'world'; refreshSelection(); });
$('frameSel').addEventListener('click', () => view.frame(sel));
function toggleTrace() { $('traceBtn').classList.toggle('on', view.setTrace(!view.live)); }
view.onTraceStatus = (t) => { $('traceStatus').hidden = !t; $('traceStatus').textContent = t ? `Path tracing · ${t}` : ''; };
$('traceBtn').addEventListener('click', toggleTrace);
$('autokey').addEventListener('click', () => { autoKey = !autoKey; renderModes(); toast(autoKey ? 'Auto key on: every change sets a key on this frame' : 'Auto key off'); });
$('play').addEventListener('click', () => play());
$('first').addEventListener('click', () => { play(false); setFrame(scene.start); });
$('last').addEventListener('click', () => { play(false); setFrame(scene.end); });
$('prevKey').addEventListener('click', () => stepKey(-1));
$('nextKey').addEventListener('click', () => stepKey(1));
$('fnum').addEventListener('change', (e) => { setFrame(Math.max(scene.start, Math.min(scene.end, +e.target.value || scene.start))); scene.settle(); });
$('fstart').addEventListener('change', (e) => { scene.start = Math.min(+e.target.value || 1, scene.end - 1); renderTimeline(); commit(); });
$('fend').addEventListener('change', (e) => { scene.end = Math.max(+e.target.value || 120, scene.start + 1); renderTimeline(); commit(); });
$('fps').addEventListener('change', (e) => { scene.fps = +e.target.value; commit(); });
document.querySelectorAll('[data-interp]').forEach((b) => b.addEventListener('click', () => { if (!graph.sel.size) return toast('Select keys in the graph editor first'); graph.setInterp(b.dataset.interp); }));
$('geFrame').addEventListener('click', () => graph.frameAll());
$('geDel').addEventListener('click', () => { const n = graph.deleteSelected(); if (!n) toast('Select keys in the graph editor first'); });
$('pbGo').addEventListener('click', () => runPlayblast());
document.querySelectorAll('.dlg [data-x="close"]').forEach((b) => b.addEventListener('click', () => { pbAbort?.abort(); b.closest('.dlg').classList.remove('open'); }));
$('help').addEventListener('click', () => $('helpDlg').classList.add('open'));

/* ---------- keyboard ---------- */
const typing = (el) => el && (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el.tagName === 'INPUT' && !/^(checkbox|range|color|button)$/.test(el.type)));
window.addEventListener('keydown', (e) => {
  if (typing(document.activeElement)) return;
  const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
  if (document.querySelector('.dlg.open')) { if (e.key === 'Escape') document.querySelector('.dlg.open').classList.remove('open'); return; }
  if (!native && mod && k === 'z') { e.preventDefault(); if (e.shiftKey) history.redo(); else history.undo(); return; }
  if (!native && mod && k === 's') { e.preventDefault(); save(e.shiftKey); return; }
  if (mod && k === 'd') { e.preventDefault(); return duplicate(); }
  if (mod && k === 'e') { e.preventDefault(); return ops.extrude(); }
  if (mod && k === 'b') { e.preventDefault(); return ops.bevel(); }
  if (mod && k === 'r') { e.preventDefault(); return ops.loopCut(); }
  if (mod && k === 'i') { e.preventDefault(); return ops.inset(); }
  if (mod) return;
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (document.activeElement === graph.cv) { graph.deleteSelected(); return; }
    e.preventDefault(); return deleteSelected();
  }
  if (e.key === 'Escape' || e.key === 'Enter') { if (jointTool) setJointTool(false); else if (scene.lookThrough && e.key === 'Escape') lookThrough(null); else if (e.key === 'Escape' && comp.items.size) { comp.items.clear(); refreshSelection(); } return; }
  if (e.key === ' ') { e.preventDefault(); return play(); }
  if (e.key === ',' || e.key === '<') return setFrame(Math.max(scene.start, scene.frame - 1));
  if (e.key === '.' || e.key === '>') return setFrame(Math.min(scene.end, scene.frame + 1));
  if (document.activeElement === graph.cv) return;
  const map = { q: () => setTool('select'), w: () => setTool('translate'), e: () => setTool('rotate'), r: () => setTool('scale'), 1: () => setMode('object'), 2: () => setMode('vertex'), 3: () => setMode('edge'), 4: () => setMode('face'),
    s: () => (e.shiftKey ? setKey(CHANNELS.slice(0, 3)) : setKey()), f: () => view.frame(sel), p: () => (e.shiftKey ? reparent(sel, null) : parentSelection()), j: () => setJointTool(!jointTool), v: () => toggleTrace(), x: () => { space = space === 'world' ? 'local' : 'world'; refreshSelection(); } };
  if (map[k] && !(k === 's' && e.altKey)) { e.preventDefault(); map[k](); }
});

/* ---------- native menu ---------- */
native?.onMenu((action, arg) => {
  const a = {
    new: () => newScene(false), demo: () => newScene(true), open, save: () => save(false), saveAs: () => save(true),
    undo: () => history.undo(), redo: () => history.redo(), help: () => $('helpDlg').classList.add('open'),
    play: () => play(), frameAll: () => view.frame([]), ...COMMANDS,
  }[action];
  a?.(arg);
});
native?.onBeforeClose(async () => !dirty || native.confirm('Close without saving this scene?'));

/* ---------- start ---------- */
(function start() {
  let saved = null;
  try { saved = localStorage.getItem(AUTOSAVE); } catch (e) { /* no storage */ }
  try { if (saved) load(saved); else scene = buildDemo(); } catch (e) { scene = buildDemo(); }
  rebuild();
  view.frame([]);
  history.reset(); dirty = false; updateTitle();
  renderHud();
})();

window.__lathe = { toGLB, toSceneOBJ, recordCanvas, get scene() { return scene; }, get sel() { return sel; }, comp: () => comp, view, select, setMode, ops, COMMANDS, setFrame, graph, history };

/* ---------- control socket: lets scripts and Claude drive Lathe (shared/automation) ---------- */
function renameTo(n, name) { n.name = ''; n.name = scene.uniqueName(name); }
registerLatheAutomation({
  version: pkg.version, history, api: window.__lathe,
  get scene() { return scene; },
  sel: () => sel,
  file: () => ({ path: filePath, dirty }),
  add(kind, p) {
    let n;
    if (['cube', 'sphere', 'cylinder', 'plane', 'torus'].includes(kind)) n = scene.addPrimitive(kind);
    else if (kind === 'camera') { n = scene.add('camera', 'camera1', { focal: p.focal ?? 35 }); if (!p.t && !p.r) cameraFromView(n); }
    else n = scene.add(kind, kind + '1');
    if (p.name) renameTo(n, p.name);
    if (p.parent != null && p.parent !== '') { const par = scene.get(p.parent) || scene.nodes.find((x) => x.name === p.parent); if (!par) throw new Error(`No object called "${p.parent}"`); n.parent = par.id; }
    for (const k of ['t', 'r', 's']) if (p[k]) n[k] = p[k].slice();
    created(n);
    return n;
  },
  set(n, p) {
    const AX = ['x', 'y', 'z'];
    for (const k of ['t', 'r', 's']) if (p[k]) p[k].forEach((v, i) => scene.setChannel(n, k + '.' + AX[i], v, { autoKey: !!p.key || autoKey }));
    if (p.name) renameTo(n, p.name);
    if (p.visible != null) n.vis = p.visible;
    if (p.focal != null && n.type === 'camera') n.focal = p.focal;
    if (p.parent !== undefined) {
      const par = p.parent === '' || p.parent === null ? null : scene.get(p.parent) || scene.nodes.find((x) => x.name === p.parent);
      if (p.parent && !par) throw new Error(`No object called "${p.parent}"`);
      reparent([n.id], par ? par.id : null);
    }
    rebuild(); commit();
    return n;
  },
  remove(ids) { const names = ids.map((id) => scene.get(id).name); scene.remove(ids); sel = sel.filter((id) => scene.get(id)); rebuild(); commit(); return names; },
  duplicate(id) { const c = scene.duplicate(id); sel = [c.id]; comp = { mode: 'object', items: new Set() }; rebuild(); commit(); return c; },
  select: (ids) => select(ids),
  meshOp(n, p) {
    if (n.type !== 'mesh') throw new Error(n.name + ' is not a mesh');
    if (n.skin) throw new Error('Unbind ' + n.name + ' before editing its shape');
    const onFaces = ['extrude', 'inset', 'deleteFaces'].includes(p.op);
    const items = onFaces ? (p.faces || []) : (p.edges || []).map((e) => { const [a, b] = String(e).split('-').map(Number); return edgeKey(a, b); });
    if (!items.length) throw new Error(onFaces ? 'Give faces: a list of face indices (see mesh.info)' : 'Give edges: a list like ["0-1"]');
    if (onFaces && items.some((f) => !Number.isInteger(f) || f < 0 || f >= n.mesh.F.length)) throw new Error(`Face indices run from 0 to ${n.mesh.F.length - 1}`);
    sel = [n.id]; comp = { mode: onFaces ? 'face' : 'edge', items: new Set(items) };
    const before = n.mesh;
    opAmount = p.amount ?? null;
    try { ops[p.op](); } finally { opAmount = null; }
    if (n.mesh === before) throw new Error(p.op + ' did not change the mesh. Check the faces or edges.');
  },
  bind(meshIds, rootId) { sel = [...meshIds, rootId]; comp = { mode: 'object', items: new Set() }; const before = scene.nodes.filter((x) => x.skin).length; bind(); return { bound: scene.nodes.filter((x) => x.skin).length - before }; },
  unbind(ids) { sel = ids.slice(); unbind(); return { unbound: ids.length }; },
  setKeys(ids, frame, chans) { if (frame != null) setFrame(frame); sel = ids.slice(); setKey(chans); return { frame: scene.frame, objects: ids.length, channels: chans }; },
  deleteKeys(ids, frame) { setFrame(frame); sel = ids.slice(); let n = 0; for (const id of ids) for (const [, c] of scene.anim.withPrefix(id + '.')) if (c.remove(frame)) n++; if (n) { scene.settle(); setFrame(frame); renderCurves(); commit(); } return { deleted: n }; },
  setFrame(f) { play(false); setFrame(Math.max(scene.start, Math.min(scene.end, f))); scene.settle(); },
  setRange({ start, end, fps }) {
    if (start != null) scene.start = start; if (end != null) scene.end = end; if (fps != null) scene.fps = fps;
    if (scene.end <= scene.start) scene.end = scene.start + 1;
    renderTimeline(); commit();
    return { start: scene.start, end: scene.end, fps: scene.fps };
  },
  lookThrough: (id) => lookThrough(id),
  newScene: (demo) => newScene(demo, true),
  load(text, path) { load(text); filePath = path; history.reset(); dirty = false; updateTitle(); },
  async save(path) {
    scene.settle();
    const p = path || filePath;
    if (!p) throw new Error('This scene has no file yet. Pass path.');
    await native.writeFile(p, serialize());
    filePath = p; dirty = false; updateTitle();
    return p;
  },
  async exportTo(format, path, level = 'clean') {
    const opt = format === 'glb' ? await optimizeGLB(await toGLB(scene), level) : null;
    const data = opt ? opt.data : toSceneOBJ(scene);
    await native.writeFile(path, data);
    return { path, bytes: typeof data === 'string' ? data.length : data.byteLength, ...(opt && { optimize: opt.level, unoptimizedBytes: opt.before }) };
  },
  playblastTo: (path, w, h, camId) => runPlayblast(path, [w, h], camId),
  frameView: () => view.frame(sel),
  setTrace(on) { if (!!view.live !== on) toggleTrace(); return !!view.live; },
});
