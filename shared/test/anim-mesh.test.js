import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Curve, Channels } from '../anim/curves.js';
import * as G from '../core/geometry.js';
import { extrude, inset, bevel, loopCut, deleteFaces, edgeFaces, edgeKey, faceNormal, faceCenter } from '../mesh/polyops.js';

test('curves hit their keys and hold outside them', () => {
  const c = new Curve([{ f: 1, v: 0 }, { f: 10, v: 5 }, { f: 20, v: 0 }]);
  assert.equal(c.eval(1), 0); assert.equal(c.eval(10), 5); assert.equal(c.eval(20), 0);
  assert.equal(c.eval(-5), 0); assert.equal(c.eval(99), 0);
  // The auto curve never overshoots a peak.
  for (let f = 1; f <= 20; f += 0.25) assert.ok(c.eval(f) <= 5 + 1e-9 && c.eval(f) >= -1e-9);
});

test('linear and step keys', () => {
  const c = new Curve([{ f: 0, v: 0, i: 'linear' }, { f: 10, v: 10, i: 'linear' }]);
  assert.equal(c.eval(2.5), 2.5);
  const s = new Curve([{ f: 0, v: 1, i: 'step' }, { f: 10, v: 3 }]);
  assert.equal(s.eval(9.9), 1);
});

test('setting a key on an existing frame replaces it, channels round-trip', () => {
  const ch = new Channels();
  ch.curve('a.t.x').set(5, 1); ch.curve('a.t.x').set(5, 2); ch.curve('a.t.y').set(1, 3);
  assert.equal(ch.get('a.t.x').keys.length, 1);
  assert.deepEqual(ch.keyFrames('a.'), [1, 5]);
  const back = new Channels(JSON.parse(JSON.stringify(ch.toJSON())));
  assert.equal(back.eval('a.t.x', 5), 2);
  assert.equal(back.eval('nope', 5, 7), 7);
});

// A closed mesh has every directed edge matched by one going the other way.
function closed(g) {
  const half = new Set();
  for (const pr of g.prims) pr.forEach((a, i) => half.add(a + '>' + pr[(i + 1) % pr.length]));
  for (const h of half) { const [a, b] = h.split('>'); if (!half.has(b + '>' + a)) return false; }
  return true;
}
// Every face points away from the mesh centre (works for convex shapes).
function outward(g) {
  const P = g.attrs.P.data, c = g.bounds, mid = [0, 1, 2].map((i) => (c.lo[i] + c.hi[i]) / 2);
  return g.prims.every((pr) => { const n = faceNormal(P, pr), f = faceCenter(P, pr); return n[0] * (f[0] - mid[0]) + n[1] * (f[1] - mid[1]) + n[2] * (f[2] - mid[2]) > -1e-6; });
}
const cube = () => G.box([1, 1, 1], 1);
const topFace = (g) => g.prims.findIndex((pr) => faceNormal(g.attrs.P.data, pr)[1] > 0.9);

test('extrude keeps the mesh closed and moves the face out', () => {
  const g = cube(), f = topFace(g), { geo, sel } = extrude(g, [f], 0.5);
  assert.ok(closed(geo));
  assert.equal(geo.prims.length, 10);
  assert.equal(geo.np, 12);
  assert.ok(Math.abs(geo.bounds.hi[1] - 1) < 1e-9);
  assert.deepEqual(sel, [f]);
});

test('inset keeps the mesh closed', () => {
  const g = cube(), { geo } = inset(g, [topFace(g)], 0.3);
  assert.ok(closed(geo)); assert.equal(geo.prims.length, 10);
});

test('bevel of one cube edge stays closed and outward', () => {
  const g = cube(), [e] = [...edgeFaces(g).keys()], { geo, sel } = bevel(g, [e], 0.1);
  assert.ok(closed(geo), 'closed'); assert.ok(outward(geo), 'outward');
  assert.equal(sel.length, 1);
  assert.equal(geo.prims.length, 7);
});

test('bevel of every cube edge closes the corners', () => {
  const g = cube(), { geo, sel } = bevel(g, [...edgeFaces(g).keys()], 0.1);
  assert.ok(closed(geo), 'closed'); assert.ok(outward(geo), 'outward');
  assert.equal(sel.length, 12);
  assert.equal(geo.prims.length, 6 + 12 + 8);
});

test('bevel of a loop of edges around a cube', () => {
  const g = cube(), P = g.attrs.P.data;
  const top = [...edgeFaces(g).keys()].filter((k) => k.split('-').every((i) => P[i * 3 + 1] > 0));
  const { geo } = bevel(g, top, 0.1);
  assert.ok(closed(geo)); assert.ok(outward(geo));
});

test('loop cut goes all the way round a cube', () => {
  const g = cube(), [e] = [...edgeFaces(g).keys()], { geo, sel } = loopCut(g, e, 0.5);
  assert.ok(closed(geo));
  assert.equal(geo.prims.length, 10);
  assert.equal(sel.length, 4);
  assert.ok(outward(geo));
});

test('loop cut on a cylinder stops at the caps and keeps it closed', () => {
  const g = G.tube(0.5, 2, 2, 8, true);
  const side = [...edgeFaces(g).keys()].find((k) => { const [a, b] = k.split('-').map(Number), P = g.attrs.P.data; return Math.abs(P[a * 3 + 1] - P[b * 3 + 1]) > 1; });
  const { geo } = loopCut(g, side, 0.5);
  assert.ok(closed(geo));
  assert.equal(geo.prims.length, 8 * 2 + 2);
});

test('delete faces drops unused points', () => {
  const g = cube(), { geo } = deleteFaces(g, [0]);
  assert.equal(geo.prims.length, 5); assert.equal(geo.np, 8);
  void edgeKey;
});

test('edge loop walks round a cylinder', async () => {
  const { edgeLoop } = await import('../mesh/polyops.js');
  const g = G.tube(0.5, 2, 3, 8, false), P = g.attrs.P.data;
  // An edge on the middle ring.
  const ring = [...edgeFaces(g).keys()].find((k) => k.split('-').every((i) => Math.abs(P[i * 3 + 1]) < 1e-6));
  assert.equal(edgeLoop(g, ring).length, 8);
});
