// Skinning: binds a mesh to joints and works out how much each joint moves each point.
// Automatic weights use distance to bones: every joint owns the segments to its child joints,
// each point takes its four closest joints and weights them by 1/distance^4, then normalises.

import * as THREE from 'three';
import { buildObjects } from './build.js';

function segDist(p, a, b) {
  const ab = b.clone().sub(a), t = ab.lengthSq() ? Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / ab.lengthSq())) : 0;
  return p.distanceTo(a.clone().addScaledVector(ab, t));
}

export function bindSkin(scene, meshId, jointIds) {
  const mesh = scene.get(meshId);
  const { map } = buildObjects(scene);
  const mo = map.get(meshId), jw = jointIds.map((j) => map.get(j).getWorldPosition(new THREE.Vector3()));
  // Each joint's bone segments: to each child joint in the set, or a point when it has none.
  const segs = jointIds.map((j, i) => {
    const kids = scene.children(j).filter((c) => jointIds.includes(c.id)).map((c) => jw[jointIds.indexOf(c.id)]);
    return kids.length ? kids.map((k) => [jw[i], k]) : [[jw[i], jw[i]]];
  });
  const P = mesh.mesh.P, n = P.length / 3, w = new Array(n * 8).fill(0), v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    v.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]).applyMatrix4(mo.matrixWorld);
    const d = segs.map((ss, j) => ({ j, d: Math.min(...ss.map(([a, b]) => segDist(v, a, b))) })).sort((a, b) => a.d - b.d).slice(0, 4);
    const raw = d.map((x) => 1 / (Math.pow(x.d, 4) + 1e-6)), sum = raw.reduce((a, b) => a + b, 0);
    // Rounded to 4 places for a compact file, with any rounding left over given to the strongest joint.
    const r = raw.map((x) => Math.round((x / sum) * 1e4) / 1e4);
    r[0] = Math.round((1 - r.slice(1).reduce((a, b) => a + b, 0)) * 1e4) / 1e4;
    d.forEach((x, k) => { w[i * 8 + k * 2] = x.j; w[i * 8 + k * 2 + 1] = r[k]; });
  }
  mesh.skin = {
    joints: jointIds.slice(),
    w,
    bindInv: jointIds.map((j) => map.get(j).matrixWorld.clone().invert().toArray()),
    bindMesh: mo.matrixWorld.toArray(),
  };
  return mesh.skin;
}

// Joints a bind should use: the selected joints and every joint below them.
export function jointSet(scene, ids) {
  const out = [];
  for (const id of ids) {
    const n = scene.get(id);
    if (n?.type !== 'joint') continue;
    for (const j of [n, ...scene.descendants(id)]) if (j.type === 'joint' && !out.includes(j.id)) out.push(j.id);
  }
  return out;
}
