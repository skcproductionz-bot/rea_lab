// The object list: an indented tree. Drag a row onto another to put it inside; onto its top or bottom edge to reorder.
// Drop a material swatch on a row to apply it.

import { TYPES, CATEGORIES } from '../types.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const COLOR = Object.fromEntries(CATEGORIES.map(([k, , c]) => [k, c]));

export class Tree {
  // app: { scene, sel(), select(kind, id), move(id, parent, before), applyMaterial(matId, objId), toggleVisible(id), rename(ent, name) }
  constructor(el, app) {
    this.el = el; this.app = app; this.drag = null;
    el.addEventListener('click', (e) => {
      const li = e.target.closest('li[data-id]');
      if (!li) return;
      if (e.target.closest('.eye')) { this.app.toggleVisible(li.dataset.id); return; }
      this.app.select('obj', li.dataset.id);
    });
    el.addEventListener('dblclick', (e) => {
      const li = e.target.closest('li[data-id]'), sp = li?.querySelector('span');
      if (!sp) return;
      const ent = this.app.scene.obj(li.dataset.id), inp = document.createElement('input');
      inp.value = ent.name; inp.className = 'nm'; inp.style.cssText = 'flex:1;margin:0;font:inherit;background:var(--bg);border:1px solid var(--acc);border-radius:4px;padding:1px 4px';
      sp.replaceWith(inp); inp.focus(); inp.select();
      const done = (ok) => { if (ok) this.app.rename(ent, inp.value.trim()); this.render(); };
      inp.onkeydown = (k) => { if (k.key === 'Enter') done(true); if (k.key === 'Escape') done(false); k.stopPropagation(); };
      inp.onblur = () => done(true);
    });
    el.addEventListener('dragstart', (e) => {
      const li = e.target.closest('li[data-id]');
      if (!li) return;
      this.drag = li.dataset.id;
      e.dataTransfer.setData('text/x-strobe-obj', li.dataset.id);
      e.dataTransfer.effectAllowed = 'move';
    });
    el.addEventListener('dragend', () => { this.drag = null; this.clearMarks(); });
    el.addEventListener('dragover', (e) => {
      const li = e.target.closest('li[data-id]'), isMat = e.dataTransfer.types.includes('text/x-strobe-mat');
      if (!this.drag && !isMat) return;
      e.preventDefault();
      this.clearMarks();
      if (!li) return;
      if (isMat) { li.classList.add('drop-in'); return; }
      li.classList.add('drop-' + this.zone(e, li));
    });
    el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) this.clearMarks(); });
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      const li = e.target.closest('li[data-id]'), mat = e.dataTransfer.getData('text/x-strobe-mat');
      this.clearMarks();
      if (mat) { if (li) this.app.applyMaterial(mat, li.dataset.id); return; }
      const id = this.drag;
      this.drag = null;
      if (!id) return;
      if (!li) { this.app.move(id, null, null); return; }
      const target = this.app.scene.obj(li.dataset.id), z = this.zone(e, li);
      if (target.id === id) return;
      if (z === 'in') this.app.move(id, target.id, null);
      else if (z === 'before') this.app.move(id, target.parent ?? null, target.id);
      else {
        // after: before the next row that is not inside the target
        const all = this.app.scene.objects, i = all.indexOf(target);
        let next = null;
        for (let j = i + 1; j < all.length; j++) if (!this.app.scene.isDescendant(all[j].id, target.id) && all[j].id !== id) { next = all[j]; break; }
        this.app.move(id, target.parent ?? null, next && next.parent === target.parent ? next.id : null);
      }
    });
  }

  zone(e, li) {
    const r = li.getBoundingClientRect(), y = (e.clientY - r.top) / r.height;
    return y < 0.28 ? 'before' : y > 0.72 ? 'after' : 'in';
  }
  clearMarks() { for (const l of this.el.querySelectorAll('.drop-in,.drop-before,.drop-after')) l.classList.remove('drop-in', 'drop-before', 'drop-after'); }

  render() {
    const s = this.app.scene, sel = this.app.sel();
    if (!s.objects.length) { this.el.innerHTML = '<li class="empty">The scene is empty. Add a shape from the menus at the top, or open an example.</li>'; return; }
    // tree order: walk from the roots so children always follow their parent
    const rows = [], walk = (o, d) => { rows.push([o, d]); for (const c of s.children(o.id)) walk(c, d + 1); };
    for (const r of s.roots()) walk(r, 0);
    this.el.innerHTML = rows.map(([o, d]) => {
      const T = TYPES[o.type], linked = this.linkNote(o);
      return `<li role="treeitem" data-id="${o.id}" draggable="true" class="${sel.kind === 'obj' && sel.id === o.id ? 'sel' : ''} ${o.visible ? '' : 'off'}" style="padding-left:${6 + d * 16}px" aria-level="${d + 1}"><i style="background:${COLOR[T.cat]}"></i><span>${esc(o.name)}</span>${linked}<button class="eye" title="${o.visible ? 'Hide' : 'Show'}" aria-label="${o.visible ? 'Hide' : 'Show'} ${esc(o.name)}">${o.visible ? 'on' : 'off'}</button></li>`;
    }).join('');
  }

  linkNote(o) {
    const n = (o.params.effectors?.length || 0) + (o.params.fields?.length || 0);
    if (Object.keys(o.keys || {}).length) return '<small title="Animated">◆</small>';
    return n ? `<small title="Linked effectors or fields">${n}↗</small>` : '';
  }
}
