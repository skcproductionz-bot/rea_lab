// Turns scene data into three.js objects: meshes (skinned when bound), joints as bones, cameras and groups.
// The viewport and the GLB exporter both use this, so what you export is what you see.

import * as THREE from 'three';
import { meshToGeo } from './scene.js';

const D2R = Math.PI / 180;
export const focalToFov = (mm) => (2 * Math.atan(12 / mm)) / D2R; // 36x24mm film back, vertical field of view

// Flat-shaded geometry with one triangle list; triPrim maps each triangle back to its polygon for picking.
export function meshGeometry(m, skin) {
  const P = m.P, pos = [], idx = [], wts = [], triPrim = [];
  m.F.forEach((pr, f) => {
    for (let k = 1; k < pr.length - 1; k++) {
      for (const i of [pr[0], pr[k], pr[k + 1]]) {
        pos.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
        if (skin) for (let j = 0; j < 4; j++) { idx.push(skin.w[i * 8 + j * 2]); wts.push(skin.w[i * 8 + j * 2 + 1]); }
      }
      triPrim.push(f);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  if (skin) { g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4)); g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wts, 4)); }
  g.computeVertexNormals();
  g.userData.triPrim = triPrim;
  return g;
}

export function material(n) {
  return new THREE.MeshStandardMaterial({ color: n.color || '#b9c2c7', roughness: 0.7, metalness: 0, side: THREE.DoubleSide, flatShading: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
}

export function applyLocal(o, v) {
  o.position.fromArray(v.t);
  o.rotation.set(v.r[0] * D2R, v.r[1] * D2R, v.r[2] * D2R, 'XYZ');
  o.scale.fromArray(v.s);
}

// Builds every node. Returns a root group and a map from node id to its object.
export function buildObjects(scene, f = scene.frame, { names = false } = {}) {
  const root = new THREE.Group(), map = new Map(), used = new Set();
  const nameOf = (n) => {
    if (!names) return n.name;
    let s = THREE.PropertyBinding.sanitizeNodeName(n.name) || n.type, k = s, i = 1;
    while (used.has(k)) k = s + '_' + i++;
    used.add(k); return k;
  };
  for (const n of scene.ordered()) {
    let o;
    if (n.type === 'joint') o = new THREE.Bone();
    else if (n.type === 'camera') { o = new THREE.PerspectiveCamera(focalToFov(n.focal || 35), 16 / 9, 0.05, 1000); }
    else if (n.type === 'mesh') o = n.skin ? new THREE.SkinnedMesh(meshGeometry(n.mesh, n.skin), material(n)) : new THREE.Mesh(meshGeometry(n.mesh), material(n));
    else o = new THREE.Group();
    o.name = nameOf(n);
    o.userData.id = n.id;
    o.visible = n.vis !== false;
    applyLocal(o, scene.local(n, f));
    (n.parent && map.get(n.parent) ? map.get(n.parent) : root).add(o);
    map.set(n.id, o);
  }
  root.updateMatrixWorld(true);
  bindSkins(scene, map);
  return { root, map };
}

export function bindSkins(scene, map) {
  for (const n of scene.nodes) {
    if (!n.skin) continue;
    const o = map.get(n.id), bones = n.skin.joints.map((j) => map.get(j));
    if (bones.some((b) => !b)) continue;
    const inv = n.skin.bindInv.map((a) => new THREE.Matrix4().fromArray(a));
    o.bind(new THREE.Skeleton(bones, inv), new THREE.Matrix4().fromArray(n.skin.bindMesh));
  }
}
