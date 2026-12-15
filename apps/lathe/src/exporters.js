// Exports the scene. GLB carries meshes, the skeleton and skin weights, cameras and the animation
// (sampled once per frame), and opens in Unity, Unreal, Godot, Blender and on the web. OBJ is a still mesh.

import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { buildObjects } from './build.js';
import { meshToGeo } from './scene.js';
import { transform, merge } from '../../../shared/core/geometry.js';
import { toOBJ } from '../../../shared/io/export.js';

export function bakeClip(scene, map) {
  const animated = scene.nodes.filter((n) => !map.get(n.id)?.isSkinnedMesh && scene.anim.withPrefix(n.id + '.').length);
  if (!animated.length) return null;
  const times = [], tracks = [], o = new THREE.Object3D();
  const data = animated.map(() => ({ p: [], q: [], s: [] }));
  for (let f = scene.start; f <= scene.end; f++) {
    times.push((f - scene.start) / scene.fps);
    animated.forEach((n, i) => {
      const v = scene.local(n, f);
      o.position.fromArray(v.t); o.rotation.set(...v.r.map((x) => (x * Math.PI) / 180), 'XYZ'); o.scale.fromArray(v.s);
      data[i].p.push(...o.position.toArray()); data[i].q.push(...o.quaternion.toArray()); data[i].s.push(...o.scale.toArray());
    });
  }
  animated.forEach((n, i) => {
    const name = map.get(n.id).name;
    tracks.push(new THREE.VectorKeyframeTrack(name + '.position', times, data[i].p), new THREE.QuaternionKeyframeTrack(name + '.quaternion', times, data[i].q), new THREE.VectorKeyframeTrack(name + '.scale', times, data[i].s));
  });
  return new THREE.AnimationClip('Take 001', -1, tracks);
}

export async function toGLB(scene) {
  const { root, map } = buildObjects(scene, scene.start, { names: true });
  // glTF places skinned meshes by their joints alone, so they sit at the top with no transform of their own.
  for (const o of map.values()) if (o.isSkinnedMesh) { root.add(o); o.position.set(0, 0, 0); o.quaternion.identity(); o.scale.set(1, 1, 1); }
  const clip = bakeClip(scene, map);
  // A three.js Scene becomes a glTF scene, so its children are the top-level nodes.
  const sc = new THREE.Scene(); sc.name = 'Scene';
  for (const c of [...root.children]) sc.add(c);
  const out = await new GLTFExporter().parseAsync(sc, { binary: true, animations: clip ? [clip] : [], onlyVisible: false });
  return new Uint8Array(out);
}

// Every mesh in world space at the current frame (skinned meshes in their bind pose).
export function toSceneOBJ(scene) {
  const { map } = buildObjects(scene);
  const list = scene.nodes.filter((n) => n.type === 'mesh' && n.vis !== false).map((n) => {
    const m = n.skin ? n.skin.bindMesh : map.get(n.id).matrixWorld.toArray();
    return transform(meshToGeo(n.mesh), m); // column-major, like three.js
  });
  return toOBJ(merge(list), 'scene');
}
