// Makes GLB files smaller with glTF-Transform (https://gltf-transform.dev, MIT licence).
//   'off'      the file exactly as three.js wrote it
//   'clean'    lossless, and adds no glTF extensions: merges duplicate data, welds split
//              vertices, drops redundant keyframes and unused data. Opens anywhere a GLB opens.
//   'compact'  'clean' plus shared meshes for repeats (EXT_mesh_gpu_instancing), 16-bit positions
//              and normals (KHR_mesh_quantization) and meshopt compression (EXT_meshopt_compression).
//              Much smaller; opens in three.js, Babylon.js and most web viewers. Some desktop apps
//              can't read meshopt yet, so use 'clean' for those.
// Works in the app page and in Node (the tests).
import { WebIO, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, weld, instance, resample, quantize, reorder, meshopt } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';

export const GLB_LEVELS = ['off', 'clean', 'compact'];

let ioPromise = null;
function getIO() {
  return (ioPromise ||= (async () => {
    await MeshoptEncoder.ready;
    return new WebIO().setLogger(new Logger(Logger.Verbosity.ERROR)).registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  })());
}

// bytes: a GLB (Uint8Array). Returns { data, before, after, level }.
export async function optimizeGLB(bytes, level = 'clean') {
  if (!GLB_LEVELS.includes(level)) throw new Error(`GLB optimise level must be one of: ${GLB_LEVELS.join(', ')}`);
  const before = bytes.byteLength;
  if (level === 'off') return { data: bytes, before, after: before, level };
  const io = await getIO();
  const doc = await io.readBinary(bytes);
  const steps = [
    dedup(),                  // identical accessors, meshes and materials become one
    weld(),                   // vertices at the same place with the same data are merged
    resample(),               // keyframes that a straight line already gives are removed (lossless within 1e-4)
    prune({ keepLeaves: true, keepAttributes: true }), // data nothing uses (empty objects and joints you made stay)
  ];
  // compact: a mesh used 2+ times becomes one mesh drawn many times, then vertices are put in
  // cache-friendly order, quantised to 16 bits and compressed.
  if (level === 'compact') steps.push(instance({ min: 2 }), reorder({ encoder: MeshoptEncoder }), quantize(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  await doc.transform(...steps);
  const data = await io.writeBinary(doc);
  // Never hand back a bigger file: tiny scenes can grow from the extra bookkeeping.
  if (data.byteLength >= before) return { data: bytes, before, after: before, level: 'off' };
  return { data, before, after: data.byteLength, level };
}
