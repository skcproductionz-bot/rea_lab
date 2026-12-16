// Strobe: the motion graphics app. Wires the scene, the evaluator, the viewport and the panels together,
// and talks to Electron through window.native (the page also runs in a plain browser, minus file dialogs).

import './app.css';
import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { FontLoader } from 'three/addons/loaders/FontLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { optimizeGLB } from '../../../shared/io/optimize-client.js';
import sansBold from 'three/examples/fonts/droid/droid_sans_bold.typeface.json';
import sans from 'three/examples/fonts/droid/droid_sans_regular.typeface.json';
import serifBold from 'three/examples/fonts/droid/droid_serif_bold.typeface.json';
import { Viewport } from '../../../shared/ui/viewport.js';
import { History } from '../../../shared/core/graph.js';
import { zip } from '../../../shared/io/export.js';
import { keyAt, moveKey, removeKey } from '../../../shared/motion/keyframes.js';
import { Scene } from './scene.js';
import { TYPES, CATEGORIES, MATERIAL_PARAMS, isA } from './types.js';
import { Evaluator, Caches, HELPER, sceneCamera, disposeTree } from './build.js';
import { fonts } from './splines.js';
import { FrameRenderer, dress, setupRenderer, toPNG } from './render.js';
import { Tree } from './ui/tree.js';
import { Inspector } from './ui/inspector.js';
import { Ruler } from './ui/timeline.js';
import { buildPreset } from './presets.js';
import { registerStrobeAutomation } from './automation.js';
import pkg from '../package.json';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const DEG = Math.PI / 180;
const native = window.native || null;
if (!native) document.body.classList.add('web');

const loader = new FontLoader();
fonts.sansBold = loader.parse(sansBold);
fonts.sans = loader.parse(sans);
fonts.serifBold = loader.parse(serifBold);

let toastT = 0;
function toast(m) { const t = $('toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => (t.style.display = 'none'), 3800); }

/* ---------- state ---------- */
const scene = new Scene();
const caches = new Caches();
const AUTOSAVE = 'strobe.autosave.v1';
let frame = 0, sel = { kind: null, id: null }, autokey = false, filePath = null, dirty = false, root = null, camView = false, lastObj = null;

/* ---------- viewport ---------- */
const vp = new Viewport($('view'), { background: '#14181b', traceGround: false });
setupRenderer(vp.renderer);
vp.camera.layers.enable(HELPER);
vp.grid.layers.set(HELPER);
vp.grid.position.y = 0.002;
const defaultLights = vp.scene.children.filter((o) => o.isLight);
for (const l of defaultLights) if (l.isDirectionalLight) { l.castShadow = true; l.shadow.mapSize.set(2048, 2048); const c = l.shadow.camera; c.left = c.bottom = -15; c.right = c.top = 15; c.far = 80; l.shadow.bias = -0.0004; }
const orbitCam = vp.camera;
const gizmo = new TransformControls(orbitCam, vp.renderer.domElement);
gizmo.setSize(0.85);
const gizmoHelper = gizmo.getHelper();
vp.scene.add(gizmoHelper);
gizmo.addEventListener('dragging-changed', (e) => { vp.controls.enabled = !e.value; if (!e.value) commit(); });
gizmo.addEventListener('objectChange', () => {
  const o = gizmo.object, ent = o && scene.obj(o.userData.oid);
  if (!ent) return;
  const r = (x) => +x.toFixed(4);
  const mode = gizmo.getMode();
  if (mode === 'translate') scene.set(ent, 'pos', o.position.toArray().map(r), frame, keyOpts());
  if (mode === 'rotate') scene.set(ent, 'rot', [o.rotation.x, o.rotation.y, o.rotation.z].map((a) => r(a / DEG)), frame, keyOpts());
  if (mode === 'scale' && ent.params.scl) scene.set(ent, 'scl', o.scale.toArray().map(r), frame, keyOpts());
  rebuild(); inspector.refresh(); ruler.draw(); markDirty();
});
const selBox = new THREE.BoxHelper(undefined, '#ffd23f');
selBox.layers.set(HELPER);
selBox.visible = false;
vp.scene.add(selBox);

const keyOpts = () => ({ autokey, interp: $('tInterp').value });

function rebuild() {
  const t0 = performance.now();
  const ev = new Evaluator(scene, frame, caches, { selected: sel.kind === 'obj' ? sel.id : null });
  const next = ev.build();
  if (root) { vp.scene.remove(root); disposeTree(root); }
  root = next;
  vp.scene.add(root);
  const sv = scene.sceneValues(frame);
  dress(vp.scene, root, sv, vp.renderer, { defaults: defaultLights });
  caches.sweep();
  // scene camera view
  const cam = sceneCamera(root);
  if (camView && cam) { cam.aspect = vp.el.clientWidth / Math.max(1, vp.el.clientHeight); cam.updateProjectionMatrix(); vp.camera = cam; vp.controls.enabled = false; }
  else { vp.camera = orbitCam; vp.controls.enabled = !gizmo.dragging; if (camView && !cam) setCamView(false, true); }
  // gizmo and selection box
  let found = null;
  if (sel.kind === 'obj') root.traverse((o) => { if (!found && o.userData.oid === sel.id) found = o; });
  const ent = sel.kind === 'obj' && scene.obj(sel.id);
  if (found && ent && TYPES[ent.type].spatial && !camView) { if (gizmo.object !== found) gizmo.attach(found); }
  else if (gizmo.object) gizmo.detach();
  if (found && TYPES[ent.type].cat !== 'field' && TYPES[ent.type].cat !== 'spline') { selBox.setFromObject(found); selBox.visible = !selBox.geometry.boundingSphere || isFinite(selBox.geometry.boundingSphere?.radius ?? 0); } else selBox.visible = false;
  const ms = performance.now() - t0;
  $('hud').innerHTML = `<b>Frame ${frame}</b> · ${ev.stats.clones.toLocaleString()} clones · ${scene.objects.length} objects · ${ms.toFixed(1)} ms`
    + (scene.objects.some((o) => o.type === 'camera') ? '' : '<br>No camera yet: renders use this view');
}

/* ---------- selection & editing ---------- */
const app = {
  scene,
  frame: () => frame,
  sel: () => sel,
  select(kind, id) {
    sel = { kind, id };
    if (kind === 'obj') lastObj = id;
    tree.render(); inspector.render(); renderSwatches(); rebuild(); ruler.draw();
    history.commitSoon();
  },
  edit(ent, k, v, { live, isRender, noKey } = {}) {
    if (isRender || noKey) ent.params[k] = v;
    else scene.set(ent, k, v, frame, keyOpts());
    rebuild();
    if (['effectors', 'fields', 'mat'].includes(k)) tree.render();
    if (['color'].includes(k) && sel.kind === 'mat') renderSwatches();
    if (!live) inspector.refresh();
    ruler.draw();
    markDirty();
    history.commitSoon(600);
  },
  toggleKey(t, k) {
    if (!t) return;
    scene.toggleKey(t.ent, k, frame, $('tInterp').value);
    changed();
  },
  clearKeys(t, k) {
    if (!t || !t.ent.keys?.[k]) return;
    t.ent.params[k] = scene.value(t.ent, k, frame);
    delete t.ent.keys[k];
    changed();
    toast('Removed every key of that setting');
  },
  rename(ent, name) {
    if (!name || name === ent.name) return;
    ent.name = scene.uniqueName(name);
    changed();
  },
  changed: () => changed(),
  action(a) {
    if (a === 'renderStill') renderStill();
    if (a === 'renderSeq') renderSequence();
    if (a === 'delMat') deleteSelected();
    if (a === 'applyMat' && sel.kind === 'mat') { if (lastObj && scene.obj(lastObj)) app.applyMaterial(sel.id, lastObj); else toast('Select an object first, then come back to the material'); }
  },
  move(id, parent, before) {
    if (scene.move(id, parent, before)) changed();
    else toast('An object cannot go inside itself');
  },
  applyMaterial(matId, objId) {
    const o = scene.obj(objId);
    if (!o) return;
    const T = TYPES[o.type];
    let target = o;
    if (!T.params.some((p) => p.k === 'mat')) {
      // splines inside an Extrude and similar: put it on the generator
      for (let p = scene.obj(o.parent); p; p = scene.obj(p.parent)) if (TYPES[p.type].params.some((q) => q.k === 'mat')) { target = p; break; }
      if (target === o) return toast(T.label + ' objects do not take a material');
    }
    target.params.mat = matId;
    changed();
    toast(`Applied ${scene.byId(matId).name} to ${target.name}`);
  },
  toggleVisible(id) { const o = scene.obj(id); o.visible = !o.visible; changed(); },
};

function changed() {
  rebuild(); tree.render(); inspector.render(); renderSwatches(); ruler.draw(); markDirty(); history.commitSoon(300);
}

const tree = new Tree($('tree'), app);
const inspector = new Inspector($('insp'), app);

/* ---------- adding objects ---------- */
const nav = $('add');
nav.innerHTML = CATEGORIES.map(([cat, label, col]) => `<button data-cat="${cat}" aria-haspopup="menu"><i style="background:${col}"></i>${label}</button>`).join('');
const menu = $('menu');
function openMenu(btn) {
  const cat = btn.dataset.cat, col = CATEGORIES.find((c) => c[0] === cat)[2];
  const items = Object.values(TYPES).filter((T) => T.cat === cat);
  menu.innerHTML = items.map((T) => `<button role="menuitem" data-type="${T.type}"><i style="background:${col}"></i>${esc(T.label)}${T.wraps ? '<small>wraps selection</small>' : ''}</button>`).join('')
    + (cat === 'scene' ? '<button role="menuitem" data-type="light:sun"><i style="background:' + col + '"></i>Sun light</button><button role="menuitem" data-type="light:area"><i style="background:' + col + '"></i>Area light</button>' : '');
  const r = btn.getBoundingClientRect();
  menu.style.left = Math.min(r.left, innerWidth - 220) + 'px'; menu.style.top = r.bottom + 4 + 'px';
  menu.style.display = 'block';
  menu.querySelector('button')?.focus();
}
const closeMenu = () => { menu.style.display = 'none'; };
nav.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) menu.style.display === 'block' && menu.dataset.cat === b.dataset.cat ? closeMenu() : (openMenu(b), menu.dataset.cat = b.dataset.cat); });
menu.addEventListener('click', (e) => { const b = e.target.closest('[data-type]'); if (!b) return; closeMenu(); const [t, kind] = b.dataset.type.split(':'); addObject(t, kind); });
addEventListener('pointerdown', (e) => { if (!menu.contains(e.target) && !nav.contains(e.target)) closeMenu(); });

function aimAt(from, to = [0, 0, 0]) {
  const m = new THREE.Matrix4().lookAt(new THREE.Vector3(...from), new THREE.Vector3(...to), new THREE.Vector3(0, 1, 0));
  const e = new THREE.Euler().setFromRotationMatrix(m);
  return [e.x, e.y, e.z].map((a) => +(a / DEG).toFixed(2));
}

function addObject(type, kind) {
  const T = TYPES[type], cur = sel.kind === 'obj' ? scene.obj(sel.id) : null, curT = cur && TYPES[cur.type];
  let o;
  if (T.cat === 'generator') {
    const splineGen = ['extrude', 'sweep', 'lathe'].includes(type);
    const wrap = cur && (splineGen ? curT.cat === 'spline' : ['primitive', 'generator'].includes(curT.cat));
    o = scene.add(type, { parent: wrap ? cur.parent : null, index: wrap ? scene.objects.indexOf(cur) : undefined });
    if (wrap) {
      scene.move(cur.id, o.id);
      if (type === 'sweep') scene.add('helix', { parent: o.id, params: { height: 3 } });
    } else if (type === 'extrude') scene.add('text', { parent: o.id });
    else if (type === 'sweep') { scene.add('circle', { parent: o.id }); scene.add('helix', { parent: o.id, params: { height: 3 } }); }
    else if (type === 'lathe') scene.add('rectangle', { parent: o.id, params: { w: 0.6, h: 2, round: 0.5, pos: [1, 1, 0] } });
    else scene.add('cube', { parent: o.id, params: { size: [0.5, 0.5, 0.5], round: 0.2 } });
    if (type === 'cloner' && wrap && curT.cat === 'primitive') {
      // keep the clones a sensible distance apart for the size of the object
      toast('Cloned ' + cur.name + '. Add an effector next to change the clones.');
    }
  } else if (T.cat === 'effector') {
    o = scene.add(type);
    let cl = null;
    for (let p = cur; p; p = scene.obj(p.parent)) if (p.type === 'cloner') { cl = p; break; }
    if (!cl) cl = [...scene.objects].reverse().find((x) => x.type === 'cloner');
    if (cl) { cl.params.effectors = [...cl.params.effectors, o.id]; toast(`${o.name} is linked to ${cl.name}`); }
    else toast('Add a Cloner, then tick this effector in its Effectors list');
  } else if (T.cat === 'field') {
    const eff = cur && curT.cat === 'effector' ? cur : null;
    o = scene.add(type, { parent: eff ? eff.id : null });
    if (eff) { eff.params.fields = [...eff.params.fields, o.id]; toast(`${o.name} now shapes ${eff.name}`); }
    else toast('Tick this field in an effector\'s Fields list to use it');
  } else if (type === 'camera') {
    const p = orbitCam.position.toArray().map((x) => +x.toFixed(3));
    o = scene.add('camera', { params: { pos: p, rot: aimAt(p, vp.controls.target.toArray()) } });
  } else if (type === 'light') {
    const pos = kind === 'sun' ? [6, 12, 5] : [4, 6, 5];
    o = scene.add('light', { params: { kind: kind || 'spot', pos, rot: aimAt(pos), intensity: kind === 'sun' ? 25 : kind === 'area' ? 12 : 120, shadows: kind !== 'area' } });
  } else if (type === 'floor') {
    o = scene.add('floor');
  } else {
    o = scene.add(type, { params: T.cat === 'primitive' && type !== 'null' && type !== 'plane' ? { pos: [0, 1, 0] } : {} });
  }
  app.select('obj', o.id);
  changed();
  commit();
}

/* ---------- materials ---------- */
const PALETTE = ['#ff6b4a', '#f2c14e', '#7ee08a', '#4ac1ff', '#b48cff', '#ff4fb8', '#e9ecef', '#2c3e48'];
function renderSwatches() {
  $('swatches').innerHTML = scene.materials.map((m) => {
    const v = scene.values(m, frame);
    const bg = v.glow > 0 ? `radial-gradient(circle at 40% 35%, #fff, ${v.emissive} 60%)` : v.metalness > 0.5 ? `radial-gradient(circle at 35% 30%, #fff 0, ${v.color} 35%, #111 100%)` : v.color;
    return `<button class="sw ${sel.kind === 'mat' && sel.id === m.id ? 'sel' : ''}" draggable="true" data-m="${m.id}" title="${esc(m.name)}"><b style="background:${bg}"></b><span>${esc(m.name)}</span></button>`;
  }).join('') || '<span class="tip" style="color:var(--dim);font-size:12px">No materials yet. Objects show in a neutral grey until you add one.</span>';
}
$('swatches').addEventListener('click', (e) => { const b = e.target.closest('[data-m]'); if (b) app.select('mat', b.dataset.m); });
$('swatches').addEventListener('dragstart', (e) => { const b = e.target.closest('[data-m]'); if (b) { e.dataTransfer.setData('text/x-strobe-mat', b.dataset.m); e.dataTransfer.effectAllowed = 'copy'; } });
$('newMat').onclick = () => {
  const m = scene.addMaterial({ color: PALETTE[scene.materials.length % PALETTE.length] });
  const o = sel.kind === 'obj' ? scene.obj(sel.id) : null;
  if (o && TYPES[o.type].params.some((p) => p.k === 'mat') && !o.params.mat) { o.params.mat = m.id; toast(`New material on ${o.name}`); }
  app.select('mat', m.id);
  changed(); commit();
};
// drop a swatch onto the viewport to apply it to what is under the pointer
vp.el.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/x-strobe-mat')) e.preventDefault(); });
vp.el.addEventListener('drop', (e) => { const m = e.dataTransfer.getData('text/x-strobe-mat'); if (!m) return; e.preventDefault(); const id = pick(e); if (id) app.applyMaterial(m, id); });

/* ---------- viewport picking ---------- */
const ray = new THREE.Raycaster();
ray.layers.enableAll();
ray.params.Line.threshold = 0.08;
function pick(e) {
  const r = vp.renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), vp.camera);
  for (const h of ray.intersectObject(root, true)) {
    for (let o = h.object; o; o = o.parent) if (o.userData.oid) { const ent = scene.obj(o.userData.oid); if (ent && ent.type !== 'floor') return o.userData.oid; break; }
  }
  return null;
}
let down = null;
vp.renderer.domElement.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, axis: gizmo.axis }; });
vp.renderer.domElement.addEventListener('pointerup', (e) => {
  if (!down || down.axis || gizmo.dragging || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4 || e.button !== 0) return (down = null);
  down = null;
  const id = pick(e);
  if (id) app.select('obj', id); else if (sel.kind === 'obj') app.select(null, null);
});
for (const b of $('vbar').querySelectorAll('[data-g]')) b.onclick = () => setGizmo(b.dataset.g);
function setGizmo(m) { gizmo.setMode(m); for (const b of $('vbar').querySelectorAll('[data-g]')) b.classList.toggle('on', b.dataset.g === m); }
$('vbar').querySelector('[data-v=frame]').onclick = frameSelection;
$('vbar').querySelector('[data-v=cam]').onclick = () => setCamView(!camView);
$('vbar').querySelector('[data-v=grab]').onclick = cameraToView;
const traceBtn = $('vbar').querySelector('[data-v=trace]');
function toggleTrace() {
  const on = vp.setTrace(!vp.opts.trace);
  traceBtn.classList.toggle('on', !!on);
  gizmoHelper.visible = !on; // the gizmo would hide the clean image; selection still works from the tree
}
traceBtn.onclick = toggleTrace;
function setCamView(on, quiet) {
  if (on && !scene.objects.some((o) => o.type === 'camera' && o.visible)) { if (!quiet) toast('Add a Camera from the Scene menu first'); on = false; }
  camView = on;
  $('vbar').querySelector('[data-v=cam]').classList.toggle('on', on);
  $('view').classList.toggle('camview', on);
  if (!on) { vp.camera = orbitCam; vp.resize(); }
  rebuild();
}
function cameraToView() {
  const ent = sel.kind === 'obj' && scene.obj(sel.id);
  const cam = ent && ent.type === 'camera' ? ent : scene.objects.find((o) => o.type === 'camera');
  if (!cam) return toast('Add a Camera from the Scene menu first');
  const p = orbitCam.position.toArray().map((x) => +x.toFixed(3));
  scene.set(cam, 'pos', p, frame, keyOpts());
  scene.set(cam, 'rot', aimAt(p, vp.controls.target.toArray()), frame, keyOpts());
  scene.set(cam, 'fov', +orbitCam.fov.toFixed(1), frame, keyOpts());
  changed(); commit();
  toast(`${cam.name} now sees this view` + (cam.params.target ? ' (it still turns to look at its target)' : ''));
}
function frameSelection() {
  if (camView) return;
  let target = root;
  if (sel.kind === 'obj') root.traverse((o) => { if (o.userData.oid === sel.id && target === root) target = o; });
  const box = new THREE.Box3();
  target.traverse((o) => { if ((o.isMesh || o.isLine) && o.layers.mask === 1 || (target !== root && (o.isLine || o.isLineSegments))) box.expandByObject(o); });
  if (box.isEmpty()) box.setFromObject(target);
  if (box.isEmpty()) return;
  const c = box.getCenter(new THREE.Vector3()), r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.5);
  const dir = orbitCam.position.clone().sub(vp.controls.target).normalize();
  vp.controls.target.copy(c);
  orbitCam.position.copy(c).addScaledVector(dir, r * 2.4);
  vp.controls.update();
}

/* ---------- timeline ---------- */
const range = () => [scene.settings.start, scene.settings.end];
function selectedEnt() {
  if (sel.kind === 'scene') return { params: scene.settings, keys: scene.settingsKeys };
  return sel.id ? scene.byId(sel.id) : null;
}
const ruler = new Ruler($('ruler'), {
  range, frame: () => frame,
  setFrame: (f) => setFrame(f),
  keyFrames: () => scene.keyFrames(selectedEnt()),
  moveKeys(from, to) { const e = selectedEnt(); if (!e) return; for (const k in e.keys) if (keyAt(e.keys[k], from)) e.keys[k] = moveKey(e.keys[k], from, to); markDirty(); },
  deleteKeys(f) { const e = selectedEnt(); if (!e) return; for (const k in e.keys) { e.keys[k] = removeKey(e.keys[k], f); if (!e.keys[k].length) { e.params[k] = scene.value(e, k, f); delete e.keys[k]; } } changed(); commit(); toast('Deleted the keys on frame ' + f); },
  commit: () => { changed(); commit(); },
});

function setFrame(f) {
  const [s, e] = range();
  frame = Math.max(s, Math.min(e, Math.round(f)));
  $('tFrame').value = frame;
  rebuild(); inspector.refresh(); ruler.draw();
  if (sel.kind === 'mat') renderSwatches();
}
let playing = false, last = 0, acc = 0;
function togglePlay(force) {
  playing = force ?? !playing;
  $('tPlay').textContent = playing ? 'Pause' : 'Play';
  $('tPlay').classList.toggle('on', playing);
  last = performance.now(); acc = 0;
  if (playing) requestAnimationFrame(tick);
}
function tick(t) {
  if (!playing) return;
  acc += t - last; last = t;
  const step = 1000 / scene.settings.fps;
  if (acc >= step) {
    const n = Math.min(4, Math.floor(acc / step)); // drop frames if we fall behind, like a real-time player
    acc -= n * step;
    let f = frame + n;
    if (f > scene.settings.end) f = scene.settings.start;
    setFrame(f);
  }
  requestAnimationFrame(tick);
}
$('tPlay').onclick = () => togglePlay();
$('tStart').onclick = () => setFrame(scene.settings.start);
$('tEnd').onclick = () => setFrame(scene.settings.end);
$('tPrev').onclick = () => setFrame(frame - 1);
$('tNext').onclick = () => setFrame(frame + 1);
$('tFrame').onchange = (e) => setFrame(+e.target.value || 0);
$('tAuto').onclick = () => { autokey = !autokey; $('tAuto').classList.toggle('on', autokey); toast(autokey ? 'Autokey on: every change becomes a key on this frame' : 'Autokey off'); };
$('tKey').onclick = keyAll;
$('tInterp').onchange = () => {
  // also restyle keys that sit on this frame for the selected object
  const e = selectedEnt();
  if (!e) return;
  let n = 0;
  for (const k in e.keys || {}) { const key = keyAt(e.keys[k], frame); if (key) { key.i = $('tInterp').value; n++; } }
  if (n) { changed(); commit(); toast(`Changed ${n} key${n > 1 ? 's' : ''} on this frame`); }
};
function syncTimeInputs() {
  $('tS').value = scene.settings.start; $('tE').value = scene.settings.end; $('tFps').value = String(scene.settings.fps);
}
$('tS').onchange = () => { scene.settings.start = Math.min(+$('tS').value | 0, scene.settings.end - 1); syncTimeInputs(); setFrame(frame); commit(); };
$('tE').onchange = () => { scene.settings.end = Math.max(+$('tE').value | 0, scene.settings.start + 1); syncTimeInputs(); setFrame(frame); commit(); };
$('tFps').onchange = () => { scene.settings.fps = +$('tFps').value; commit(); };
function keyAll() {
  const ent = selectedEnt();
  if (!ent || sel.kind === 'scene') return toast('Select an object first');
  const list = sel.kind === 'mat' ? MATERIAL_PARAMS : TYPES[ent.type].params;
  const keys = (TYPES[ent.type]?.spatial ? ['pos', 'rot', 'scl'] : list.filter((p) => ['float', 'int', 'vec3', 'color'].includes(p.t)).map((p) => p.k)).filter((k) => k in ent.params);
  for (const k of keys) scene.set(ent, k, scene.value(ent, k, frame), frame, { autokey: true, interp: $('tInterp').value });
  changed(); commit();
  toast(`Keyed ${keys.length} settings on frame ${frame}`);
}

/* ---------- history and files ---------- */
const serialize = () => JSON.stringify(scene.toJSON({ app: 'strobe', frame, sel }));
function restore(text) {
  const d = scene.load(text);
  frame = d.frame ?? scene.settings.start;
  sel = d.sel && (d.sel.kind === 'scene' || scene.byId(d.sel.id)) ? d.sel : { kind: null, id: null };
  syncTimeInputs();
  $('tFrame').value = frame;
  tree.render(); inspector.render(); renderSwatches(); rebuild(); ruler.draw();
}
const history = new History(serialize, (s) => { restore(s); markDirty(); });
history.commit = ((orig) => function () { const c = orig.call(this); if (c) markDirty(); try { localStorage.setItem(AUTOSAVE, this.last); } catch (e) { /* storage off */ } return c; })(history.commit);
const commit = () => history.commit();

function markDirty() { if (!dirty) { dirty = true; updateTitle(); } }
function updateTitle() {
  const name = filePath ? filePath.split(/[\\/]/).pop() : 'Untitled';
  $('file').textContent = name + (dirty ? ' (edited)' : '');
  document.title = name + (dirty ? ' • ' : ' — ') + 'Strobe';
  native?.setDocument({ path: filePath, dirty });
}
async function confirmDiscard() {
  if (!dirty || !native) return true;
  return native.confirm('You have unsaved changes. Discard them?');
}
async function newScene(preset = 'blank', force = false) {
  if (!force && !(await confirmDiscard())) return;
  togglePlay(false);
  buildPreset(scene, preset);
  frame = scene.settings.start; sel = { kind: null, id: null }; filePath = null;
  restore(serialize());
  history.reset(); dirty = false; updateTitle();
  viewFromCamera();
  if (preset !== 'blank') togglePlay(true);
}
async function openScene() {
  if (!native) return toast('Opening files needs the desktop app');
  if (!(await confirmDiscard())) return;
  const r = await native.openFile({ filters: [{ name: 'Strobe scene', extensions: ['strobe', 'json'] }] });
  if (!r) return;
  try { restore(r.text); filePath = r.path; history.reset(); dirty = false; updateTitle(); toast('Opened ' + r.path.split(/[\\/]/).pop()); }
  catch (e) { toast('Could not open that file: ' + e.message); }
}
async function saveScene(as = false) {
  commit();
  if (!native) { await saveBytes('scene.strobe', 'strobe', serialize()); return; }
  let p = filePath;
  if (!p || as) p = await native.saveDialog({ defaultName: 'scene.strobe', filters: [{ name: 'Strobe scene', extensions: ['strobe'] }] });
  if (!p) return;
  await native.writeFile(p, serialize());
  filePath = p; dirty = false; updateTitle(); toast('Saved ' + p.split(/[\\/]/).pop());
}
async function saveBytes(defaultName, ext, data) {
  if (native) {
    const p = await native.saveDialog({ defaultName, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if (p) { await native.writeFile(p, data); toast('Saved ' + p.split(/[\\/]/).pop()); }
    return !!p;
  }
  const url = URL.createObjectURL(new Blob([data])), a = document.createElement('a');
  a.href = url; a.download = defaultName; a.click(); setTimeout(() => URL.revokeObjectURL(url), 4000);
  return true;
}
async function exportGLB(toPath = null, at = frame, level = 'clean') {
  const r = new Evaluator(scene, at, caches).build();
  const strip = []; r.traverse((o) => { if (o.layers.mask !== 1 || o.isLight || o.isCamera) strip.push(o); });
  for (const o of strip) o.parent?.remove(o);
  const opt = await optimizeGLB(new Uint8Array(await new GLTFExporter().parseAsync(r, { binary: true })), level);
  const data = opt.data;
  if (toPath) await native.writeFile(toPath, data); else await saveBytes(`${scene.render.prefix}-frame${at}.glb`, 'glb', data);
  disposeTree(r);
  return { path: toPath, frame: at, bytes: data.byteLength, optimize: opt.level, unoptimizedBytes: opt.before };
}

// Starts the orbit view near the scene camera but off to one side, so the camera's own icon is not in the way.
function viewFromCamera() {
  const cam = scene.objects.find((o) => o.type === 'camera');
  const p = new THREE.Vector3(...(cam ? cam.params.pos : [9, 7, 11])).applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.45).multiplyScalar(1.25);
  orbitCam.position.copy(p); vp.controls.target.set(0, 1, 0); vp.controls.update();
}

/* ---------- rendering ---------- */
let fr = null, cancelRender = false, rendering = false;
const getFR = () => (fr ||= new FrameRenderer());
const pad = (n) => String(n).padStart(4, '0');
function openRender() {
  const R = scene.render, cam = scene.objects.find((o) => o.type === 'camera' && o.visible);
  $('rInfo').textContent = `${R.w} × ${R.h} · ${R.quality === 'path' ? `path traced, ${R.samples} samples per pixel` : R.quality === 'high' ? 'high quality' : 'draft'}${R.transparent ? ' · transparent background' : ''} · frames ${scene.settings.start} to ${scene.settings.end} at ${scene.settings.fps} fps · seen through ${cam ? cam.name : 'the viewport (no camera in the scene)'}.`;
  $('rProg').hidden = true;
  $('rCancel').textContent = 'Close';
  $('renderDlg').classList.add('open');
}
async function renderStill(toPath = null, at = frame) {
  if (rendering) { if (toPath) throw new Error('A render is already running'); return; }
  openRender();
  rendering = true; cancelRender = false; $('rCancel').textContent = 'Cancel';
  let c;
  try { c = await getFR().frame(scene, at, caches, orbitCam, { progress: (p, pt) => showProgress(p, 1, `Tracing frame ${at}: ${pt.samples} of ${scene.render.samples} samples`), isCancelled: () => cancelRender }); }
  finally { rendering = false; $('rCancel').textContent = 'Close'; }
  showProgress(1, 1, `Rendered frame ${at}`, c);
  const png = await toPNG(c);
  if (toPath) await native.writeFile(toPath, png);
  else await saveBytes(`${scene.render.prefix}.${pad(at)}.png`, 'png', png);
  rebuild();
  if (toPath) $('renderDlg').classList.remove('open');
  return { path: toPath, frame: at, width: c.width, height: c.height, bytes: png.byteLength, cancelled: cancelRender };
}
function showProgress(done, total, msg, canvas) {
  $('rProg').hidden = false;
  $('rBar').value = done / total;
  $('rMsg').textContent = msg;
  if (canvas) $('rPrev').src = canvas.toDataURL('image/jpeg', 0.7);
}
async function renderSequence(toFolder = null, from = scene.settings.start, to = scene.settings.end) {
  if (rendering) { if (toFolder) throw new Error('A render is already running'); return; }
  openRender();
  let folder = toFolder;
  if (native && !folder) { folder = await native.pickFolder(); if (!folder) return; }
  rendering = true; cancelRender = false; $('rCancel').textContent = 'Cancel';
  togglePlay(false);
  const start = from, end = to, files = [], t0 = performance.now(), sep = folder && folder.includes('\\') ? '\\' : '/';
  let n = 0;
  for (let f = start; f <= end && !cancelRender; f++) {
    const c = await getFR().frame(scene, f, caches, orbitCam, { isCancelled: () => cancelRender, progress: (p) => $('rMsg').textContent = `Frame ${f} of ${end} · tracing ${Math.round(p * 100)}%` });
    if (cancelRender) break;
    const png = await toPNG(c), name = `${scene.render.prefix}.${pad(f)}.png`;
    if (folder) await native.writeFile(folder + sep + name, png); else files.push({ name, data: png });
    n++;
    const per = (performance.now() - t0) / n, left = Math.round(((end - f) * per) / 1000);
    showProgress(n, end - start + 1, `Frame ${f} of ${end} · about ${left}s left`, (n % 4 === 1 || f === end) ? c : null);
    await new Promise((r) => setTimeout(r, 0));
  }
  rendering = false; $('rCancel').textContent = 'Close';
  if (cancelRender) { showProgress(n, end - start + 1, `Stopped after ${n} frames${folder ? ' (saved in ' + folder + ')' : ''}.`); }
  else if (folder) showProgress(1, 1, `Done: ${n} frames in ${folder}. Import the first one as an image sequence in your editor.`);
  else { showProgress(1, 1, `Done: ${n} frames. Downloading a zip.`); await saveBytes(`${scene.render.prefix}-frames.zip`, 'zip', zip(files)); }
  rebuild();
  if (toFolder) $('renderDlg').classList.remove('open');
  return { folder, frames: n, first: `${scene.render.prefix}.${pad(start)}.png`, cancelled: cancelRender, seconds: Math.round((performance.now() - t0) / 1000) };
}
$('renderBtn').onclick = openRender;
$('renderDlg').addEventListener('click', (e) => {
  const a = e.target.closest('[data-r]')?.dataset.r;
  if (a === 'still') renderStill();
  else if (a === 'seq') renderSequence();
  else if (a === 'cancel' || e.target.id === 'renderDlg') { if (rendering) cancelRender = true; else $('renderDlg').classList.remove('open'); }
});

/* ---------- chrome ---------- */
$('sceneBtn').onclick = () => app.select('scene', null);
$('helpBtn').onclick = () => $('helpDlg').classList.add('open');
$('helpDlg').addEventListener('click', (e) => { if (e.target.id === 'helpDlg' || e.target.closest('[data-x=close]')) $('helpDlg').classList.remove('open'); });
$('example').onchange = (e) => { if (e.target.value) newScene(e.target.value); e.target.value = ''; };
$('dupBtn').onclick = duplicateSelected;
$('delBtn').onclick = deleteSelected;
function deleteSelected() {
  if (sel.kind === 'obj' && scene.obj(sel.id)) { const n = scene.obj(sel.id).name; scene.remove(sel.id); sel = { kind: null, id: null }; changed(); commit(); toast('Deleted ' + n); }
  else if (sel.kind === 'mat') { scene.removeMaterial(sel.id); sel = { kind: null, id: null }; changed(); commit(); }
}
function duplicateSelected() {
  if (sel.kind !== 'obj' || !scene.obj(sel.id)) return;
  const c = scene.duplicate(sel.id);
  app.select('obj', c.id); changed(); commit();
}

const actions = {
  new: () => newScene('blank'), open: openScene, save: () => saveScene(false), saveAs: () => saveScene(true),
  renderStill, renderSeq: renderSequence, exportGLB: () => exportGLB(), exportGLBCompact: () => exportGLB(null, frame, 'compact'), example: (n) => newScene(n),
  undo: () => history.undo(), redo: () => history.redo(), help: () => $('helpDlg').classList.add('open'),
  play: () => togglePlay(), frame: frameSelection, duplicate: duplicateSelected, scene: () => app.select('scene', null),
};
native?.onMenu((a, arg) => actions[a]?.(arg));
native?.onBeforeClose(async () => (!dirty ? true : native.confirm('Quit without saving? Strobe keeps an autosave of the last scene either way.')));

addEventListener('keydown', (e) => {
  const tag = e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (e.key === 'Escape') { closeMenu(); $('helpDlg').classList.remove('open'); if (!rendering) $('renderDlg').classList.remove('open'); return; }
  if (mod && k === 'z' && !native) { e.preventDefault(); e.shiftKey ? history.redo() : history.undo(); return; }
  if (mod && k === 'd') { e.preventDefault(); duplicateSelected(); return; }
  if (mod && k === 's' && !native) { e.preventDefault(); saveScene(false); return; }
  if (mod) return;
  if (e.key === ' ') { e.preventDefault(); togglePlay(); }
  else if (k === 'p') toggleTrace();
  else if (e.key === 'ArrowLeft') setFrame(e.shiftKey ? scene.settings.start : frame - 1);
  else if (e.key === 'ArrowRight') setFrame(e.shiftKey ? scene.settings.end : frame + 1);
  else if (e.key === 'Delete' || e.key === 'Backspace') deleteSelected();
  else if (k === 'e') setGizmo('translate');
  else if (k === 'r') setGizmo('rotate');
  else if (k === 't') setGizmo('scale');
  else if (k === 'f') frameSelection();
  else if (k === 'c') setCamView(!camView);
  else if (k === 'k') keyAll();
});

/* ---------- start ---------- */
let saved = null;
try { saved = localStorage.getItem(AUTOSAVE); } catch (e) { /* no storage */ }
try { if (saved) restore(saved); else throw new Error('first run'); }
catch (e) { buildPreset(scene, 'wave'); restore(serialize()); }
history.reset();
syncTimeInputs();
updateTitle();
viewFromCamera();
window.strobe = { scene, setFrame, rebuild, newScene, renderStill, getFR, caches, vp, app, togglePlay, isA };

/* ---------- control socket: lets scripts and Claude drive Strobe (shared/automation) ---------- */
registerStrobeAutomation({
  version: pkg.version, scene, history, api: window.strobe,
  frame: () => frame, sel: () => sel,
  file: () => ({ path: filePath, dirty }),
  add(type, { name, parent, params, link }) {
    const o = scene.add(type, { parent, params, name });
    const T = TYPES[type];
    if (T.cat === 'effector') {
      const cl = link && link.type === 'cloner' ? link : [...scene.objects].reverse().find((x) => x.type === 'cloner');
      if (link && link.type !== 'cloner') throw new Error('link for an effector must be a cloner');
      if (cl) cl.params.effectors = [...cl.params.effectors, o.id];
    } else if (T.cat === 'field' && link) {
      if (TYPES[link.type].cat !== 'effector') throw new Error('link for a field must be an effector');
      link.params.fields = [...link.params.fields, o.id];
    }
    sel = { kind: 'obj', id: o.id }; lastObj = o.id;
    changed(); commit();
    return o;
  },
  setValues(ent, values, { key, frame: at, interp } = {}) {
    if (at != null) setFrame(at);
    const opts = { autokey: !!key || autokey, interp: interp || $('tInterp').value };
    for (const [k, v] of Object.entries(values)) scene.set(ent, k, v, frame, opts);
    changed(); commit();
  },
  remove(id) { const gone = scene.remove(id); if (gone.has(sel.id)) sel = { kind: null, id: null }; changed(); commit(); return gone; },
  duplicate(id) { const c = scene.duplicate(id); app.select('obj', c.id); changed(); commit(); return c; },
  select: (kind, id) => app.select(kind, id),
  addMaterial(params, name, targets) {
    const m = scene.addMaterial({ color: PALETTE[scene.materials.length % PALETTE.length], ...params }, name);
    for (const o of targets) app.applyMaterial(m.id, o.id);
    changed(); commit();
    return m;
  },
  applyMaterial(matId, objId) { app.applyMaterial(matId, objId); commit(); },
  deleteKeys(ent, f, only) {
    let n = 0;
    for (const k in ent.keys || {}) {
      if (only && !only.includes(k)) continue;
      if (!keyAt(ent.keys[k], f)) continue;
      ent.keys[k] = removeKey(ent.keys[k], f); n++;
      if (!ent.keys[k].length) { ent.params[k] = scene.value(ent, k, f); delete ent.keys[k]; }
    }
    if (n) { changed(); commit(); }
    return n;
  },
  setScene({ start, end, fps }, values) {
    if (start != null) scene.settings.start = start;
    if (end != null) scene.settings.end = end;
    if (scene.settings.end <= scene.settings.start) scene.settings.end = scene.settings.start + 1;
    if (fps != null) scene.settings.fps = fps;
    for (const [k, v] of Object.entries(values)) scene.set({ params: scene.settings, keys: scene.settingsKeys }, k, v, frame, { autokey: false });
    syncTimeInputs(); setFrame(frame); changed(); commit();
    return scene.settings;
  },
  setRender(values) { Object.assign(scene.render, values); changed(); commit(); return scene.render; },
  setFrame: (f) => { togglePlay(false); setFrame(f); },
  renderStillTo: (path, at) => renderStill(path, at ?? frame),
  renderSequenceTo: (folder, start, end) => renderSequence(folder, start ?? scene.settings.start, end ?? scene.settings.end),
  exportTo: (path, at, level) => exportGLB(path, at ?? frame, level),
  newScene: async (preset) => { await newScene(preset, true); togglePlay(false); }, // stay on the first frame, so renders are predictable
  load(text, path) { restore(text); filePath = path; history.reset(); dirty = false; updateTitle(); },
  async save(path) {
    commit();
    const p = path || filePath;
    if (!p) throw new Error('This scene has no file yet. Pass path.');
    await native.writeFile(p, serialize());
    filePath = p; dirty = false; updateTitle();
    return p;
  },
  setCamView(on) { setCamView(on, true); return camView; },
  setTrace(on) { if (!!vp.opts.trace !== on) toggleTrace(); return !!vp.opts.trace; },
  frameSelection, togglePlay,
});
