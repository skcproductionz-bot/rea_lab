// GLB optimisation (shared/io/optimize.js): smaller files that still hold the same scene.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Document, NodeIO, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import validator from 'gltf-validator';
import { optimizeGLB, GLB_LEVELS } from '../io/optimize.js';

// A scene the way three.js writes one: a grid whose triangles each have their own 3 vertices
// (so nothing is shared), the same mesh copied onto 10 nodes, an empty node and a camera.
async function sampleGLB() {
  const doc = new Document();
  doc.setLogger(new Logger(Logger.Verbosity.SILENT));
  const buf = doc.createBuffer();
  const pos = [], nor = [];
  const N = 30;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const quad = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i, j + 1]];
    for (const [x, z] of quad) { pos.push(x / N, Math.sin(x / 3) * 0.1, z / N); nor.push(0, 1, 0); }
  }
  const scene = doc.createScene('scene');
  for (let k = 0; k < 10; k++) {
    // separate but identical accessors and meshes, as an exporter that doesn't share them writes
    const prim = doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buf))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(nor)).setBuffer(buf))
      .setMaterial(doc.createMaterial('clay').setBaseColorFactor([0.8, 0.6, 0.4, 1]));
    scene.addChild(doc.createNode('tile' + k).setMesh(doc.createMesh('tile').addPrimitive(prim)).setTranslation([k * 1.2, 0, 0]));
  }
  scene.addChild(doc.createNode('end'));
  scene.addChild(doc.createNode('shotCam').setCamera(doc.createCamera().setType('perspective').setYFov(0.8).setZNear(0.1).setZFar(100)));
  return new NodeIO().writeBinary(doc);
}

async function readBack(bytes) {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  io.setLogger(new Logger(Logger.Verbosity.SILENT));
  return (await io.readBinary(bytes)).getRoot();
}

test('the levels are off, clean and compact; anything else is an error', async () => {
  assert.deepEqual(GLB_LEVELS, ['off', 'clean', 'compact']);
  await assert.rejects(optimizeGLB(new Uint8Array(4), 'tiny'), /must be one of: off, clean, compact/);
});

test('off hands the file back untouched', async () => {
  const src = await sampleGLB();
  const r = await optimizeGLB(src, 'off');
  assert.equal(r.data, src);
  assert.equal(r.after, r.before);
});

test('clean is smaller, valid plain glTF, and keeps every object', async () => {
  const src = await sampleGLB();
  const r = await optimizeGLB(src, 'clean');
  assert.equal(r.level, 'clean');
  assert.ok(r.after < r.before * 0.6, `expected a much smaller file, got ${r.before} -> ${r.after}`);
  const report = await validator.validateBytes(r.data);
  assert.equal(report.issues.numErrors, 0);
  assert.deepEqual(report.info.extensionsUsed ?? [], [], 'clean uses no extensions, so any glTF reader can open it');
  const root = await readBack(r.data);
  assert.deepEqual(root.listNodes().map((n) => n.getName()).sort(), ['end', 'shotCam', ...Array.from({ length: 10 }, (_, k) => 'tile' + k)].sort(), 'empty objects and cameras stay');
  assert.equal(root.listMeshes().length, 1, 'the ten identical meshes became one');
  const prim = root.listMeshes()[0].listPrimitives()[0];
  assert.ok(prim.getIndices(), 'vertices are shared through an index list');
  assert.ok(prim.getAttribute('POSITION').getCount() < 30 * 30 * 6, 'split vertices were welded');
});

test('compact is smaller again, valid, and uses instancing and meshopt', async () => {
  const src = await sampleGLB();
  const clean = await optimizeGLB(src, 'clean');
  const r = await optimizeGLB(src, 'compact');
  assert.equal(r.level, 'compact');
  assert.ok(r.after < clean.after, `compact (${r.after}) should beat clean (${clean.after})`);
  const report = await validator.validateBytes(r.data);
  assert.equal(report.issues.numErrors, 0);
  for (const ext of ['EXT_mesh_gpu_instancing', 'EXT_meshopt_compression', 'KHR_mesh_quantization']) assert.ok(report.info.extensionsUsed.includes(ext), ext);
  const root = await readBack(r.data);
  assert.ok(root.listNodes().some((n) => n.getName() === 'end'));
  assert.ok(root.listNodes().some((n) => n.getCamera()));
});

test('a file is never made bigger', async () => {
  const doc = new Document();
  doc.createBuffer();
  doc.createScene().addChild(doc.createNode('only'));
  const src = await new NodeIO().writeBinary(doc);
  for (const level of ['clean', 'compact']) {
    const r = await optimizeGLB(src, level);
    assert.ok(r.after <= r.before);
  }
});
