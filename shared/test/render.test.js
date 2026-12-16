// Path tracer engine tests: the BVH must find exactly the hits a brute-force search finds, and the scene
// packer must turn three.js scenes into the right triangles, materials and lights.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildBVH, intersectBVH, hitTriangle } from '../render/bvh.js';
import { packScene, signature, collect, LIGHT, LIGHT_TEXELS } from '../render/scene-pack.js';

function rng(seed) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296); }

function randomTris(n, r) {
  const t = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    const cx = (r() - 0.5) * 20, cy = (r() - 0.5) * 20, cz = (r() - 0.5) * 20;
    for (let k = 0; k < 3; k++) { t[i * 9 + k * 3] = cx + r() - 0.5; t[i * 9 + k * 3 + 1] = cy + r() - 0.5; t[i * 9 + k * 3 + 2] = cz + r() - 0.5; }
  }
  return t;
}

test('BVH finds the same closest hit as testing every triangle', () => {
  const r = rng(7), tris = randomTris(3000, r), bvh = buildBVH(tris);
  let hits = 0, totalTests = 0;
  for (let i = 0; i < 400; i++) {
    const o = [(r() - 0.5) * 30, (r() - 0.5) * 30, (r() - 0.5) * 30];
    let d = [r() - 0.5, r() - 0.5, r() - 0.5]; const l = Math.hypot(...d); d = d.map((x) => x / l);
    let best = Infinity;
    for (let k = 0; k < 3000; k++) best = Math.min(best, hitTriangle(tris, k, ...o, ...d));
    const h = intersectBVH(bvh, tris, o, d);
    assert.equal(h.t, best);
    if (best < Infinity) hits++;
    totalTests += h.tests;
  }
  assert.ok(hits > 20, 'some rays should hit');
  assert.ok(totalTests / 400 < 300, `BVH should test far fewer than 3000 triangles per ray (got ${totalTests / 400})`);
});

test('BVH keeps every triangle exactly once and boxes contain their children', () => {
  const tris = randomTris(1000, rng(3)), { nodes, order, nodeCount } = buildBVH(tris);
  assert.deepEqual([...order].sort((a, b) => a - b), Array.from({ length: 1000 }, (_, i) => i));
  let leafTris = 0;
  for (let n = 0; n < nodeCount; n++) {
    const o = n * 8;
    if (nodes[o + 7] > 0) { leafTris += nodes[o + 7]; continue; }
    for (const c of [nodes[o + 3], nodes[o + 3] + 1]) for (let a = 0; a < 3; a++) {
      assert.ok(nodes[c * 8 + a] >= nodes[o + a] - 1e-5 && nodes[c * 8 + 4 + a] <= nodes[o + 4 + a] + 1e-5);
    }
  }
  assert.equal(leafTris, 1000);
});

test('BVH copes with empty input and identical triangles', () => {
  assert.equal(buildBVH(new Float32Array(0)).triCount, 0);
  const same = new Float32Array(50 * 9);
  for (let i = 0; i < 50; i++) same.set([0, 0, 0, 1, 0, 0, 0, 1, 0], i * 9);
  const b = buildBVH(same);
  assert.equal(intersectBVH(b, same, [0.2, 0.2, 1], [0, 0, -1]).t.toFixed(4), '1.0000');
});

test('scene packer flattens meshes, instances, materials and lights in world space', () => {
  const s = new THREE.Scene();
  const box = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshPhysicalMaterial({ color: '#ff0000', roughness: 0.3, metalness: 1, transmission: 0.5 }));
  box.position.set(5, 0, 0); s.add(box);
  const inst = new THREE.InstancedMesh(new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial(), 3);
  for (let i = 0; i < 3; i++) inst.setMatrixAt(i, new THREE.Matrix4().makeTranslation(0, i * 10, 0));
  s.add(inst);
  const helper = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); helper.layers.set(1); s.add(helper);
  const hidden = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); hidden.visible = false; s.add(hidden);
  s.add(new THREE.GridHelper(10, 10));
  const sun = new THREE.DirectionalLight('#ffffff', 2); sun.position.set(0, 10, 0); s.add(sun);
  const spot = new THREE.SpotLight('#ffffff', 5, 0, Math.PI / 6, 0.5); s.add(spot);
  s.add(new THREE.HemisphereLight('#ffffff', '#000000', 1));
  const p = packScene(s);
  assert.equal(p.triCount, 12 + 3 * 2);
  const xs = []; for (let i = 0; i < 12 * 3; i++) xs.push(p.tris[i * 3]);
  assert.ok(Math.min(...xs) >= 4.5 - 1e-6 && Math.max(...xs) <= 5.5 + 1e-6, 'box moved to x = 5');
  const ys = []; for (let i = 12 * 3; i < 18 * 3; i++) ys.push(p.tris[i * 3 + 1]);
  assert.ok(Math.max(...ys) > 19, 'third instance at y = 20');
  assert.equal(p.materials.length, 32);
  assert.ok(Math.abs(p.materials[3] - 0.3) < 1e-6 && p.materials[7] === 1 && p.materials[8] === 0.5);
  assert.equal(p.lightCount, 2);
  assert.equal(p.lights[0], LIGHT.DIR);
  assert.ok(Math.abs(p.lights[9] + 1) < 1e-6, 'sun points down at its target');
  assert.equal(p.lights[LIGHT_TEXELS * 4], LIGHT.SPOT);
  assert.deepEqual(p.hemi.map((x) => +x.toFixed(3)), [1, 1, 1, 0, 0, 0]);
  assert.equal(collect(s).meshes.length, 2);
});

test('scene signature changes with edits but not with nothing', () => {
  const s = new THREE.Scene(), m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); s.add(m);
  const a = signature(s);
  assert.equal(signature(s), a);
  m.position.x = 1; const b = signature(s); assert.notEqual(b, a);
  m.material.roughness = 0.1; const c = signature(s); assert.notEqual(c, b);
  m.material.color.set('#123456'); assert.notEqual(signature(s), c);
});
