// Grain: a video editor and colour grading app. Wires the timeline, viewer, Color page and Deliver page together
// and talks to Electron (files, FFmpeg) through window.native.

import './app.css';
import { History } from '../../../shared/core/graph.js';
import * as T from '../../../shared/timeline/timeline.js';
import { parseCube, toCube } from '../../../shared/color/grade.js';
import { LUT_OPTIONS } from '../../../shared/color/color-nodes.js';
import { Compositor, Player } from './player.js';
import { TimelineUI, timecode } from './timeline-ui.js';
import { ColorPage, bakeGrade, drawScope } from './color-ui.js';
import { registerGrainAutomation } from './automation.js';
import pkg from '../package.json';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const native = window.native || null;
const AUTOSAVE = 'grain.autosave.v1';
const LUTN = 33;

let toastT = 0;
function toast(m) { const t = $('toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => (t.style.display = 'none'), 4000); }

/* ---------- state ---------- */
let project = T.newProject();
let filePath = null, dirty = false, page = 'edit';
const luts = {};        // id -> parsed .cube
const lutText = {};     // id -> original text, saved into the project file
const cache = { thumbs: {}, peaks: {}, proxyProgress: {} };
const urlOf = (m) => 'grain://app/media/' + encodeURIComponent(m.proxy || m.path);
const P = () => project;

const comp = new Compositor($('screen'));
const player = new Player(comp, { project: P, urlOf, onFrame: (f) => onFrame(f), onError: (m, err) => mediaError(m, err) });
const timeline = new TimelineUI($('timeline'), {
  project: P, player, toast,
  media: { thumb: (id) => cache.thumbs[id], peaks: (id) => cache.peaks[id] },
  onEdit: () => { player.dirty = true; commit(); renderInspector(); },
  onSelect: () => renderInspector(),
  onOpenColor: (id) => { const c = project.clips.find((x) => x.id === id); if (c) { player.seek(c.start); setPage('color'); pickColorClip(c); } },
});
const color = new ColorPage({ root: $('pg-color'), nodes: $('nodes'), ptitle: $('cptitle'), params: $('cparams'), wheels: $('wheels'), curves: $('curves'), which: $('which') }, {
  luts, toast,
  onGrade: (clip, done) => { updateLUT(clip); player.dirty = true; if (done) { commit(); renderStrip(); timeline.render(); } else history.commitSoon(600); },
});

/* ---------- undo, autosave, title ---------- */
const snapshot = () => JSON.stringify(project);
const history = new History(snapshot, (s) => { project = JSON.parse(s); afterLoad(false); markDirty(); });
history.commit = ((orig) => function () { const ch = orig.call(this); if (ch) { markDirty(); try { localStorage.setItem(AUTOSAVE, JSON.stringify(fileData())); } catch (e) { /* storage full */ } } return ch; })(history.commit);
const commit = () => history.commit();
const fileData = () => ({ ...project, luts: lutText });

function markDirty() { dirty = true; updateTitle(); }
function updateTitle() {
  const name = filePath ? filePath.split(/[\\/]/).pop() : 'Untitled';
  $('file').textContent = name + (dirty ? ' (edited)' : '');
  document.title = name + (dirty ? ' • ' : ' — ') + 'Grain';
  native?.setDocument({ path: filePath, dirty });
}

/* ---------- grades -> LUTs ---------- */
const lutKeys = new Map();
let lutVersion = 0;
function updateLUT(c) {
  if (!c.grade) { comp.dropLUT(c.id); lutKeys.delete(c.id); return; }
  const key = JSON.stringify([c.grade.nodes, c.grade.disp]) + lutVersion;
  if (lutKeys.get(c.id) === key) return;
  lutKeys.set(c.id, key);
  try { comp.setLUT(c.id, key, bakeGrade(c.grade, luts, LUTN), LUTN); } catch (e) { comp.dropLUT(c.id); }
}
function updateAllLUTs() {
  const ids = new Set(project.clips.map((c) => c.id));
  for (const id of [...lutKeys.keys()]) if (!ids.has(id)) { comp.dropLUT(id); lutKeys.delete(id); }
  for (const c of project.clips) updateLUT(c);
}
function addLUT(name, text) {
  const lut = parseCube(text);
  let id = name.replace(/\.cube$/i, ''), i = 1;
  while (luts[id] && lutText[id] !== text) id = name.replace(/\.cube$/i, '') + ' ' + ++i;
  luts[id] = lut; lutText[id] = text;
  if (!LUT_OPTIONS.some((o) => o[0] === id)) LUT_OPTIONS.push([id, id]);
  if (LUT_OPTIONS[0][0] === '' && LUT_OPTIONS.length > 1) LUT_OPTIONS[0][1] = 'None';
  lutVersion++;
  return id;
}

/* ---------- media ---------- */
const nextId = (prefix) => prefix + project.next++;
async function importMedia(infos) {
  if (!infos || !infos.length) return;
  let added = 0;
  const firstVideo = !project.media.some((m) => m.kind === 'video') && !project.clips.length;
  for (const info of infos) {
    if (info.error) { toast(info.error); continue; }
    if (project.media.some((m) => m.path === info.path)) continue;
    const m = { id: nextId('m'), name: info.name, path: info.path, kind: info.kind, dur: info.dur, w: info.w, h: info.h, fps: info.fps, hasAudio: info.hasAudio, vcodec: info.vcodec, proxy: null, needsProxy: info.needsProxy };
    project.media.push(m); added++;
    if (firstVideo && m.kind === 'video' && m.w && project.media.filter((x) => x.kind === 'video').length === 1) {
      const fps = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60].reduce((a, b) => (Math.abs(b - m.fps) < Math.abs(a - m.fps) ? b : a), 24);
      Object.assign(project, { fps, width: m.w - (m.w % 2), height: m.h - (m.h % 2) });
      toast(`Timeline set to ${project.width}×${project.height} at ${fps} fps to match ${m.name}`);
    }
    loadMediaExtras(m);
  }
  if (added) { renderPool(); commit(); timeline.render(); }
}
async function loadMediaExtras(m) {
  if (!native) return;
  if (m.kind !== 'audio') native.thumbnail(m.path, m.kind === 'video' ? Math.min(1, m.dur / 3) : 0).then((d) => { if (d) { cache.thumbs[m.id] = d; renderPool(); timeline.render(); renderStrip(); } });
  if (m.kind === 'audio' || m.hasAudio) native.peaks(m.path).then((pk) => { if (pk) { cache.peaks[m.id] = pk; timeline.render(); } });
  if (m.needsProxy && !m.proxy) makeProxy(m);
}
async function makeProxy(m) {
  if (cache.proxyProgress[m.id] != null) return;
  cache.proxyProgress[m.id] = 0; renderPool();
  try {
    const out = await native.makeProxy(m.path, m.dur);
    for (const x of project.media) if (x.path === m.path) x.proxy = out;
    player.forget(m.id); player.dirty = true;
    toast('Preview copy ready for ' + m.name);
  } catch (e) { toast(e.message); }
  delete cache.proxyProgress[m.id]; renderPool();
}
function mediaError(m, err) {
  if (m.kind === 'video' && !m.proxy && native) { m.needsProxy = true; toast(`${m.name} can't play directly here, so Grain is making a preview copy`); makeProxy(m); }
  else if (err) toast(`Could not play ${m.name}` + (m.proxy ? ' (preview copy)' : ''));
}
native?.onProxyProgress((p, f) => { const m = project.media.find((x) => x.path === p); if (m) { cache.proxyProgress[m.id] = f; renderPoolProgress(m.id, f); } });

const fmtDur = (s) => { const m = Math.floor(s / 60), r = Math.floor(s % 60); return m + ':' + String(r).padStart(2, '0'); };
let poolSel = null;
function renderPool() {
  const list = $('poolList');
  $('pool').classList.toggle('has', project.media.length > 0);
  list.innerHTML = project.media.map((m) => {
    const th = cache.thumbs[m.id], pr = cache.proxyProgress[m.id];
    return `<div class="mcard${poolSel === m.id ? ' sel' : ''}" draggable="true" data-id="${m.id}" title="${esc(m.path)}">
      <div class="im" style="${th ? `background-image:url(${th})` : ''}">${th ? '' : m.kind === 'audio' ? '♪ audio' : m.kind}</div>
      ${pr != null ? `<span class="badge">preview copy ${Math.round(pr * 100)}%</span><div class="bar" style="width:${pr * 100}%"></div>` : m.proxy ? '<span class="badge" title="Plays from an H.264 preview copy; renders use the original">proxy</span>' : ''}
      <div class="nm">${esc(m.name)}</div><div class="mt">${m.kind === 'image' ? `${m.w}×${m.h} still` : fmtDur(m.dur) + (m.w ? ` · ${m.w}×${m.h}` : '') + (m.fps ? ` · ${+m.fps.toFixed(3)}` : '')}</div></div>`;
  }).join('');
}
function renderPoolProgress(id, f) {
  const card = $('poolList').querySelector(`[data-id="${id}"]`);
  if (!card) return;
  const b = card.querySelector('.badge'), bar = card.querySelector('.bar');
  if (b) b.textContent = 'preview copy ' + Math.round(f * 100) + '%';
  if (bar) bar.style.width = f * 100 + '%';
}
$('poolList').addEventListener('dragstart', (e) => { const c = e.target.closest('.mcard'); if (c) { e.dataTransfer.setData('text/grain-media', c.dataset.id); e.dataTransfer.effectAllowed = 'copy'; } });
$('poolList').addEventListener('click', (e) => { const c = e.target.closest('.mcard'); poolSel = c ? c.dataset.id : null; for (const x of $('poolList').children) x.classList.toggle('sel', x === c); });
$('poolList').addEventListener('dblclick', (e) => {
  const c = e.target.closest('.mcard'), m = c && project.media.find((x) => x.id === c.dataset.id);
  if (!m) return;
  const at = Math.max(0, ...project.clips.filter((x) => x.track === (m.kind === 'audio' ? 'A1' : 'V1')).map(T.endOf));
  const made = T.placeMedia(project, m, at, 'V1', 'A1');
  timeline.select(made.map((x) => x.id)); player.seek(at); commit();
});
$('importBtn').onclick = () => doImport();
async function doImport() { if (!native) return toast('Importing needs the desktop app'); importMedia(await native.importDialog()); }
// Drop files from Finder anywhere on the window.
addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); $('pool').classList.add('drop'); } });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('pool').classList.remove('drop'); });
addEventListener('drop', async (e) => {
  $('pool').classList.remove('drop');
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  if (!native) return toast('Importing needs the desktop app');
  // A FileList does not survive the trip through contextBridge; a plain array of Files does.
  importMedia(await native.importFiles([...e.dataTransfer.files]));
});

/* ---------- inspector ---------- */
function renderInspector() {
  const el = $('insp'), cl = timeline.selected();
  if (!cl.length) {
    el.innerHTML = `<p>Select a clip to change its size, position, opacity, volume and fades.</p><h4>Timeline</h4><p>${project.width}×${project.height} · ${project.fps} fps · ${timecode(T.duration(project), project.fps)} long · ${project.clips.length} clips</p>`;
    return;
  }
  const v = cl.filter((c) => T.trackOf(project, c.track).kind === 'video'), a = cl.filter((c) => T.trackOf(project, c.track).kind === 'audio'), c0 = cl[0];
  const m = T.mediaOf(project, c0), fps = project.fps;
  const row = (k, label, min, max, step, val, unit = '') => `<div class="f"><label for="i_${k}">${label}</label><input type="range" data-k="${k}" min="${min}" max="${max}" step="${step}" value="${val}" aria-label="${label}"><input type="number" id="i_${k}" data-k="${k}" min="${min}" max="${max}" step="${step}" value="${+(+val).toFixed(3)}">${unit}</div>`;
  let h = `<div class="f"><label for="i_name">Name</label><input class="wide" type="text" id="i_name" data-k="name" value="${esc(c0.name || '')}"></div>`;
  h += `<p>${esc(m?.name || 'Missing media')}<br>${timecode(c0.start, fps)} → ${timecode(T.endOf(c0), fps)} · ${(c0.dur / fps).toFixed(2)} s${cl.length > 1 ? ` · ${cl.length} clips selected` : ''}</p>`;
  if (v.length) {
    const c = v[0];
    h += '<h4>Video</h4>' + row('opacity', 'Opacity', 0, 1, 0.01, c.opacity) + row('scale', 'Zoom', 0.1, 4, 0.01, c.scale) + row('x', 'Position X', -1, 1, 0.005, c.x) + row('y', 'Position Y', -1, 1, 0.005, c.y)
      + row('trans', 'Dissolve in (s)', 0, Math.min(5, c.dur / fps), 1 / fps, c.trans / fps);
    h += row('vfadeIn', 'Fade in (s)', 0, Math.min(5, c.dur / fps), 1 / fps, c.fadeIn / fps) + row('vfadeOut', 'Fade out (s)', 0, Math.min(5, c.dur / fps), 1 / fps, c.fadeOut / fps);
  }
  if (a.length) {
    const c = a[0];
    h += '<h4>Audio</h4>' + row('volume', 'Volume', 0, 2, 0.01, c.volume) + row('afadeIn', 'Fade in (s)', 0, Math.min(10, c.dur / fps), 1 / fps, c.fadeIn / fps) + row('afadeOut', 'Fade out (s)', 0, Math.min(10, c.dur / fps), 1 / fps, c.fadeOut / fps);
  }
  el.innerHTML = h;
}
$('insp').addEventListener('input', (e) => {
  const k = e.target.dataset.k;
  if (!k) return;
  const cl = timeline.selected(), fps = project.fps;
  if (k === 'name') { for (const c of cl) c.name = e.target.value; timeline.render(); history.commitSoon(); return; }
  const val = parseFloat(e.target.value);
  if (!isFinite(val)) return;
  for (const o of $('insp').querySelectorAll(`[data-k="${k}"]`)) if (o !== e.target) o.value = val;
  const isV = (c) => T.trackOf(project, c.track).kind === 'video';
  for (const c of cl) {
    if (['opacity', 'scale', 'x', 'y'].includes(k) && isV(c)) c[k] = val;
    if (k === 'trans' && isV(c)) c.trans = Math.min(c.dur, Math.round(val * fps));
    if (k === 'vfadeIn' && isV(c)) c.fadeIn = Math.round(val * fps);
    if (k === 'vfadeOut' && isV(c)) c.fadeOut = Math.round(val * fps);
    if (k === 'volume' && !isV(c)) c.volume = val;
    if (k === 'afadeIn' && !isV(c)) c.fadeIn = Math.round(val * fps);
    if (k === 'afadeOut' && !isV(c)) c.fadeOut = Math.round(val * fps);
  }
  player.dirty = true; timeline.render(); history.commitSoon();
});

/* ---------- viewer ---------- */
const viewer = $('viewer');
function placeViewer() { $('slot-' + page).appendChild(viewer); viewer.classList.toggle('color', page === 'color'); fitScreen(); }
function fitScreen() {
  const wrap = viewer.querySelector('.vwrap'), W = wrap.clientWidth - 16, H = wrap.clientHeight - 16, a = project.width / project.height;
  if (W <= 0 || H <= 0) return;
  let w = W, h = W / a;
  if (h > H) { h = H; w = H * a; }
  const cv = $('screen'), dpr = devicePixelRatio || 1;
  cv.style.width = Math.round(w) + 'px'; cv.style.height = Math.round(h) + 'px';
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  player.dirty = true;
}
new ResizeObserver(fitScreen).observe(viewer.querySelector('.vwrap'));
viewer.querySelector('.transport').addEventListener('click', (e) => {
  const v = e.target.closest('button')?.dataset.v;
  if (v) transport(v);
});
function transport(v) {
  const f = player.frame, pts = T.editPoints(project);
  if (v === 'play') player.toggle();
  if (v === 'back') { player.pause(); player.seek(f - 1); }
  if (v === 'fwd') { player.pause(); player.seek(f + 1); }
  if (v === 'prev') player.seek([...pts].reverse().find((q) => q < f) ?? 0);
  if (v === 'next') player.seek(pts.find((q) => q > f) ?? f);
  if (v === 'in' || v === 'out') {
    const r = project.range || { in: 0, out: T.duration(project) };
    r[v] = v === 'out' ? f + 1 : f;
    if (r.out <= r.in) r[v === 'in' ? 'out' : 'in'] = v === 'in' ? Math.max(r.in + 1, T.duration(project)) : 0;
    project.range = r; timeline.drawRuler(); commit(); toast(`Marked ${v} at ${timecode(f, project.fps)}`);
  }
  if (v === 'loop') { player.loop = !player.loop; viewer.querySelector('[data-v=loop]').classList.toggle('on', player.loop); }
  if (v === 'bypass') { player.bypass = !player.bypass; viewer.querySelector('[data-v=bypass]').classList.toggle('on', player.bypass); player.dirty = true; }
}
let lastStripClip = null;
function onFrame(f) {
  $('vtc').textContent = timecode(f, project.fps);
  viewer.querySelector('.play').textContent = player.playing ? 'Pause' : 'Play';
  timeline.updatePlayhead(f);
  if (page === 'color' && !player.playing) {
    const c = clipUnderPlayhead();
    if (c && c !== color.clip && c.id !== lastStripClip) pickColorClip(c);
  }
}

/* ---------- color page ---------- */
const videoClips = () => project.clips.filter((c) => T.trackOf(project, c.track)?.kind === 'video').sort((a, b) => a.start - b.start || b.track.localeCompare(a.track));
function clipUnderPlayhead() {
  const f = player.frame, vt = project.tracks.filter((t) => t.kind === 'video' && !t.mute).reverse();
  for (const t of vt) { const c = project.clips.find((x) => x.track === t.id && x.start <= f && T.endOf(x) > f); if (c) return c; }
  return null;
}
function pickColorClip(c) { lastStripClip = c ? c.id : null; color.setClip(c); renderStrip(); }
function renderStrip() {
  if (page !== 'color') return;
  $('strip').innerHTML = videoClips().map((c) => `<div class="sclip${color.clip && color.clip.id === c.id ? ' on' : ''}" data-id="${c.id}" title="${esc(c.name || '')}"><div class="im" style="${cache.thumbs[c.media] ? `background-image:url(${cache.thumbs[c.media]})` : ''}"></div>${c.grade ? '<i class="gr"></i>' : ''}<span>${c.track} · ${timecode(c.start, project.fps)}</span></div>`).join('') || '<p class="dim small">No video clips on the timeline yet.</p>';
}
$('strip').addEventListener('click', (e) => { const s = e.target.closest('.sclip'), c = s && project.clips.find((x) => x.id === s.dataset.id); if (c) { player.pause(); player.seek(c.start); pickColorClip(c); } });
$('resetGrade').onclick = () => color.reset();
let gradeClipboard = null;
$('copyGrade').onclick = () => { if (!color.clip?.grade) return toast('This clip has no grade yet'); gradeClipboard = JSON.parse(JSON.stringify(color.clip.grade)); toast('Grade copied'); };
$('pasteGrade').onclick = () => {
  if (!gradeClipboard) return toast('Copy a grade first');
  const targets = timeline.selected().filter((c) => T.trackOf(project, c.track).kind === 'video');
  const list = targets.length > 1 ? targets : color.clip ? [color.clip] : [];
  for (const c of list) { c.grade = JSON.parse(JSON.stringify(gradeClipboard)); updateLUT(c); }
  if (color.clip) color.setClip(color.clip);
  player.dirty = true; commit(); renderStrip(); timeline.render(); toast(`Grade pasted onto ${list.length} clip${list.length === 1 ? '' : 's'}`);
};
async function loadLUT() {
  if (!native) return toast('Loading files needs the desktop app');
  const r = await native.openFile({ filters: [{ name: 'LUT', extensions: ['cube'] }] });
  if (!r) return;
  try {
    const id = addLUT(r.path.split(/[\\/]/).pop(), r.text);
    if (page !== 'color') setPage('color');
    const nd = color.graph.byId(color.graph.sel);
    if (nd && nd.type === 'lut') { color.graph.setParam(nd, 'lut', id); color.panel.render(); color.save(true); } else color.addLUTNode(id);
    updateAllLUTs(); toast('Loaded LUT ' + id);
  } catch (e) { toast('Could not read that LUT: ' + e.message); }
}
$('lutBtn').onclick = loadLUT;
async function exportGradeLUT() {
  if (!color.clip?.grade) return toast('Pick a graded clip on the Color page first');
  const cube = toCube(bakeGrade(color.clip.grade, luts, 33), 33, color.clip.name || 'Grain grade');
  const p = await native?.saveDialog({ defaultName: (color.clip.name || 'grade').replace(/\.\w+$/, '') + '.cube', filters: [{ name: 'LUT', extensions: ['cube'] }] });
  if (p) { await native.writeFile(p, cube); toast('Saved ' + p.split(/[\\/]/).pop()); }
}
let scopeT = 0;
function scopeLoop() {
  if (page === 'color' && performance.now() - scopeT > (player.playing ? 150 : 250)) {
    scopeT = performance.now();
    const t = comp.fbo(320, 180);
    player.render(t);
    const px = comp.read(t);
    drawScope($('scope'), $('scopeMode').value, px, 320, 180);
    player.dirty = true;
  }
  requestAnimationFrame(scopeLoop);
}
requestAnimationFrame(scopeLoop);

/* ---------- pages ---------- */
function setPage(p) {
  page = p;
  for (const b of document.querySelectorAll('[data-page]')) b.classList.toggle('on', b.dataset.page === p);
  for (const s of document.querySelectorAll('.page')) s.classList.toggle('on', s.id === 'pg-' + p);
  placeViewer();
  if (p === 'color') { player.pause(); const c = clipUnderPlayhead() || (color.clip && project.clips.includes(color.clip) ? color.clip : videoClips()[0]); pickColorClip(c || null); }
  if (p === 'edit') timeline.render();
  if (p === 'deliver') renderDeliver();
}
for (const b of document.querySelectorAll('[data-page]')) b.onclick = () => setPage(b.dataset.page);

/* ---------- deliver ---------- */
const evenize = (n) => Math.max(2, Math.round(n / 2) * 2);
function renderDeliver() {
  const sel = $('rRes'), keep = sel.value, a = project.width / project.height;
  const opts = [['tl', `Timeline (${project.width}×${project.height})`], ['2160', `${evenize(2160 * a)}×2160 (4K)`], ['1080', `${evenize(1080 * a)}×1080`], ['720', `${evenize(720 * a)}×720`]];
  sel.innerHTML = opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  sel.value = opts.some((o) => o[0] === keep) ? keep : 'tl';
  if (!$('rName').dataset.touched) $('rName').value = (filePath ? filePath.split(/[\\/]/).pop().replace(/\.grain$/, '') : 'movie');
  native?.ffmpegInfo().then((i) => { $('ffInfo').textContent = i.ok ? 'FFmpeg: ' + i.path : 'FFmpeg was not found. Run npm install again, or install it with Homebrew (brew install ffmpeg).'; });
}
$('rName').oninput = () => ($('rName').dataset.touched = '1');
const fpsArg = (f) => ({ 23.976: '24000/1001', 29.97: '30000/1001', 59.94: '60000/1001' })[f] || String(f);
let rendering = null;
$('renderBtn').onclick = async () => {
  if (!native) return toast('Rendering needs the desktop app');
  if (rendering) return;
  if (!T.duration(project)) return toast('The timeline is empty');
  const res = $('rRes').value, codec = $('rCodec').value, ext = codec === 'prores' ? 'mov' : 'mp4';
  const out = await native.saveDialog({ defaultName: ($('rName').value || 'movie') + '.' + ext, filters: [{ name: 'Movie', extensions: [ext] }] });
  if (!out) return;
  await renderMovie({ out, codec, quality: +$('rQual').value, height: res === 'tl' ? null : +res, inout: $('rRange').value === 'io', audio: $('rAudio').checked });
};
// Renders the timeline with FFmpeg. Used by the Render button and by the control socket's render command.
async function renderMovie({ out, codec = 'h264', quality = 20, height = null, inout = false, audio = true }) {
  if (rendering) throw new Error('A render is already running');
  const dur = T.duration(project);
  if (!dur) throw new Error('The timeline is empty');
  const r = inout && project.range ? project.range : { in: 0, out: dur };
  const a = project.width / project.height;
  const H = height ? evenize(height) : project.height, W = height ? evenize(H * a) : project.width;
  const mix = audio ? T.audioMix(project, r.in, r.out) : null;
  const audioGraph = mix ? mix.filter : null;
  const audioInputs = mix ? mix.inputs.map((a) => ({ path: project.media.find((m) => m.id === a.media).path, ss: a.ss, t: a.t })) : [];
  player.pause();
  rendering = { cancel: false };
  const prog = $('rProg'), bar = prog.querySelector('i'), txt = prog.querySelector('p');
  prog.hidden = false; $('renderBtn').disabled = true;
  const t0 = performance.now();
  let ok = false, log = '';
  try {
    await native.exportStart({ width: W, height: H, fps: fpsArg(project.fps), codec, quality, audioInputs, audioGraph, out });
    const target = comp.fbo(W, H), keep = player.frame;
    for (let f = r.in; f < r.out; f++) {
      if (rendering.cancel) break;
      const px = await player.renderExact(f, target);
      await native.exportFrame(px);
      const done = (f - r.in + 1) / (r.out - r.in), el = (performance.now() - t0) / 1000, rate = (f - r.in + 1) / el;
      bar.style.width = done * 100 + '%';
      txt.textContent = `Frame ${f - r.in + 1} of ${r.out - r.in} · ${rate.toFixed(1)} fps · about ${Math.ceil(((r.out - f - 1) / rate))} s left`;
      if ((f & 7) === 0) { player.frame = f; onFrame(f); }
    }
    const res2 = await native.exportFinish(rendering.cancel);
    ok = res2.ok; log = res2.log;
    player.seek(keep);
  } catch (e) { log = e.message; try { await native.exportFinish(true); } catch (e2) { /* already stopped */ } }
  const cancelled = rendering.cancel;
  rendering = null; $('renderBtn').disabled = false; player.dirty = true;
  if (ok) { txt.innerHTML = `Done in ${((performance.now() - t0) / 1000).toFixed(1)} s. <button id="reveal">Show in Finder</button>`; $('reveal').onclick = () => native.reveal(out); toast('Rendered ' + out.split(/[\\/]/).pop()); }
  else txt.textContent = cancelled ? 'Render cancelled.' : 'Render failed: ' + log;
  return { ok, cancelled, path: out, width: W, height: H, frames: r.out - r.in, seconds: +((performance.now() - t0) / 1000).toFixed(1), log: ok ? undefined : log };
}
$('rCancel').onclick = () => { if (rendering) rendering.cancel = true; };

/* ---------- timeline settings ---------- */
const dlg = (id, open) => $(id).classList.toggle('open', open);
$('settingsBtn').onclick = openSettings;
function openSettings() { $('sFps').value = String(project.fps); $('sW').value = project.width; $('sH').value = project.height; dlg('settingsDlg', true); }
$('settingsDlg').addEventListener('click', (e) => {
  const x = e.target.dataset.x;
  if (e.target.id === 'settingsDlg' || x === 'close') return dlg('settingsDlg', false);
  if (x !== 'apply') return;
  const fps = +$('sFps').value, k = fps / project.fps;
  if (k !== 1) for (const c of project.clips) for (const key of ['start', 'in', 'dur', 'trans', 'fadeIn', 'fadeOut']) c[key] = Math.round(c[key] * k);
  if (k !== 1 && project.range) { project.range.in = Math.round(project.range.in * k); project.range.out = Math.round(project.range.out * k); }
  project.fps = fps; project.width = evenize(+$('sW').value || 1920); project.height = evenize(+$('sH').value || 1080);
  dlg('settingsDlg', false); fitScreen(); timeline.render(); renderInspector(); commit();
});
$('helpBtn').onclick = () => dlg('helpDlg', true);
$('helpDlg').addEventListener('click', (e) => { if (e.target.id === 'helpDlg' || e.target.dataset.x === 'close') dlg('helpDlg', false); });

/* ---------- files ---------- */
function afterLoad(resetView = true) {
  for (const c of project.clips) Object.assign(c, T.clipDefaults(project, c));
  if (resetView) { timeline.sel.clear(); }
  else { const ids = new Set(project.clips.map((c) => c.id)); for (const id of [...timeline.sel]) if (!ids.has(id)) timeline.sel.delete(id); }
  updateAllLUTs(); renderPool(); timeline.render(); renderInspector(); fitScreen();
  if (page === 'color') { const c = color.clip && project.clips.find((x) => x.id === color.clip.id); pickColorClip(c || clipUnderPlayhead()); }
  player.seek(Math.min(player.frame, Math.max(0, T.duration(project) - 1)));
}
function loadData(d) {
  if (!d || d.format !== 'grain-project') throw Error('This is not a Grain project');
  for (const k of Object.keys(luts)) { delete luts[k]; delete lutText[k]; }
  LUT_OPTIONS.splice(1);
  for (const [id, text] of Object.entries(d.luts || {})) { try { luts[id] = parseCube(text); lutText[id] = text; LUT_OPTIONS.push([id, id]); } catch (e) { /* skip a broken LUT */ } }
  lutVersion++;
  const { luts: _l, ...rest } = d;
  project = Object.assign(T.newProject(), rest);
  for (const m of project.media) loadMediaExtras(m);
}
async function confirmDiscard() {
  if (!dirty || !project.clips.length) return true;
  return native ? native.confirm('You have unsaved changes. Discard them?') : true;
}
async function newProject(force = false) {
  if (!force && !(await confirmDiscard())) return;
  loadData(T.newProject()); filePath = null; dirty = false; afterLoad(); history.reset(); updateTitle();
}
async function openProject() {
  if (!native) return toast('Opening files needs the desktop app');
  if (!(await confirmDiscard())) return;
  const r = await native.openFile({ filters: [{ name: 'Grain project', extensions: ['grain'] }] });
  if (!r) return;
  try { loadData(JSON.parse(r.text)); filePath = r.path; dirty = false; afterLoad(); history.reset(); updateTitle(); toast('Opened ' + r.path.split(/[\\/]/).pop()); timeline.fit(); }
  catch (e) { toast('Could not open that file: ' + e.message); }
}
async function saveProject(as = false) {
  history.commit();
  if (!native) return toast('Saving files needs the desktop app');
  let p = filePath;
  if (!p || as) p = await native.saveDialog({ defaultName: 'project.grain', filters: [{ name: 'Grain project', extensions: ['grain'] }] });
  if (!p) return false;
  await native.writeFile(p, JSON.stringify(fileData()));
  filePath = p; dirty = false; updateTitle(); toast('Saved ' + p.split(/[\\/]/).pop());
  return true;
}

/* ---------- menus and keys ---------- */
const actions = {
  new: newProject, open: openProject, save: () => saveProject(false), saveAs: () => saveProject(true),
  import: doImport, loadLUT, exportLUT: exportGradeLUT, page: setPage, help: () => dlg('helpDlg', true), settings: openSettings,
  undo: () => history.undo(), redo: () => history.redo(),
  split: () => timeline.action('split'), dissolve: () => timeline.action('dissolve'), rippleDelete: () => timeline.deleteSelected(true),
  addTrack: (k) => timeline.action(k === 'video' ? 'addv' : 'adda'),
};
native?.onMenu((a, arg) => actions[a]?.(arg));
native?.onBeforeClose(async () => (!dirty || !filePath ? true : native.confirm('Quit without saving ' + filePath.split(/[\\/]/).pop() + '? Grain keeps an autosave of the last project either way.')));

addEventListener('keydown', (e) => {
  const tag = e.target.tagName;
  if (tag === 'INPUT' && /^(text|number|search)$/.test(e.target.type) || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (document.querySelector('.ne-menu[style*="block"]')) return;
  const mod = e.ctrlKey || e.metaKey, k = e.key;
  if (k === 'Escape') { dlg('helpDlg', false); dlg('settingsDlg', false); color.editor.hideMenu(); return; }
  if (page === 'color' && (k === 'Tab')) { e.preventDefault(); color.editor.openMenuAtMouse(); return; }
  if (page === 'color' && (k === 'Delete' || k === 'Backspace') && color.graph.sel != null) { const nd = color.graph.byId(color.graph.sel); if (nd && nd.type !== 'source') color.editor.deleteNode(nd.id); return; }
  if (k === ' ') { e.preventDefault(); player.toggle(); }
  else if (k === 'ArrowLeft') { e.preventDefault(); player.pause(); player.seek(player.frame - (e.shiftKey ? Math.round(project.fps) : 1)); }
  else if (k === 'ArrowRight') { e.preventDefault(); player.pause(); player.seek(player.frame + (e.shiftKey ? Math.round(project.fps) : 1)); }
  else if (k === 'ArrowUp') { e.preventDefault(); transport('prev'); }
  else if (k === 'ArrowDown') { e.preventDefault(); transport('next'); }
  else if (k === 'Home') player.seek(0);
  else if (k === 'End') player.seek(T.duration(project) - 1);
  else if (k === 'k' && !mod) player.pause();
  else if (k === 'l' && !mod) player.play();
  else if (k === 'i' && !mod) transport('in');
  else if (k === 'o' && !mod) transport('out');
  else if (k === 'x' && e.altKey) { project.range = null; timeline.drawRuler(); commit(); }
  else if (page !== 'edit') return;
  else if (k === 'a' && !mod) timeline.setTool('select');
  else if (k === 'b' && !mod) timeline.setTool('blade');
  else if (k === 'n' && !mod) timeline.root.querySelector('[data-o=snap]').click();
  else if (k === 'r' && !mod) timeline.root.querySelector('[data-o=ripple]').click();
  else if ((k === 'Delete' || k === 'Backspace') && !mod) { e.preventDefault(); timeline.deleteSelected(e.shiftKey); }
  else if ((k === '=' || k === '+') && !mod) timeline.setZoom(Math.min(100, +timeline.zoomEl.value + 6));
  else if (k === '-' && !mod) timeline.setZoom(Math.max(0, +timeline.zoomEl.value - 6));
  else if (k === 'Z' && e.shiftKey && !mod) timeline.fit();
  else if (!native && mod && k.toLowerCase() === 'b') { e.preventDefault(); actions.split(); }
  else if (!native && mod && k.toLowerCase() === 't') { e.preventDefault(); actions.dissolve(); }
  else if (!native && mod && k.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? history.redo() : history.undo(); }
});

/* ---------- start ---------- */
(async () => {
  let saved = null;
  try { saved = localStorage.getItem(AUTOSAVE); } catch (e) { /* no storage */ }
  if (saved) {
    try {
      const d = JSON.parse(saved);
      if (native) await native.reopenMedia((d.media || []).flatMap((m) => [m.path, m.proxy].filter(Boolean)));
      loadData(d);
    } catch (e) { project = T.newProject(); }
  }
  setPage('edit');
  afterLoad();
  history.reset();
  updateTitle();
  requestAnimationFrame(() => timeline.fit());
})();
window.grain = { get project() { return project; }, player, timeline, color, comp, T, importMedia, setPage, addLUT, updateAllLUTs, commit, history };

/* ---------- control socket: lets scripts and Claude drive Grain (shared/automation) ---------- */
registerGrainAutomation({
  version: pkg.version, T, player, timeline, history, luts, commit, setPage, addLUT, timecode, api: window.grain,
  get project() { return project; },
  page: () => page,
  file: () => ({ path: filePath, dirty }),
  importMedia,
  edited() { player.dirty = true; timeline.render(); renderInspector(); commit(); },
  gradeChanged(c) {
    updateLUT(c); player.dirty = true;
    if (page === 'color' && color.clip?.id === c.id) color.setClip(c);
    renderStrip(); timeline.render(); commit();
  },
  setTimeline({ fps, width, height }) {
    if (fps != null) {
      const k = fps / project.fps;
      if (k !== 1) for (const c of project.clips) for (const key of ['start', 'in', 'dur', 'trans', 'fadeIn', 'fadeOut']) c[key] = Math.round(c[key] * k);
      if (k !== 1 && project.range) { project.range.in = Math.round(project.range.in * k); project.range.out = Math.round(project.range.out * k); }
      project.fps = fps;
    }
    if (width) project.width = evenize(width);
    if (height) project.height = evenize(height);
    fitScreen(); timeline.render(); renderInspector(); commit();
    return { fps: project.fps, width: project.width, height: project.height };
  },
  async exportLUTTo(c, path) {
    if (!c.grade) throw new Error(c.id + ' has no grade yet');
    const cube = toCube(bakeGrade(c.grade, luts, 33), 33, c.name || 'Grain grade');
    await native.writeFile(path, cube);
    return { path, bytes: cube.length };
  },
  renderTo: ({ path, codec = 'h264', quality = 'medium', height, range = 'all', audio = true }) => {
    if (codec === 'prores' && !/\.mov$/i.test(path)) throw new Error('ProRes renders need a .mov path');
    if (codec !== 'prores' && !/\.mp4$/i.test(path)) throw new Error('H.264 and H.265 renders need a .mp4 path');
    return renderMovie({ out: path, codec, quality: { high: 16, medium: 20, small: 26 }[quality], height, inout: range === 'inout', audio });
  },
  newProject: () => newProject(true),
  load(text, path) { loadData(JSON.parse(text)); filePath = path; dirty = false; afterLoad(); history.reset(); updateTitle(); timeline.fit(); },
  async save(path) {
    history.commit();
    const p = path || filePath;
    if (!p) throw new Error('This project has no file yet. Pass path.');
    await native.writeFile(p, JSON.stringify(fileData()));
    filePath = p; dirty = false; updateTitle();
    return p;
  },
});
