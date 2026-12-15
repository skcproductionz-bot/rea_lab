// Builds the settings panel for the selected node from its type's param list.
// Calls onEdit(node, key, value, {code}) when a value changes.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export class ParamPanel {
  constructor(titleEl, bodyEl, graph, { onEdit, onRename, onDelete, onDisplay, codeHint = '' }) {
    Object.assign(this, { titleEl, bodyEl, graph, onEdit, onRename, onDelete, onDisplay, codeHint });
    bodyEl.addEventListener('input', (e) => this.handle(e));
    bodyEl.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && e.target.tagName === 'TEXTAREA') {
        e.preventDefault();
        const t = e.target;
        t.setRangeText('  ', t.selectionStart, t.selectionEnd, 'end');
        t.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
  }

  render() {
    const g = this.graph, nd = g.byId(g.sel);
    if (!nd) {
      this.titleEl.innerHTML = '<h2>Select a node</h2><p>Click a node to edit its settings. Press Tab over the network to add one.</p>';
      this.bodyEl.innerHTML = '';
      return;
    }
    const T = g.types[nd.type];
    this.titleEl.innerHTML = `<input class="pp-name" aria-label="Node name"><p>${esc(T.label)} · ${esc(T.help || '')}</p>`;
    const nn = this.titleEl.querySelector('.pp-name');
    nn.value = nd.name;
    nn.onchange = () => {
      const v = nn.value.trim().replace(/\s+/g, '_');
      if (v && !g.nodes.some((o) => o !== nd && o.name === v)) { nd.name = v; this.onRename(nd); } else nn.value = nd.name;
    };
    this.bodyEl.innerHTML = T.params.map((q) => {
      const id = 'pp_' + q.k, v = nd.params[q.k];
      if (q.t === 'float' || q.t === 'int') {
        const st = q.t === 'int' ? 1 : q.step || (q.max - q.min) / 200;
        return `<div class="prm"><label for="${id}">${esc(q.label)}</label><div class="row"><input type="range" data-k="${q.k}" min="${q.min}" max="${q.max}" step="${st}" value="${v}" aria-label="${esc(q.label)} slider"><input type="number" id="${id}" data-k="${q.k}" step="${q.t === 'int' ? 1 : 'any'}" value="${v}"></div></div>`;
      }
      if (q.t === 'vec3') return `<div class="prm"><label>${esc(q.label)}</label><div class="row">${[0, 1, 2].map((c) => `<input type="number" step="any" data-k="${q.k}" data-c="${c}" value="${v[c]}" aria-label="${esc(q.label)} ${'XYZ'[c]}">`).join('')}</div></div>`;
      if (q.t === 'bool') return `<div class="prm"><label class="chk"><input type="checkbox" data-k="${q.k}" ${v ? 'checked' : ''}>${esc(q.label)}</label></div>`;
      if (q.t === 'menu') return `<div class="prm"><label for="${id}">${esc(q.label)}</label><select id="${id}" data-k="${q.k}">${q.opts.map(([o, l]) => `<option value="${o}" ${o === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
      if (q.t === 'color') return `<div class="prm"><label for="${id}">${esc(q.label)}</label><input type="color" id="${id}" data-k="${q.k}" value="${esc(v)}"></div>`;
      if (q.t === 'text') return `<div class="prm"><label for="${id}">${esc(q.label)}</label><input type="text" id="${id}" data-k="${q.k}" value="${esc(v)}"></div>`;
      if (q.t === 'code') return `<div class="prm"><label for="${id}">${esc(q.label)} (applies as you type)</label><textarea id="${id}" data-k="${q.k}" spellcheck="false">${esc(v)}</textarea>${this.codeHint ? `<div class="hint">${this.codeHint}</div>` : ''}</div>`;
      return '';
    }).join('')
      + (T.ins ? `<div class="hint">Inputs: ${nd.inputs.map((id, i) => esc(T.inNames?.[i] || 'input ' + (i + 1)) + ' ← ' + (id != null && g.byId(id) ? esc(g.byId(id).name) : 'nothing')).join(', ')}</div>` : '')
      + '<p class="pp-actions"><button data-a="del">Delete node</button> <button data-a="disp">Show in viewport</button></p>';
    this.bodyEl.querySelector('[data-a=del]').onclick = () => this.onDelete(nd);
    this.bodyEl.querySelector('[data-a=disp]').onclick = () => this.onDisplay(nd);
  }

  handle(e) {
    const el = e.target, k = el.dataset.k, nd = this.graph.byId(this.graph.sel);
    if (!k || !nd) return;
    const q = this.graph.types[nd.type].params.find((p) => p.k === k);
    let v;
    if (q.t === 'float' || q.t === 'int') {
      v = parseFloat(el.value);
      if (!isFinite(v)) return;
      if (q.t === 'int') v = Math.round(v);
      for (const o of this.bodyEl.querySelectorAll(`[data-k="${k}"]`)) if (o !== el) o.value = v;
    } else if (q.t === 'vec3') {
      const x = parseFloat(el.value);
      if (!isFinite(x)) return;
      v = nd.params[k].slice(); v[+el.dataset.c] = x;
    } else if (q.t === 'bool') v = el.checked;
    else v = el.value;
    this.onEdit(nd, k, v, { code: q.t === 'code' });
  }
}
