// The timeline panel: ruler, track heads, clips, playhead, and the mouse work of editing
// (select, move, trim, ripple, blade, snapping, dropping media from the pool).

import * as T from '../../../shared/timeline/timeline.js';

const HEAD = 132;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const timecode = (f, fps) => {
  const r = Math.round(fps), fr = Math.floor(f) % r, s = Math.floor(f / r);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60, fr].map((v) => String(v).padStart(2, '0')).join(':');
};

export class TimelineUI {
  constructor(root, { project, player, media, onEdit, onSelect, onOpenColor, toast }) {
    Object.assign(this, { root, project, player, media, onEdit, onSelect, onOpenColor, toast });
    this.ppf = 3; this.tool = 'select'; this.snapOn = true; this.ripple = false; this.sel = new Set();
    root.innerHTML = `
      <div class="tl-bar">
        <div class="seg"><button data-t="select" class="on" title="Select and trim (A)">Select</button><button data-t="blade" title="Blade: click a clip to cut it (B)">Blade</button></div>
        <button data-o="snap" class="on" title="Snap to cuts and the playhead (N)">Snap</button>
        <button data-o="ripple" title="Trims and deletes close the gap (R)">Ripple</button>
        <button data-a="split" title="Cut at the playhead (Cmd+B)">Cut</button>
        <button data-a="dissolve" title="Dissolve into the selected clip (Cmd+T)">Dissolve</button>
        <span class="sp"></span>
        <span class="tc" aria-live="off"></span>
        <label class="zoom">Zoom <input type="range" min="0" max="100" value="40" aria-label="Timeline zoom"></label>
        <button data-a="fit" title="Fit the timeline (Shift+Z)">Fit</button>
      </div>
      <div class="tl-scroll"><div class="tl-inner">
        <div class="tl-rrow"><div class="tl-corner"><button data-a="addv" title="Add a video track">+ V</button><button data-a="adda" title="Add an audio track">+ A</button></div><canvas class="tl-ruler"></canvas></div>
        <div class="tl-rows"></div>
        <div class="tl-ph"><i></i></div>
        <div class="tl-snapline"></div>
      </div></div>`;
    this.scroll = root.querySelector('.tl-scroll');
    this.inner = root.querySelector('.tl-inner');
    this.rows = root.querySelector('.tl-rows');
    this.ruler = root.querySelector('.tl-ruler');
    this.ph = root.querySelector('.tl-ph');
    this.snapline = root.querySelector('.tl-snapline');
    this.tc = root.querySelector('.tc');
    this.zoomEl = root.querySelector('.zoom input');
    this.bind();
  }

  get p() { return this.project(); }
  xOf(f) { return HEAD + f * this.ppf; }
  fOf(clientX) { const r = this.inner.getBoundingClientRect(); return Math.max(0, Math.round((clientX - r.left - HEAD) / this.ppf)); }
  setZoom(v) { this.zoomEl.value = v; this.ppf = 0.05 * Math.pow(2, v / 10); this.render(); }
  fit() {
    const d = Math.max(T.duration(this.p), this.p.fps * 10), w = this.scroll.clientWidth - HEAD - 30;
    this.setZoom(Math.max(0, Math.min(100, 10 * Math.log2(w / d / 0.05))));
    this.scroll.scrollLeft = 0;
  }

  selected() { return this.p.clips.filter((c) => this.sel.has(c.id)); }
  select(ids, add = false) { if (!add) this.sel.clear(); for (const id of ids) this.sel.add(id); this.render(); this.onSelect(); }

  visibleTracks() { const v = this.p.tracks.filter((t) => t.kind === 'video').reverse(), a = this.p.tracks.filter((t) => t.kind === 'audio'); return [...v, ...a]; }

  render() {
    const p = this.p, fps = p.fps, dur = T.duration(p);
    this.inner.style.width = this.xOf(Math.max(dur + fps * 20, (this.scroll.clientWidth - HEAD) / this.ppf)) + 'px';
    this.p.clips = this.p.clips.filter((c) => T.trackOf(p, c.track));
    let html = '';
    for (const t of this.visibleTracks()) {
      const clips = T.onTrack(p, t.id);
      html += `<div class="tl-row ${t.kind}" data-track="${t.id}"><div class="tl-head"><b>${t.id}</b><button class="mt ${t.mute ? 'on' : ''}" data-mute="${t.id}" title="${t.kind === 'video' ? 'Hide this track' : 'Mute this track'}" aria-pressed="${t.mute}">${t.kind === 'video' ? 'Hide' : 'Mute'}</button></div><div class="tl-lane">`;
      for (const c of clips) {
        const m = T.mediaOf(p, c), w = Math.max(2, c.dur * this.ppf), th = m && this.media.thumb(m.id);
        html += `<div class="clip ${t.kind}${this.sel.has(c.id) ? ' sel' : ''}${m ? '' : ' missing'}" data-id="${c.id}" style="left:${c.start * this.ppf}px;width:${w}px">`
          + (t.kind === 'video' && th ? `<div class="th" style="background-image:url(${th})"></div>` : '')
          + (t.kind === 'audio' ? `<canvas class="wf" data-id="${c.id}"></canvas>` : '')
          + (c.trans > 0 ? `<div class="tr" style="width:${c.trans * this.ppf}px" title="Dissolve ${(c.trans / fps).toFixed(2)} s"></div>` : '')
          + (c.fadeIn > 0 ? `<div class="fi" style="width:${c.fadeIn * this.ppf}px"></div>` : '')
          + (c.fadeOut > 0 ? `<div class="fo" style="width:${c.fadeOut * this.ppf}px"></div>` : '')
          + `<span class="nm">${c.grade ? '<i class="gr" title="Graded"></i>' : ''}${c.link ? '' : ''}${esc(c.name || m?.name || 'Missing media')}</span><div class="h l"></div><div class="h r"></div></div>`;
      }
      html += '</div></div>';
    }
    this.rows.innerHTML = html;
    for (const cv of this.rows.querySelectorAll('canvas.wf')) this.drawWave(cv);
    this.drawRuler();
    this.updatePlayhead(this.player.frame);
  }

  drawWave(cv) {
    const c = this.p.clips.find((x) => x.id === cv.dataset.id), m = c && T.mediaOf(this.p, c), pk = m && this.media.peaks(m.id);
    const w = Math.min(4000, Math.max(1, Math.round(c.dur * this.ppf))), h = 40;
    cv.width = w; cv.height = h;
    if (!pk) return;
    const g = cv.getContext('2d'), fps = this.p.fps;
    g.fillStyle = '#7ee0b1';
    const scale = (c.dur * this.ppf) / w;
    for (let x = 0; x < w; x++) {
      const f0 = c.in + (x * scale) / this.ppf, f1 = c.in + ((x + 1) * scale) / this.ppf;
      let mx = 0;
      for (let i = Math.floor((f0 / fps) * 100), e = Math.max(i + 1, Math.floor((f1 / fps) * 100)); i < e && i < pk.length; i++) if (pk[i] > mx) mx = pk[i];
      const v = (mx / 255) * (h / 2 - 1) * c.volume;
      g.fillRect(x, h / 2 - v, 1, Math.max(1, v * 2));
    }
  }

  drawRuler() {
    const cv = this.ruler, w = this.scroll.clientWidth - HEAD, dpr = devicePixelRatio || 1;
    cv.style.width = w + 'px'; cv.width = Math.max(1, w * dpr); cv.height = 26 * dpr;
    const g = cv.getContext('2d'), fps = this.p.fps, x0 = this.scroll.scrollLeft;
    g.scale(dpr, dpr); g.clearRect(0, 0, w, 26);
    g.fillStyle = '#7d8790'; g.strokeStyle = '#3a4047'; g.font = '10.5px ui-monospace, Menlo, monospace';
    const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 3000].map((s) => (s <= 1 ? 1 : s)), sec = fps * this.ppf;
    let major = steps.find((s) => s * sec >= 90) || 3000;
    const minorF = this.ppf * fps >= 60 ? 1 : Math.max(1, Math.round((major * fps) / 5));
    const startF = Math.floor(x0 / this.ppf / minorF) * minorF;
    g.beginPath();
    for (let f = startF; (f * this.ppf) - x0 < w; f += minorF) {
      const x = Math.round(f * this.ppf - x0) + 0.5, isMajor = f % Math.round(major * fps) === 0;
      g.moveTo(x, isMajor ? 10 : 19); g.lineTo(x, 26);
      if (isMajor) g.fillText(timecode(f, fps), x + 4, 11);
    }
    g.stroke();
    const r = this.p.range;
    if (r) { g.fillStyle = '#ff9f4340'; g.fillRect(r.in * this.ppf - x0, 18, (r.out - r.in) * this.ppf, 8); }
  }

  updatePlayhead(f) {
    this.ph.style.left = this.xOf(f) + 'px';
    this.tc.textContent = timecode(f, this.p.fps);
    if (this.player.playing) {
      const x = this.xOf(f) - this.scroll.scrollLeft;
      if (x > this.scroll.clientWidth - 40 || x < HEAD) this.scroll.scrollLeft = this.xOf(f) - HEAD - 40;
    }
  }

  snapFrames(exclude) {
    const pts = new Set([0, this.player.frame]);
    for (const c of this.p.clips) if (!exclude.has(c.id)) { pts.add(c.start); pts.add(T.endOf(c)); }
    if (this.p.range) { pts.add(this.p.range.in); pts.add(this.p.range.out); }
    return [...pts];
  }
  // Snaps any of the given frames to the nearest edit point; returns the correction to apply.
  snapDelta(frames, exclude) {
    if (!this.snapOn) return 0;
    const tol = 8 / this.ppf, pts = this.snapFrames(exclude);
    let best = 0, bd = tol, at = null;
    for (const f of frames) for (const q of pts) { const d = q - f; if (Math.abs(d) < bd) { bd = Math.abs(d); best = d; at = q; } }
    this.showSnap(at);
    return best;
  }
  showSnap(f) { this.snapline.style.display = f == null ? 'none' : 'block'; if (f != null) this.snapline.style.left = this.xOf(f) + 'px'; }

  rowTrack(clientY) {
    for (const r of this.rows.children) { const b = r.getBoundingClientRect(); if (clientY >= b.top && clientY < b.bottom) return r.dataset.track; }
    return null;
  }

  bind() {
    const bar = this.root.querySelector('.tl-bar');
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.t) this.setTool(b.dataset.t);
      if (b.dataset.o === 'snap') { this.snapOn = !this.snapOn; b.classList.toggle('on', this.snapOn); }
      if (b.dataset.o === 'ripple') { this.ripple = !this.ripple; b.classList.toggle('on', this.ripple); }
      if (b.dataset.a) this.action(b.dataset.a);
    });
    this.zoomEl.oninput = () => {
      const keep = (this.scroll.scrollLeft + this.scroll.clientWidth / 2 - HEAD) / this.ppf;
      this.setZoom(+this.zoomEl.value);
      this.scroll.scrollLeft = keep * this.ppf - this.scroll.clientWidth / 2 + HEAD;
    };
    this.root.querySelector('.tl-corner').addEventListener('click', (e) => { const a = e.target.dataset.a; if (a) this.action(a); });
    this.scroll.addEventListener('scroll', () => this.drawRuler());
    this.scroll.addEventListener('wheel', (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const f = this.fOf(e.clientX), x = e.clientX - this.scroll.getBoundingClientRect().left;
      this.setZoom(Math.max(0, Math.min(100, +this.zoomEl.value - e.deltaY * 0.08)));
      this.scroll.scrollLeft = f * this.ppf + HEAD - x;
    }, { passive: false });
    new ResizeObserver(() => this.drawRuler()).observe(this.scroll);

    this.scroll.addEventListener('pointerdown', (e) => this.down(e));
    this.scroll.addEventListener('pointermove', (e) => this.moveDrag(e));
    this.scroll.addEventListener('pointerup', (e) => this.up(e));
    this.scroll.addEventListener('dblclick', (e) => { const c = e.target.closest('.clip.video'); if (c) this.onOpenColor(c.dataset.id); });
    this.rows.addEventListener('click', (e) => {
      const b = e.target.closest('[data-mute]');
      if (!b) return;
      const t = T.trackOf(this.p, b.dataset.mute); t.mute = !t.mute; this.render(); this.onEdit();
    });
    // Media dragged in from the pool.
    this.scroll.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/grain-media')) { e.preventDefault(); this.showSnap(this.fOf(e.clientX)); } });
    this.scroll.addEventListener('dragleave', () => this.showSnap(null));
    this.scroll.addEventListener('drop', (e) => {
      const id = e.dataTransfer.getData('text/grain-media');
      this.showSnap(null);
      if (!id) return;
      e.preventDefault();
      const m = this.p.media.find((x) => x.id === id);
      if (!m) return;
      let f = this.fOf(e.clientX);
      if (this.snapOn) f += this.snapDelta([f], new Set());
      this.showSnap(null);
      const tid = this.rowTrack(e.clientY) || (m.kind === 'audio' ? 'A1' : 'V1'), tk = T.trackOf(this.p, tid);
      const idx = tid.slice(1);
      const vTrack = tk.kind === 'video' ? tid : 'V1';
      const aTrack = tk.kind === 'audio' ? tid : T.trackOf(this.p, 'A' + idx) ? 'A' + idx : 'A1';
      const made = T.placeMedia(this.p, m, f, vTrack, aTrack);
      this.select(made.map((c) => c.id));
      this.onEdit();
    });
  }

  setTool(t) { this.tool = t; for (const b of this.root.querySelectorAll('[data-t]')) b.classList.toggle('on', b.dataset.t === t); this.scroll.classList.toggle('blade', t === 'blade'); }

  action(a) {
    const p = this.p;
    if (a === 'split') { const made = T.splitAt(p, this.player.frame, this.sel.size ? [...new Set(this.selected().map((c) => c.track))] : null); if (!made.length) this.toast('Put the playhead over a clip to cut it'); this.render(); this.onEdit(); }
    if (a === 'dissolve') {
      const v = this.selected().filter((c) => T.trackOf(p, c.track).kind === 'video');
      if (!v.length) return this.toast('Select a video clip to dissolve into');
      for (const c of v) c.trans = c.trans ? 0 : Math.min(c.dur, Math.round(p.fps));
      this.render(); this.onEdit();
    }
    if (a === 'fit') this.fit();
    if (a === 'addv' || a === 'adda') { T.addTrack(p, a === 'addv' ? 'video' : 'audio'); this.render(); this.onEdit(); }
  }

  deleteSelected(ripple) {
    const cl = this.selected();
    if (!cl.length) return;
    T.remove(this.p, cl, ripple || this.ripple);
    this.sel.clear(); this.render(); this.onSelect(); this.onEdit();
  }

  down(e) {
    if (e.button !== 0) return;
    const ruler = e.target.closest('.tl-rrow');
    if (ruler && !e.target.closest('.tl-corner')) { this.drag = { kind: 'scrub' }; this.player.seek(this.fOf(e.clientX)); this.scroll.setPointerCapture(e.pointerId); return; }
    const el = e.target.closest('.clip');
    if (!el) { if (e.target.closest('.tl-lane')) { this.select([]); this.player.seek(this.fOf(e.clientX)); this.drag = { kind: 'scrub' }; this.scroll.setPointerCapture(e.pointerId); } return; }
    const c = this.p.clips.find((x) => x.id === el.dataset.id);
    if (this.tool === 'blade') {
      let f = this.fOf(e.clientX);
      if (this.snapOn && Math.abs(f - this.player.frame) * this.ppf < 8) f = this.player.frame;
      T.split(this.p, c, f); this.render(); this.onEdit(); return;
    }
    const group = e.altKey ? [c] : T.linked(this.p, c);
    if (e.shiftKey || e.metaKey) { const on = this.sel.has(c.id); for (const x of group) on ? this.sel.delete(x.id) : this.sel.add(x.id); this.render(); this.onSelect(); return; }
    if (!this.sel.has(c.id)) this.select(group.map((x) => x.id)); else this.onSelect();
    const r = el.getBoundingClientRect(), edge = e.clientX - r.left < 7 ? 'start' : r.right - e.clientX < 7 ? 'end' : null;
    this.drag = { kind: edge ? 'trim' : 'move', edge, id: c.id, x0: e.clientX, f0: this.fOf(e.clientX), track0: c.track, orig: JSON.stringify(this.p.clips), moved: false };
    this.scroll.setPointerCapture(e.pointerId);
  }

  moveDrag(e) {
    const d = this.drag;
    if (!d) {
      const el = e.target.closest('.clip');
      if (el && this.tool === 'select') { const r = el.getBoundingClientRect(); el.style.cursor = e.clientX - r.left < 7 || r.right - e.clientX < 7 ? 'ew-resize' : 'grab'; }
      return;
    }
    if (d.kind === 'scrub') { this.player.seek(this.fOf(e.clientX)); return; }
    if (!d.moved && Math.abs(e.clientX - d.x0) < 3 && d.kind !== 'trim') return;
    d.moved = true;
    const p = this.p;
    p.clips = JSON.parse(d.orig);
    const df = this.fOf(e.clientX) - d.f0;
    if (d.kind === 'move') {
      const clips = this.selected(), ids = new Set(clips.map((c) => c.id));
      const edges = clips.flatMap((c) => [c.start + df, T.endOf(c) + df]);
      const dt = df + this.snapDelta(edges, ids);
      // Changing track: the grabbed clip's kind moves by whole tracks; the linked partner stays put.
      const map = {}, grabbed = clips.find((c) => c.id === d.id), over = this.rowTrack(e.clientY);
      if (over && grabbed && T.trackOf(p, over).kind === T.trackOf(p, grabbed.track).kind && over !== grabbed.track) {
        const kind = T.trackOf(p, over).kind, list = p.tracks.filter((t) => t.kind === kind).map((t) => t.id);
        const shift = list.indexOf(over) - list.indexOf(grabbed.track);
        for (const c of clips) if (T.trackOf(p, c.track).kind === kind) { const i = list.indexOf(c.track) + shift; if (i >= 0 && i < list.length) map[c.track] = list[i]; }
      }
      T.move(p, clips, dt, map);
    } else {
      const c = p.clips.find((x) => x.id === d.id), edgeF = d.edge === 'start' ? c.start + df : T.endOf(c) + df;
      const corr = this.snapDelta([edgeF], new Set([c.id]));
      const real = T.trim(p, c, d.edge, df + corr, this.ripple);
      for (const o of T.linked(p, c)) if (o !== c && !this.ripple) T.trim(p, o, d.edge, real, false);
      else if (o !== c && this.ripple) T.trim(p, o, d.edge, real, true);
    }
    this.render();
  }

  up() {
    const d = this.drag;
    this.drag = null; this.showSnap(null);
    if (d && d.moved && d.kind !== 'scrub') this.onEdit();
  }
}
