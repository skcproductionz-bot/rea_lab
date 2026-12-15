import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Graph, History } from '../core/graph.js';
import { NODE_TYPES } from '../nodes/geometry-nodes.js';
import { runScript } from '../core/script.js';
import * as G from '../core/geometry.js';
import { toOBJ, toSTL, zip } from '../io/export.js';

const defaults = (t) => Object.fromEntries(NODE_TYPES[t].params.map((q) => [q.k, q.def]));

test('generated shapes face outwards', () => {
  for (const t of ['box', 'sphere', 'torus', 'tube', 'grid']) {
    const g = NODE_TYPES[t].cook([], defaults(t), { time: 0, frame: 1 }), P = g.attrs.P.data;
    let out = 0;
    for (const pr of g.prims) {
      const [a, b, c] = pr, u = [0, 1, 2].map((i) => P[b * 3 + i] - P[a * 3 + i]), v = [0, 1, 2].map((i) => P[c * 3 + i] - P[a * 3 + i]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      let ctr = [0, 0, 0];
      for (const i of pr) for (let j = 0; j < 3; j++) ctr[j] += P[i * 3 + j] / pr.length;
      if (t === 'torus') { const r = Math.hypot(ctr[0], ctr[2]); ctr = [ctr[0] - ctr[0] / r, ctr[1], ctr[2] - ctr[2] / r]; }
      if (t === 'grid') ctr = [0, 1, 0];
      if (n[0] * ctr[0] + n[1] * ctr[1] + n[2] * ctr[2] > 0) out++;
    }
    assert.equal(out, g.prims.length, t + ' has inward-facing polygons');
  }
});

test('box points are welded', () => {
  const g = G.box([1, 1, 1], 2);
  assert.equal(g.np, 26);
  assert.equal(g.prims.length, 24);
});

test('only dirty nodes recook', () => {
  const g = new Graph(NODE_TYPES);
  const a = g.addNode('grid', 0, 0, { rows: 5, cols: 5 }), b = g.addNode('noise', 0, 0), c = g.addNode('transform', 0, 0);
  g.connect(a.id, b.id, 0); g.connect(b.id, c.id, 0); g.disp = c.id;
  g.cookDisplay(); assert.equal(g.cookCount, 3);
  g.cookDisplay(); assert.equal(g.cookCount, 0);
  g.setParam(c, 't', [0, 1, 0]); g.cookDisplay(); assert.equal(g.cookCount, 1);
  g.setParam(a, 'sx', 4); g.cookDisplay(); assert.equal(g.cookCount, 3);
});

test('loops are refused', () => {
  const g = new Graph(NODE_TYPES);
  const a = g.addNode('transform', 0, 0), b = g.addNode('transform', 0, 0);
  assert.equal(g.connect(a.id, b.id, 0), true);
  assert.equal(g.connect(b.id, a.id, 0), false);
});

test('time-dependent nodes recook on frame change only', () => {
  const g = new Graph(NODE_TYPES);
  const a = g.addNode('grid', 0, 0, { rows: 3, cols: 3 }), s = g.addNode('script', 0, 0, { code: '@P.y = @Time;' });
  g.connect(a.id, s.id, 0); g.disp = s.id;
  g.cookDisplay(); g.setFrame(25);
  const { result } = g.cookDisplay();
  assert.equal(g.cookCount, 1);
  assert.equal(result.attrs.P.data[1], 1);
});

test('point script reads, writes, creates and removes', () => {
  const g = G.grid(2, 2, 5, 5);
  const r = runScript(g, 'f@pscale = @ptnum; if (@P.x < 0) remove(); @Cd = vec(1, 0, 0);');
  assert.equal(r.np, 15);
  assert.equal(r.prims.length, 8);
  assert.deepEqual(r.attrs.pscale.data.slice(0, 3), [2, 3, 4]);
  assert.deepEqual(r.attrs.Cd.data.slice(0, 3), [1, 0, 0]);
});

test('copy to points stamps a shape on every point', () => {
  const box = G.box([1, 1, 1], 1), pts = G.line(2, 4, [0, 1, 0]);
  const r = NODE_TYPES.copy.cook([box, pts], defaults('copy'));
  assert.equal(r.np, 32);
  assert.equal(r.prims.length, 24);
});

test('particles step forward and restart when rewound', () => {
  const g = new Graph(NODE_TYPES);
  const s = g.addNode('sphere', 0, 0), p = g.addNode('particles', 0, 0, { rate: 10, life: 100 });
  g.connect(s.id, p.id, 0); g.disp = p.id;
  g.setFrame(10); assert.equal(g.cookDisplay().result.np, 100);
  g.setFrame(3); assert.equal(g.cookDisplay().result.np, 30);
});

test('graph round-trips through JSON and undo', () => {
  const g = new Graph(NODE_TYPES);
  const h = new History(() => JSON.stringify(g.toJSON()), (s) => g.load(s));
  h.reset();
  g.addNode('box', 0, 0); h.commit();
  g.addNode('sphere', 0, 0); h.commit();
  assert.equal(g.nodes.length, 2);
  h.undo(); assert.equal(g.nodes.length, 1);
  h.redo(); assert.equal(g.nodes.length, 2);
});

test('exporters write valid files', () => {
  const b = G.box([1, 1, 1], 1);
  assert.match(toOBJ(b), /^# Exported/);
  assert.equal(toOBJ(b).split('\n').filter((l) => l.startsWith('f ')).length, 6);
  const stl = toSTL(b);
  assert.equal(stl.length, 84 + 12 * 50);
  const z = zip([{ name: 'a.txt', data: new TextEncoder().encode('hi') }]);
  assert.equal(new DataView(z.buffer).getUint32(0, true), 0x04034b50);
});
