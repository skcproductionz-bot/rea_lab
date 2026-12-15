// The starter scene: a bevelled pedestal, a bendy arm bound to three joints with a short animation, and a camera.

import * as THREE from 'three';
import * as G from '../../../shared/core/geometry.js';
import { bevel, edgeFaces, loopCut } from '../../../shared/mesh/polyops.js';
import { Scene, geoToMesh, meshToGeo } from './scene.js';
import { bindSkin } from './rig.js';

export function buildDemo() {
  const s = new Scene();
  s.end = 96;
  const ped = G.box([1.6, 0.3, 1.6], 1);
  s.add('mesh', 'pedestal', { t: [0, 0.15, 0], mesh: geoToMesh(bevel(ped, [...edgeFaces(ped).keys()], 0.05).geo), color: '#7c8a93' });
  const arm = s.add('mesh', 'arm', { t: [0, 1.8, 0], mesh: geoToMesh(G.tube(0.28, 3, 13, 12, true)), color: '#e0a46b' });
  // A loop cut near the top shows how cuts add detail where bending needs it.
  const g = meshToGeo(arm.mesh), P = g.attrs.P.data;
  const e = [...edgeFaces(g).keys()].find((k) => { const [a, b] = k.split('-').map(Number); return Math.abs(P[a * 3 + 1] - P[b * 3 + 1]) > 0.1 && Math.min(P[a * 3 + 1], P[b * 3 + 1]) > 1.2; });
  if (e) arm.mesh = geoToMesh(loopCut(g, e, 0.5).geo);
  const root = s.add('joint', 'root', { t: [0, 0.32, 0] });
  const mid = s.add('joint', 'elbow', { t: [0, 1.45, 0], parent: root.id });
  const tip = s.add('joint', 'tip', { t: [0, 1.45, 0], parent: mid.id });
  s.add('joint', 'end', { t: [0, 0, 0], parent: tip.id }).t = [0, 0.05, 0];
  bindSkin(s, arm.id, [root.id, mid.id, tip.id]);
  // Animation: the arm sways while the elbow bends one way and back.
  const k = (n, ch, keys) => { const c = s.anim.curve(n.id + '.' + ch); for (const [f, v] of keys) c.set(f, v); };
  k(mid, 'r.z', [[1, 0], [24, 55], [48, 0], [72, -55], [96, 0]]);
  k(tip, 'r.z', [[1, 0], [30, 40], [54, 0], [78, -40], [96, 0]]);
  k(root, 'r.y', [[1, 0], [96, 90]]);
  const cam = s.add('camera', 'shotCam', { focal: 35 });
  const c = new THREE.PerspectiveCamera(); c.position.set(5.5, 3.2, 6.5); c.lookAt(0, 1.6, 0);
  cam.t = c.position.toArray(); cam.r = [c.rotation.x, c.rotation.y, c.rotation.z].map((x) => Math.round((x * 180) / Math.PI * 1000) / 1000);
  return s;
}
