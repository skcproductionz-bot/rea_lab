// Kiln: the procedural 3D app. Wires the shared engine and UI together and talks to Electron through window.native.

import './app.css';
import { Graph, History } from '../../../shared/core/graph.js';
import { NODE_TYPES, CATEGORIES } from '../../../shared/nodes/geometry-nodes.js';
import { Viewport } from '../../../shared/ui/viewport.js';
import { NodeEditor } from '../../../shared/ui/node-editor.js';
import { ParamPanel } from '../../../shared/ui/param-panel.js';
import { toOBJ, toSTL, toGLB, zip } from '../../../shared/io/export.js';
import { optimizeGLB } from '../../../shared/io/optimize-client.js';
import { buildPreset } from './presets.js';
import { registerKilnAutomation } from './automation.js';
import pkg from '../package.json';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const native = window.native || null;
if (!native) document.body.classList.add('web');

let toastT = 0;
function toast(m) { const t = $('toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => (t.style.display = 'none'), 3500); }

/* ---------- state ---------- */
const graph = new Graph(NODE_TYPES);
const AUTOSAVE = 'kiln.autosave.v1';
let filePath = null, dirty = false, firstShow = true;

const viewport = new Viewport($('view'));
const editor = new NodeEditor($('net'), graph, CATEGORIES, { onChange, toast });
const panel = new ParamPanel($('ptitle'), $('params'), graph, {
  codeHint: '<code>@P @N @Cd @v</code> vectors, <code>@pscale</code> number, <code>v@name f@name</code> new attributes, <code>@ptnum @numpt @Time @Frame</code>, <code>remove()</code> deletes the point. Full list under How it works.',
  onEdit: (nd, k, v, { code }) => { graph.setParam(nd, k, v); if (code) { clearTimeout(codeT); codeT = setTimeout(() => { refresh(); history.commitSoon(); }, 250); } else { refresh(); history.commitSoon(); } },
  onRename: () => { editor.updateStatus(); refresh(); commit(); },
  onDelete: (nd) => editor.deleteNode(nd.id),
  onDisplay: (nd) => editor.setDisplay(nd.id),
});
let codeT = 0;

const serialize = () => JSON.stringify(graph.toJSON({ app: 'kiln', view: editor.view, frame: graph.ctx.frame, end: +$('fend').value }));
function restore(text) {
  const d = graph.load(text);
  if (d.view) editor.view = { ...d.view };
  if (d.end) { $('fend').value = d.end; $('frame').max = d.end; }
  editor.rebuild(); panel.render(); refresh();
}
const history = new History(serialize, (s) => { restore(s); markDirty(); });
history.commit = ((orig) => function () { const changed = orig.call(this); if (changed) markDirty(); try { localStorage.setItem(AUTOSAVE, this.last); } catch (e) { /* storage full or off */ } return changed; })(history.commit);
const commit = () => history.commit();

function markDirty() { dirty = true; updateTitle(); }
function updateTitle() {
  const name = filePath ? filePath.split(/[\\/]/).pop() : 'Untitled';
  $('file').textContent = name + (dirty ? ' (edited)' : '');
  document.title = name + (dirty ? ' • ' : ' — ') + 'Kiln';
  native?.setDocument({ path: filePath, dirty });
}

function onChange(kind) {
  if (kind === 'select') { panel.render(); history.commitSoon(); return; }
  if (kind === 'view') { history.commitSoon(); return; }
  if (kind === 'move') { commit(); return; }
  panel.render(); refresh(); commit();
}

/* ---------- cooking ---------- */
function refresh() {
  const t0 = performance.now();
  const { node, result: g, error } = graph.cookDisplay();
  const ms = performance.now() - t0;
  viewport.show(g);
  if (g && g.np && firstShow) { viewport.frameAll(); firstShow = false; }
  $('hud').innerHTML = node
    ? `<b>${esc(node.name)}</b> &nbsp;${g ? g.np.toLocaleString() + ' points · ' + g.prims.length.toLocaleString() + ' polygons' : ''} · ${graph.cookCount} node${graph.cookCount === 1 ? '' : 's'} cooked in ${ms.toFixed(1)} ms`
      + (error ? `<br><span class="e">${esc(error.message)}</span>` : '') + (g ? '<br>attributes: ' + esc(Object.keys(g.attrs).join(', ')) : '')
    : 'Click the round flag on a node to show it here';
  editor.updateStatus();
}

/* ---------- files ---------- */
async function newScene(preset = 'blank', force = false) {
  if (!force && !(await confirmDiscard())) return;
  buildPreset(graph, preset);
  filePath = null; dirty = false; firstShow = true;
  editor.rebuild(); panel.render(); refresh(); history.reset(); updateTitle();
  requestAnimationFrame(() => editor.fit());
}
async function confirmDiscard() {
  if (!dirty) return true;
  const name = filePath ? filePath.split(/[\\/]/).pop() : 'this scene';
  return native ? native.confirm('You have unsaved changes in ' + name + '. Discard them?') : true;
}
async function openScene() {
  if (!native) return toast('Opening files needs the desktop app');
  if (!(await confirmDiscard())) return;
  const r = await native.openFile({ filters: [{ name: 'Kiln scene', extensions: ['kiln', 'json'] }] });
  if (!r) return;
  try { restore(r.text); filePath = r.path; dirty = false; firstShow = true; refresh(); history.reset(); updateTitle(); toast('Opened ' + r.path.split(/[\\/]/).pop()); }
  catch (e) { toast('Could not open that file: ' + e.message); }
}
async function saveScene(as = false) {
  history.commit();
  if (!native) return toast('Saving files needs the desktop app');
  let p = filePath;
  if (!p || as) p = await native.saveDialog({ defaultName: 'scene.kiln', filters: [{ name: 'Kiln scene', extensions: ['kiln'] }] });
  if (!p) return false;
  await native.writeFile(p, serialize());
  filePath = p; dirty = false; updateTitle(); toast('Saved ' + p.split(/[\\/]/).pop());
  return true;
}

/* ---------- export ---------- */
function currentGeo() {
  const g = viewport.geo;
  if (!g || !g.prims.length) { toast('Nothing to export: the displayed node has no polygons'); return null; }
  return g;
}
const baseName = () => (graph.byId(graph.disp)?.name || 'kiln');
async function saveBytes(defaultName, ext, data) {
  if (native) {
    const p = await native.saveDialog({ defaultName, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if (p) { await native.writeFile(p, data); toast('Exported ' + p.split(/[\\/]/).pop()); }
    return;
  }
  const url = URL.createObjectURL(new Blob([data])), a = document.createElement('a');
  a.href = url; a.download = defaultName; a.click(); setTimeout(() => URL.revokeObjectURL(url), 4000);
}
async function exportAs(kind, level = 'clean') {
  if (kind === 'seq') return exportSequence();
  const g = currentGeo();
  if (!g) return;
  const n = baseName();
  if (kind === 'glb') await saveBytes(n + '.glb', 'glb', (await optimizeGLB(await toGLB(g, n), level)).data);
  if (kind === 'obj') await saveBytes(n + '.obj', 'obj', toOBJ(g, n));
  if (kind === 'stl') await saveBytes(n + '.stl', 'stl', toSTL(g));
}
// Cooks every frame and writes one OBJ per frame (into a folder on desktop, a zip on the web).
async function exportSequence(toFolder = null, from = 1, to = +$('fend').value) {
  const start = from, end = to, keep = graph.ctx.frame, n = baseName(), files = [];
  let folder = toFolder;
  if (native && !folder) { folder = await native.pickFolder(); if (!folder) return; }
  for (let f = start; f <= end; f++) {
    graph.setFrame(f);
    const { result } = graph.cookDisplay();
    if (!result) continue;
    const name = `${n}.${String(f).padStart(4, '0')}.obj`, text = toOBJ(result, n);
    if (folder) await native.writeFile(folder + '/' + name, text); else files.push({ name, data: new TextEncoder().encode(text) });
    if (f % 10 === 0) toast(`Exporting frame ${f} of ${end}`);
  }
  graph.setFrame(keep); refresh();
  if (!folder) await saveBytes(n + '-frames.zip', 'zip', zip(files));
  else toast(`Wrote ${end - start + 1} frames to ${folder}`);
  return { folder, frames: end - start + 1 };
}

/* ---------- chrome ---------- */
const dlg = (id, open) => $(id).classList.toggle('open', open);
$('exportBtn').onclick = () => dlg('exportDlg', true);
$('help').onclick = () => dlg('helpDlg', true);
for (const d of ['exportDlg', 'helpDlg']) $(d).addEventListener('click', (e) => {
  const x = e.target.closest('[data-x]')?.dataset.x;
  if (e.target.id === d || x === 'close') dlg(d, false);
  else if (x) { dlg(d, false); exportAs(x); }
});
$('preset').onchange = (e) => { if (e.target.value) newScene(e.target.value); e.target.value = ''; };
for (const b of $('vbar').querySelectorAll('button')) b.onclick = () => {
  const v = b.dataset.v;
  if (v === 'frame') return viewport.frameAll();
  viewport.set(v, !viewport.opts[v]); b.classList.toggle('on', !!viewport.opts[v]);
};
const fr = $('frame');
function setFrame(f) { fr.value = f; $('flab').textContent = 'f ' + f; graph.setFrame(f); refresh(); }
fr.oninput = () => setFrame(+fr.value);
$('fend').onchange = () => { const e = Math.max(2, +$('fend').value | 0); $('fend').value = e; fr.max = e; if (+fr.value > e) setFrame(e); history.commitSoon(); };
let playing = false, acc = 0, last = 0;
function togglePlay() { playing = !playing; $('play').textContent = playing ? 'Pause' : 'Play'; $('play').classList.toggle('on', playing); last = performance.now(); acc = 0; if (playing) requestAnimationFrame(tick); }
function tick(t) {
  if (!playing) return;
  acc += t - last; last = t;
  if (acc >= 1000 / graph.ctx.fps) { acc = 0; let f = +fr.value + 1; if (f > +fr.max) f = 1; setFrame(f); }
  requestAnimationFrame(tick);
}
$('play').onclick = togglePlay;

const actions = {
  new: () => newScene('blank'), open: openScene, save: () => saveScene(false), saveAs: () => saveScene(true),
  exportGLB: () => exportAs('glb'), exportGLBCompact: () => exportAs('glb', 'compact'), exportOBJ: () => exportAs('obj'), exportSTL: () => exportAs('stl'), exportSeq: () => exportAs('seq'),
  undo: () => history.undo(), redo: () => history.redo(), addNode: () => editor.openMenuAtMouse(),
  frameAll: () => viewport.frameAll(), play: togglePlay, help: () => dlg('helpDlg', true),
  example: (name) => newScene(name),
};
native?.onMenu((action, arg) => actions[action]?.(arg));
native?.onBeforeClose(async () => { if (!dirty || !filePath) return true; return native.confirm('Quit without saving ' + filePath.split(/[\\/]/).pop() + '? Kiln keeps an autosave of the last scene either way.'); });

addEventListener('keydown', (e) => {
  const tag = e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Tab') { e.preventDefault(); editor.openMenuAtMouse(); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && graph.sel != null) editor.deleteNode(graph.sel);
  else if (!native && mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? history.redo() : history.undo(); }
  else if (e.key === 'Escape') { editor.hideMenu(); dlg('helpDlg', false); dlg('exportDlg', false); }
  else if (e.key === 'f' && !mod) viewport.frameAll();
  else if (e.key === 'p' && !mod) $('vbar').querySelector('[data-v=trace]').click();
  else if (e.key === 'r' && !mod && graph.sel != null) editor.setDisplay(graph.sel);
  else if (e.key === ' ' && !mod) { e.preventDefault(); togglePlay(); }
});

/* ---------- start ---------- */
let saved = null;
try { saved = localStorage.getItem(AUTOSAVE); } catch (e) { /* no storage */ }
try { if (saved) restore(saved); else { buildPreset(graph, 'rocks'); editor.rebuild(); panel.render(); refresh(); requestAnimationFrame(() => editor.fit()); } }
catch (e) { buildPreset(graph, 'rocks'); editor.rebuild(); panel.render(); refresh(); }
history.reset();
updateTitle();
window.kiln = { graph, viewport, editor, history, refresh, buildPreset, toOBJ, toSTL, toGLB, zip, setFrame };

/* ---------- control socket: lets scripts and Claude drive Kiln (shared/automation) ---------- */
registerKilnAutomation({
  version: pkg.version, graph, editor, viewport, history, types: NODE_TYPES, categories: CATEGORIES, api: window.kiln,
  changed: onChange, setFrame,
  file: () => ({ path: filePath, dirty }),
  getEnd: () => +$('fend').value,
  setEnd: (e) => { $('fend').value = Math.max(2, e | 0); $('fend').onchange(); },
  setTrace: (on) => { const b = $('vbar').querySelector('[data-v=trace]'); if (!!viewport.opts.trace !== on) b.click(); },
  newScene: (preset) => newScene(preset, true),
  load: (text, path) => { restore(text); filePath = path; dirty = false; firstShow = true; refresh(); history.reset(); updateTitle(); },
  save: async (path) => {
    history.commit();
    const p = path || filePath;
    if (!p) throw new Error('This scene has no file yet. Pass path.');
    await native.writeFile(p, serialize());
    filePath = p; dirty = false; updateTitle();
    return p;
  },
  exportTo: async (format, path, level = 'clean') => {
    const { result: g, error } = graph.cookDisplay();
    if (error) throw new Error('The displayed node failed: ' + error.message);
    if (!g || !g.prims.length) throw new Error('The displayed node has no polygons to export');
    const n = baseName();
    const opt = format === 'glb' ? await optimizeGLB(await toGLB(g, n), level) : null;
    const data = opt ? opt.data : format === 'obj' ? toOBJ(g, n) : toSTL(g);
    await native.writeFile(path, data);
    return { path, bytes: typeof data === 'string' ? data.length : data.byteLength, polygons: g.prims.length, ...(opt && { optimize: opt.level, unoptimizedBytes: opt.before }) };
  },
  exportSequence: (folder, start = 1, end = +$('fend').value) => exportSequence(folder, start, end),
});
