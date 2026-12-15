// The settings panel: shows the selected object's, material's or scene's settings, each with a key diamond.

import { TYPES, MATERIAL_PARAMS, SCENE_PARAMS, RENDER_PARAMS, visibleParam, isA } from '../types.js';
import { keyAt } from '../../../../shared/motion/keyframes.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (x) => (Math.abs(x) >= 1000 ? x.toFixed(0) : +(+x).toFixed(3));

export class Inspector {
  // app: { scene, frame(), sel(), edit(ent, k, v, {live}), toggleKey(ent, k), rename(ent, name), removeMaterial(id), applyMaterial(id), commit() }
  constructor(el, app) {
    this.el = el; this.app = app;
    el.addEventListener('input', (e) => this.onInput(e, true));
    el.addEventListener('change', (e) => this.onInput(e, false));
    el.addEventListener('click', (e) => {
      const kd = e.target.closest('.kd');
      if (kd) { this.app.toggleKey(this.target(), kd.dataset.k); return; }
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a) this.app.action(a, this.target());
    });
    el.addEventListener('contextmenu', (e) => {
      const kd = e.target.closest('.kd');
      if (!kd) return;
      e.preventDefault();
      this.app.clearKeys(this.target(), kd.dataset.k);
    });
  }

  // The entity being edited plus its param list.
  target() {
    const s = this.app.scene, sel = this.app.sel();
    if (sel.kind === 'scene') return { kind: 'scene', ent: { params: s.settings, keys: s.settingsKeys }, list: SCENE_PARAMS, render: { params: s.render, keys: {} } };
    const ent = s.byId(sel.id);
    if (!ent) return null;
    if (sel.kind === 'mat') return { kind: 'mat', ent, list: MATERIAL_PARAMS };
    return { kind: 'obj', ent, list: TYPES[ent.type].params, T: TYPES[ent.type] };
  }

  render() {
    const t = this.target(), s = this.app.scene;
    this.sig = null;
    if (!t) { this.el.innerHTML = '<p class="help" style="margin-top:14px">Select an object to edit it, or add one from the menus at the top. New generators wrap the selected object; new effectors link to the selected cloner; new fields link to the selected effector.</p>'; return; }
    const v = t.kind === 'scene' ? s.sceneValues(this.app.frame()) : s.values(t.ent, this.app.frame());
    let h = '';
    if (t.kind === 'scene') {
      h += '<h3>Scene</h3><p class="help">The look of the world and the size of rendered frames. The frame range and frame rate are on the timeline.</p>';
      h += this.rows(t.ent, t.list, v, true);
      h += '<h4>Render</h4>' + this.rows(t.render, RENDER_PARAMS, s.render, false);
      h += '<div class="btnrow"><button data-a="renderStill">Render this frame</button><button data-a="renderSeq">Render all frames</button></div>';
    } else if (t.kind === 'mat') {
      h += `<input class="nm" data-name value="${esc(t.ent.name)}" aria-label="Material name"><p class="help">Material. Drag its swatch onto an object, or pick it in an object's Material menu. Objects inside an object use its material unless they have their own.</p>`;
      h += this.rows(t.ent, t.list, v, true);
      h += '<div class="btnrow"><button data-a="applyMat">Apply to selected object</button><button data-a="delMat">Delete material</button></div>';
    } else {
      const T = t.T;
      h += `<input class="nm" data-name value="${esc(t.ent.name)}" aria-label="Object name"><p class="help">${esc(T.label)}${T.help ? ' · ' + esc(T.help) : ''}</p>`;
      const xf = t.list.filter((p) => ['pos', 'rot', 'scl'].includes(p.k)), rest = t.list.filter((p) => !['pos', 'rot', 'scl'].includes(p.k));
      if (rest.length) h += `<h4>${T.cat === 'effector' ? 'Effect' : 'Settings'}</h4>` + this.rows(t.ent, rest, v, true);
      if (xf.length) h += '<h4>Coordinates</h4>' + this.rows(t.ent, xf, v, true);
      h += `<div class="btnrow"><label class="chk" style="display:flex;gap:7px;align-items:center;font-size:13px"><input type="checkbox" data-vis ${t.ent.visible ? 'checked' : ''}> Visible</label></div>`;
    }
    this.el.innerHTML = h;
    this.sig = this.signature(t, v);
  }

  signature(t, v) { return t.kind + (t.ent.id || '') + JSON.stringify(t.list.filter((p) => p.show).map((p) => v[p.by || 'mode'])); }

  rows(ent, list, v, anim) {
    const s = this.app.scene, f = this.app.frame();
    return list.filter((p) => visibleParam(p, v)).map((p) => {
      const id = 'i_' + p.k, val = v[p.k], keys = ent.keys?.[p.k];
      const kd = anim && p.anim !== false && !['refs', 'ref', 'mat', 'text'].includes(p.t)
        ? `<button class="kd ${keys?.length ? 'anim' : ''} ${keyAt(keys, f) ? 'here' : ''}" data-k="${p.k}" title="Key on this frame (right-click: remove all keys)" aria-label="Key ${esc(p.label)}"></button>` : '<span></span>';
      let c;
      if (p.t === 'float' || p.t === 'int') {
        const st = p.t === 'int' ? 1 : p.step || (p.max - p.min) / 200;
        c = `<div class="row"><input type="range" data-k="${p.k}" min="${p.min}" max="${p.max}" step="${st}" value="${val}" aria-label="${esc(p.label)} slider"><input type="number" id="${id}" data-k="${p.k}" step="${p.t === 'int' ? 1 : 'any'}" value="${fmt(val)}"></div>`;
      } else if (p.t === 'vec3') c = `<div class="row">${[0, 1, 2].map((i) => `<input type="number" step="${p.step || 'any'}" data-k="${p.k}" data-c="${i}" value="${fmt(val[i])}" aria-label="${esc(p.label)} ${'XYZ'[i]}" title="${'XYZ'[i]}">`).join('')}</div>`;
      else if (p.t === 'bool') return `<div class="prm">${kd}<label class="chk"><input type="checkbox" data-k="${p.k}" ${val ? 'checked' : ''}> ${esc(p.label)}</label></div>`;
      else if (p.t === 'color') c = `<input type="color" id="${id}" data-k="${p.k}" value="${esc(val)}">`;
      else if (p.t === 'text') c = `<input type="text" id="${id}" data-k="${p.k}" value="${esc(val)}">`;
      else if (p.t === 'menu') c = `<select id="${id}" data-k="${p.k}">${p.opts.map(([o, l]) => `<option value="${o}" ${o === val ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
      else if (p.t === 'mat') c = `<select id="${id}" data-k="${p.k}"><option value="">${ent.parent ? 'Same as parent' : 'Default grey'}</option>${s.materials.map((m) => `<option value="${m.id}" ${m.id === val ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>`;
      else if (p.t === 'ref') {
        const opts = s.objects.filter((o) => o.id !== ent.id && isA(TYPES[o.type], p.of));
        c = `<select id="${id}" data-k="${p.k}"><option value="">None</option>${opts.map((o) => `<option value="${o.id}" ${o.id === val ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select>`;
      } else if (p.t === 'refs') {
        const opts = s.objects.filter((o) => TYPES[o.type].cat === p.of), on = val || [];
        // ticked ones first, in their order, then the rest
        const ordered = [...on.map((id) => opts.find((o) => o.id === id)).filter(Boolean), ...opts.filter((o) => !on.includes(o.id))];
        c = `<div class="refs">${ordered.length ? ordered.map((o) => `<label><input type="checkbox" data-k="${p.k}" data-ref="${o.id}" ${on.includes(o.id) ? 'checked' : ''}> ${esc(o.name)}</label>`).join('') : `<span class="none">No ${p.of === 'field' ? 'fields' : 'effectors'} in the scene yet. Add one from the menu at the top.</span>`}</div>`;
      }
      return `<div class="prm">${kd}<label for="${id}">${esc(p.label)}</label><div class="ctl">${c}</div></div>`;
    }).join('');
  }

  // Updates shown values on a new frame without rebuilding (keeps focus while scrubbing).
  refresh() {
    const t = this.target();
    if (!t) return this.render();
    const s = this.app.scene, f = this.app.frame(), v = t.kind === 'scene' ? s.sceneValues(f) : s.values(t.ent, f);
    if (this.signature(t, v) !== this.sig) return this.render();
    for (const el of this.el.querySelectorAll('[data-k]')) {
      if (el === document.activeElement || el.classList.contains('kd')) continue;
      const p = t.list.find((q) => q.k === el.dataset.k);
      if (!p || p.t === 'refs') continue;
      const val = v[p.k];
      if (p.t === 'vec3') el.value = fmt(val[+el.dataset.c]);
      else if (p.t === 'bool') el.checked = !!val;
      else if (el.type === 'number') el.value = fmt(val);
      else el.value = val;
    }
    for (const kd of this.el.querySelectorAll('.kd')) {
      const keys = t.ent.keys?.[kd.dataset.k];
      kd.classList.toggle('anim', !!keys?.length);
      kd.classList.toggle('here', !!keyAt(keys, f));
    }
  }

  onInput(e, live) {
    const el = e.target, t = this.target();
    if (!t) return;
    if (el.dataset.name !== undefined) { if (!live) this.app.rename(t.ent, el.value.trim()); return; }
    if (el.dataset.vis !== undefined) { t.ent.visible = el.checked; this.app.changed(true); return; }
    const k = el.dataset.k;
    if (!k) return;
    const isRender = t.kind === 'scene' && RENDER_PARAMS.some((p) => p.k === k);
    const ent = isRender ? t.render : t.ent, list = isRender ? RENDER_PARAMS : t.list, p = list.find((q) => q.k === k);
    if (!p) return;
    const cur = isRender ? ent.params[k] : t.kind === 'scene' ? this.app.scene.sceneValues(this.app.frame())[k] : this.app.scene.value(ent, k, this.app.frame());
    let v;
    if (p.t === 'float' || p.t === 'int') {
      v = parseFloat(el.value);
      if (!isFinite(v)) return;
      if (p.t === 'int') v = Math.round(v);
      for (const o of this.el.querySelectorAll(`[data-k="${k}"]:not(.kd)`)) if (o !== el) o.value = o.type === 'number' ? fmt(v) : v;
    } else if (p.t === 'vec3') {
      let x = parseFloat(el.value);
      if (!isFinite(x)) return;
      if (p.int) x = Math.max(p.min ?? 1, Math.round(x));
      v = cur.slice(); v[+el.dataset.c] = x;
    } else if (p.t === 'bool') v = el.checked;
    else if (p.t === 'refs') { const on = (cur || []).filter((id) => id !== el.dataset.ref); if (el.checked) on.push(el.dataset.ref); v = on; }
    else v = el.value;
    if (p.t === 'text' && live) { this.app.edit(ent, k, v, { live: true, noKey: true }); return; }
    if (live && !['float', 'int', 'vec3', 'color'].includes(p.t)) return; // menus and boxes apply on change
    this.app.edit(ent, k, v, { live, isRender, structural: ['menu', 'refs', 'ref', 'mat', 'bool'].includes(p.t) || (p.show && false) });
  }
}
