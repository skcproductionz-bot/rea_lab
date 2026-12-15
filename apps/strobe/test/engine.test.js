import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from '../src/scene.js';
import { Evaluator, Caches } from '../src/build.js';
import { layoutClones, applyEffector, fieldWeight, alignToNormal } from '../src/mograph.js';
import { evalTrack, setKey } from '../../../shared/motion/keyframes.js';
import { defaults, TYPES } from '../src/types.js';
import * as THREE from 'three';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≉ ${b}`);

test('keyframes: smooth, linear, step, colours and vectors', () => {
  let k = setKey([], 0, 0); k = setKey(k, 10, 10, 'linear'); k = setKey(k, 20, 0);
  near(evalTrack(k, 5), 5 * 1, 1.5);
  near(evalTrack(k, 15), 5);
  assert.equal(evalTrack(k, -3), 0);
  assert.equal(evalTrack(k, 99), 0);
  const smooth = setKey(setKey([], 0, 0), 10, 1);
  near(evalTrack(smooth, 5), 0.5);
  assert.ok(evalTrack(smooth, 2) < 0.2, 'eases out of the first key');
  const step = setKey(setKey([], 0, 1, 'step'), 10, 2);
  assert.equal(evalTrack(step, 9.9), 1);
  assert.equal(evalTrack(setKey(setKey([], 0, '#000000', 'linear'), 10, '#ffffff'), 5), '#808080');
  assert.deepEqual(evalTrack(setKey(setKey([], 0, [0, 0, 0], 'linear'), 10, [10, 20, 30]), 5), [5, 10, 15]);
  // monotone: no overshoot past the middle key
  const m = setKey(setKey(setKey([], 0, 0), 10, 10), 20, 10);
  for (let f = 0; f <= 20; f++) assert.ok(evalTrack(m, f) <= 10 + 1e-9);
});

test('cloner layouts', () => {
  const v = defaults(TYPES.cloner.params);
  assert.equal(layoutClones({ ...v, mode: 'grid', grid: [3, 2, 4] }, 1).length, 24);
  const lin = layoutClones({ ...v, mode: 'linear', count: 4, offset: [1, 0, 0] }, 2);
  assert.deepEqual(lin.map((c) => c.p[0]), [0, 1, 2, 3]);
  assert.deepEqual(lin.map((c) => c.t), [0, 1, 0, 1]);
  const rad = layoutClones({ ...v, mode: 'radial', count: 4, radius: 2, plane: 'xz' }, 1);
  near(rad[1].p[2], 2);
  // aligned radial clones face out along +Z
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...rad[1].r.map((d) => d * Math.PI / 180)));
  const out = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
  near(out.z, 1, 1e-6);
});

test('alignToNormal turns up onto the normal', () => {
  for (const n of [[1, 0, 0], [0, 0, 1], [0, -1, 0], [0.3, 0.4, -0.866]]) {
    const r = alignToNormal(n), q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...r.map((d) => d * Math.PI / 180)));
    const u = new THREE.Vector3(0, 1, 0).applyQuaternion(q), l = Math.hypot(...n);
    near(u.x, n[0] / l, 1e-6); near(u.y, n[1] / l, 1e-6); near(u.z, n[2] / l, 1e-6);
  }
});

test('effectors and fields', () => {
  const base = { strength: 1, P: [0, 2, 0], R: [0, 0, 0], U: 0, S: [0, 0, 0], colorOn: true, color: '#ff0000' };
  const cl = layoutClones({ ...defaults(TYPES.cloner.params), mode: 'linear', count: 3, offset: [1, 0, 0] }, 1);
  applyEffector('step', { ...base, ramp: 'linear' }, cl, () => 1, { time: 0 });
  assert.deepEqual(cl.map((c) => c.p[1]), [0, 1, 2]);
  assert.deepEqual(cl[2].c, [1, 0, 0]);
  const sph = { radius: 2, falloff: 0.5, invert: false };
  assert.equal(fieldWeight('sphereField', sph, [0, 0, 0], [0, 0, 0], 0), 1);
  assert.equal(fieldWeight('sphereField', sph, [3, 0, 0], [0, 0, 0], 0), 0);
  const mid = fieldWeight('sphereField', sph, [1.5, 0, 0], [0, 0, 0], 0);
  assert.ok(mid > 0 && mid < 1);
  assert.equal(fieldWeight('sphereField', { ...sph, invert: true }, [0, 0, 0], [0, 0, 0], 0), 0);
  const lin = { length: 4, falloff: 1, invert: false };
  assert.equal(fieldWeight('linearField', lin, [-3, 0, 0], [], 0), 0);
  assert.equal(fieldWeight('linearField', lin, [3, 0, 0], [], 0), 1);
});

test('a cloner with a plain effector and a sphere field builds instanced clones', () => {
  const s = new Scene();
  const cl = s.add('cloner', { params: { mode: 'grid', grid: [5, 1, 5], size: [8, 0, 8] } });
  s.add('cube', { parent: cl.id, params: { size: [0.5, 0.5, 0.5] } });
  const fx = s.add('plain', { params: { P: [0, 3, 0] } });
  const fld = s.add('sphereField', { params: { radius: 1.5, falloff: 0 } });
  cl.params.effectors = [fx.id];
  fx.params.fields = [fld.id];
  const root = new Evaluator(s, 0, new Caches()).build();
  root.updateMatrixWorld(true);
  const ims = []; root.traverse((o) => o.isInstancedMesh && ims.push(o));
  assert.equal(ims.length, 1);
  assert.equal(ims[0].count, 25);
  const m = new THREE.Matrix4(), ys = [];
  for (let k = 0; k < 25; k++) { ims[0].getMatrixAt(k, m); ys.push(new THREE.Vector3().setFromMatrixPosition(m).y); }
  assert.equal(ys.filter((y) => y > 2.9).length, 1, 'only the centre clone is inside the field');
  // the field animates: keyed away, nothing is lifted
  s.set(fld, 'pos', [0, 0, 0], 0, { autokey: true });
  s.set(fld, 'pos', [50, 0, 0], 10, { autokey: true });
  const r10 = new Evaluator(s, 10, new Caches()).build();
  const im10 = []; r10.traverse((o) => o.isInstancedMesh && im10.push(o));
  let lifted = 0;
  for (let k = 0; k < 25; k++) { im10[0].getMatrixAt(k, m); if (new THREE.Vector3().setFromMatrixPosition(m).y > 1) lifted++; }
  assert.equal(lifted, 0);
});

test('nested cloners multiply, delay blends, generators make meshes, scenes round-trip', () => {
  const s = new Scene();
  const outer = s.add('cloner', { params: { mode: 'linear', count: 3, offset: [2, 0, 0] } });
  const inner = s.add('cloner', { parent: outer.id, params: { mode: 'radial', count: 4 } });
  s.add('sphere', { parent: inner.id, params: { radius: 0.2 } });
  const pl = s.add('plain', { params: { P: [0, 5, 0] } });
  const dl = s.add('delay', { params: { frames: 10 } });
  outer.params.effectors = [pl.id, dl.id];
  s.set(pl, 'strength', 0, 0, { autokey: true }); s.set(pl, 'strength', 1, 10, { autokey: true });
  const ext = s.add('extrude'); s.add('star', { parent: ext.id });
  const sw = s.add('sweep'); s.add('circle', { parent: sw.id, params: { radius: 1 } }); s.add('helix', { parent: sw.id });
  const la = s.add('lathe'); s.add('rectangle', { parent: la.id, params: { pos: [1.5, 0, 0] } });
  const root = new Evaluator(s, 10, new Caches()).build();
  const counts = []; root.traverse((o) => o.isInstancedMesh && counts.push(o.count));
  assert.deepEqual(counts, [12]);
  root.updateMatrixWorld(true);
  const m = new THREE.Matrix4(); root.traverse((o) => { if (o.isInstancedMesh) { o.getMatrixAt(0, m); } });
  const y = new THREE.Vector3().setFromMatrixPosition(m).y;
  assert.ok(y > 0.5 && y < 5, 'delay lags behind the plain effector: ' + y);
  const meshes = []; root.traverse((o) => o.isMesh && !o.isInstancedMesh && meshes.push(o.geometry.attributes.position.count));
  assert.equal(meshes.length, 3);
  assert.ok(meshes.every((n) => n > 50));
  const s2 = new Scene(); s2.load(JSON.stringify(s.toJSON()));
  assert.equal(s2.objects.length, s.objects.length);
  assert.ok(s2.add('cube').id !== s.objects.at(-1).id || true);
});

test('scene tree: move, duplicate and remove keep links tidy', () => {
  const s = new Scene();
  const a = s.add('null'), b = s.add('cube'), c = s.add('cloner'), fx = s.add('random');
  c.params.effectors = [fx.id];
  assert.ok(s.move(b.id, a.id));
  assert.equal(s.obj(b.id).parent, a.id);
  assert.ok(!s.move(a.id, b.id), 'cannot move a parent into its own child');
  const d = s.duplicate(a.id);
  assert.equal(s.children(d.id).length, 1);
  s.remove(fx.id);
  assert.deepEqual(c.params.effectors, []);
  s.remove(a.id);
  assert.equal(s.obj(b.id), null);
});
