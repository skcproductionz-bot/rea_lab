import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from '../src/scene.js';
import { bindSkin, jointSet } from '../src/rig.js';
import { buildDemo } from '../src/demo.js';

test('keys override stored values and settle keeps the pose', () => {
  const s = new Scene(), n = s.addPrimitive('cube');
  s.frame = 1; s.key(n);
  s.frame = 11; s.setChannel(n, 't.x', 4);
  assert.equal(s.local(n, 11).t[0], 4);
  assert.ok(s.local(n, 6).t[0] > 0 && s.local(n, 6).t[0] < 4);
  s.frame = 6; s.settle();
  assert.equal(n.t[0], s.local(n, 6).t[0]);
});

test('a channel with no keys only writes a key when auto key is on', () => {
  const s = new Scene(), n = s.addPrimitive('sphere');
  s.setChannel(n, 't.y', 2);
  assert.equal(s.anim.keyed(n.id + '.t.y'), false);
  s.setChannel(n, 't.y', 3, { autoKey: true });
  assert.equal(s.anim.keyed(n.id + '.t.y'), true);
});

test('removing a joint unbinds meshes and drops its curves', () => {
  const s = buildDemo(), elbow = s.nodes.find((n) => n.name === 'elbow');
  assert.ok(s.nodes.find((n) => n.name === 'arm').skin);
  s.remove([elbow.id]);
  assert.equal(s.nodes.find((n) => n.name === 'arm').skin, undefined);
  assert.equal(s.nodes.some((n) => n.name === 'tip'), false);
  assert.equal(s.anim.withPrefix(elbow.id + '.').length, 0);
});

test('skin weights: four per point, summing to one, nearest joint strongest', () => {
  const s = new Scene(), m = s.addPrimitive('cylinder');
  m.t = [0, 1, 0]; m.s = [1, 2, 1];
  const a = s.add('joint', 'a', { t: [0, 0, 0] }), b = s.add('joint', 'b', { t: [0, 1, 0], parent: a.id }), c = s.add('joint', 'c', { t: [0, 1, 0], parent: b.id });
  const joints = jointSet(s, [a.id]);
  assert.deepEqual(joints, [a.id, b.id, c.id]);
  const skin = bindSkin(s, m.id, joints), P = m.mesh.P;
  for (let i = 0; i < P.length / 3; i++) {
    let sum = 0; for (let k = 0; k < 4; k++) sum += skin.w[i * 8 + k * 2 + 1];
    assert.ok(Math.abs(sum - 1) < 1e-9, 'sum ' + sum);
    // The bottom ring (world y = 0) belongs mostly to joint a.
    if (P[i * 3 + 1] < -0.4) assert.equal(skin.w[i * 8], 0);
  }
  assert.equal(skin.bindInv.length, 3);
});

test('duplicate copies children and curves under new ids', () => {
  const s = buildDemo(), root = s.nodes.find((n) => n.name === 'root'), count = s.nodes.length;
  const copy = s.duplicate(root.id);
  assert.equal(s.nodes.length, count + 4);
  assert.notEqual(copy.id, root.id);
  assert.ok(s.anim.withPrefix(copy.id + '.').length > 0);
  assert.equal(s.descendants(copy.id).length, 3);
});

test('scenes round-trip through JSON', () => {
  const s = buildDemo(), back = new Scene(JSON.parse(JSON.stringify(s.toJSON())));
  const e1 = s.nodes.find((n) => n.name === 'elbow'), e2 = back.get(e1.id);
  assert.deepEqual(back.local(e2, 30), s.local(e1, 30));
});
