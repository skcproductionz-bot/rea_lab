// Flattens a three.js scene into the flat arrays the path tracer reads: world-space triangles, normals,
// colours, a material table and a light table. Works with the scenes Kiln, Lathe and Strobe already build,
// so no app has to describe its scene twice.
//
// What counts as renderable: visible meshes on layer 0 (apps keep gizmos, grids and helpers on other layers
// or as lines and points, which are skipped). Instanced meshes are expanded, skinned meshes are posed.

import * as THREE from 'three';

export const MAT_TEXELS = 4, LIGHT_TEXELS = 5, MAX_LIGHTS = 32;
export const LIGHT = { DIR: 0, POINT: 1, SPOT: 2, RECT: 3 };

const isHelper = (o) => o.isTransformControlsGizmo || o.isTransformControlsPlane || o.userData?.noTrace;

// Walk only what the camera would really see: visible all the way up, on layer 0, not a helper.
export function collect(root) {
  const meshes = [], lights = [], hemis = [];
  const walk = (o) => {
    if (!o.visible || isHelper(o)) return;
    if (o.layers.isEnabled(0)) {
      if (o.isMesh && o.material && !Array.isArray(o.material) && o.material.visible !== false && !o.material.isShadowMaterial && o.geometry?.attributes?.position) meshes.push(o);
      else if (o.isHemisphereLight) hemis.push(o);
      else if (o.isDirectionalLight || o.isPointLight || o.isSpotLight || o.isRectAreaLight) lights.push(o);
    }
    for (const c of o.children) walk(c);
  };
  walk(root);
  return { meshes, lights, hemis };
}

// A cheap fingerprint of everything that would change the picture except the camera, so the renderer knows
// when to rebuild. It reads transforms, geometry versions and material and light values.
export function signature(root) {
  root.updateMatrixWorld(true);
  const { meshes, lights, hemis } = collect(root);
  let h = 17;
  const mix = (v) => { h = (Math.imul(h ^ Math.round(v * 4096), 2654435761) + 1) | 0; };
  for (const m of meshes) {
    mix(m.id); mix(m.geometry.id);
    for (const k in m.geometry.attributes) mix(m.geometry.attributes[k].version);
    mix(m.geometry.index ? m.geometry.index.version : -1);
    for (const e of m.matrixWorld.elements) mix(e);
    const t = m.material;
    mix(t.id); mix(t.color?.r ?? 0); mix(t.color?.g ?? 0); mix(t.color?.b ?? 0); mix(t.roughness ?? 1); mix(t.metalness ?? 0);
    mix(t.emissive?.r ?? 0); mix(t.emissive?.g ?? 0); mix(t.emissive?.b ?? 0); mix(t.emissiveIntensity ?? 1);
    mix(t.transmission ?? 0); mix(t.ior ?? 1.5); mix(t.opacity ?? 1); mix(t.clearcoat ?? 0); mix(t.version);
    if (m.isInstancedMesh) { mix(m.count); mix(m.instanceMatrix.version); mix(m.instanceColor?.version ?? -1); }
    if (m.isSkinnedMesh) for (const b of m.skeleton.bones) for (const e of b.matrixWorld.elements) mix(e);
  }
  for (const l of [...lights, ...hemis]) {
    mix(l.id); mix(l.intensity); mix(l.color.r); mix(l.color.g); mix(l.color.b);
    for (const e of l.matrixWorld.elements) mix(e);
    if (l.target) for (const e of l.target.matrixWorld.elements) mix(e);
    if (l.isSpotLight) { mix(l.angle); mix(l.penumbra); }
    if (l.isRectAreaLight) { mix(l.width); mix(l.height); }
    if (l.groundColor) { mix(l.groundColor.r); mix(l.groundColor.g); mix(l.groundColor.b); }
  }
  return h;
}

function materialRow(m) {
  const c = m.color || new THREE.Color(1, 1, 1), e = m.emissive || new THREE.Color(0, 0, 0), ei = m.emissiveIntensity ?? 1;
  const basic = m.isMeshBasicMaterial;
  const rough = basic ? 1 : m.roughness ?? 0.5;
  return [
    c.r, c.g, c.b, rough,
    e.r * ei, e.g * ei, e.b * ei, basic ? 0 : m.metalness ?? 0,
    m.transmission ?? 0, m.ior ?? 1.5, m.clearcoat ?? 0, m.opacity ?? 1,
    m.flatShading ? 1 : 0, m.clearcoatRoughness ?? 0.1, 0, 0,
  ];
}

const _p = new THREE.Vector3(), _n = new THREE.Vector3(), _m = new THREE.Matrix4(), _nm = new THREE.Matrix3(), _c = new THREE.Color();

// Returns { tris, normals, colors, triMat, materials, lights, lightCount, hemi } with every array flat.
export function packScene(root) {
  root.updateMatrixWorld(true);
  const { meshes, lights, hemis } = collect(root);
  // Count triangles first so every array is allocated once.
  let total = 0;
  for (const m of meshes) {
    const g = m.geometry, n = (g.index ? g.index.count : g.attributes.position.count) / 3 | 0;
    total += n * (m.isInstancedMesh ? m.count : 1);
  }
  const tris = new Float32Array(total * 9), normals = new Float32Array(total * 9), colors = new Float32Array(total * 9);
  const triMat = new Float32Array(total);
  const matIndex = new Map(), materials = [];
  let t = 0;
  for (const mesh of meshes) {
    const mat = mesh.material;
    let mi = matIndex.get(mat);
    if (mi === undefined) { mi = materials.length / 16; matIndex.set(mat, mi); materials.push(...materialRow(mat)); }
    const g = mesh.geometry, pos = g.attributes.position, nrm = g.attributes.normal, col = mat.vertexColors ? g.attributes.color : null;
    const idx = g.index, n = (idx ? idx.count : pos.count) / 3 | 0;
    const copies = mesh.isInstancedMesh ? mesh.count : 1;
    for (let c = 0; c < copies; c++) {
      if (mesh.isInstancedMesh) { mesh.getMatrixAt(c, _m); _m.premultiply(mesh.matrixWorld); } else _m.copy(mesh.matrixWorld);
      _nm.getNormalMatrix(_m);
      let ir = 1, ig = 1, ib = 1;
      if (mesh.isInstancedMesh && mesh.instanceColor) { mesh.getColorAt(c, _c); ir = _c.r; ig = _c.g; ib = _c.b; }
      for (let f = 0; f < n; f++, t++) {
        triMat[t] = mi;
        for (let k = 0; k < 3; k++) {
          const v = idx ? idx.getX(f * 3 + k) : f * 3 + k, o = t * 9 + k * 3;
          _p.fromBufferAttribute(pos, v);
          if (mesh.isSkinnedMesh) mesh.applyBoneTransform(v, _p);
          _p.applyMatrix4(_m);
          tris[o] = _p.x; tris[o + 1] = _p.y; tris[o + 2] = _p.z;
          if (nrm && !mesh.isSkinnedMesh) { _n.fromBufferAttribute(nrm, v).applyMatrix3(_nm).normalize(); normals[o] = _n.x; normals[o + 1] = _n.y; normals[o + 2] = _n.z; }
          const r = col ? col.getX(v) : 1, gg = col ? col.getY(v) : 1, b = col ? col.getZ(v) : 1;
          colors[o] = r * ir; colors[o + 1] = gg * ig; colors[o + 2] = b * ib;
        }
        // No usable normals (or a posed skin): use the face normal for all three corners.
        if (!nrm || mesh.isSkinnedMesh) faceNormal(tris, normals, t);
      }
    }
  }
  // Lights. Intensities follow three.js's physically based units so a scene looks the same in both renderers.
  const L = new Float32Array(MAX_LIGHTS * LIGHT_TEXELS * 4);
  let lc = 0;
  const wp = new THREE.Vector3(), tp = new THREE.Vector3(), q = new THREE.Vector3(), ax = new THREE.Vector3(), ay = new THREE.Vector3();
  for (const l of lights) {
    if (lc >= MAX_LIGHTS || l.intensity <= 0) continue;
    const o = lc * LIGHT_TEXELS * 4, I = l.intensity;
    l.getWorldPosition(wp);
    let type = LIGHT.POINT, dir = [0, -1, 0], cosO = -1, cosI = -1;
    if (l.isDirectionalLight || l.isSpotLight) {
      l.target.getWorldPosition(tp); q.subVectors(tp, wp).normalize(); dir = [q.x, q.y, q.z];
    }
    if (l.isDirectionalLight) type = LIGHT.DIR;
    if (l.isSpotLight) { type = LIGHT.SPOT; cosO = Math.cos(l.angle); cosI = Math.cos(l.angle * (1 - l.penumbra)); }
    if (l.isRectAreaLight) {
      type = LIGHT.RECT;
      const e = l.matrixWorld.elements;
      ax.set(e[0], e[1], e[2]).normalize().multiplyScalar(l.width / 2);
      ay.set(e[4], e[5], e[6]).normalize().multiplyScalar(l.height / 2);
      q.set(-e[8], -e[9], -e[10]).normalize(); dir = [q.x, q.y, q.z]; // emits along its local -Z
    }
    L.set([type, l.color.r * I, l.color.g * I, l.color.b * I, wp.x, wp.y, wp.z, cosO, dir[0], dir[1], dir[2], cosI, ax.x, ax.y, ax.z, 0, ay.x, ay.y, ay.z, 0], o);
    if (!l.isRectAreaLight) { L[o + 12] = L[o + 13] = L[o + 14] = L[o + 16] = L[o + 17] = L[o + 18] = 0; }
    lc++;
  }
  // Hemisphere lights become a sky dome: [sky rgb, ground rgb], summed.
  const hemi = [0, 0, 0, 0, 0, 0];
  for (const h of hemis) {
    hemi[0] += h.color.r * h.intensity; hemi[1] += h.color.g * h.intensity; hemi[2] += h.color.b * h.intensity;
    hemi[3] += h.groundColor.r * h.intensity; hemi[4] += h.groundColor.g * h.intensity; hemi[5] += h.groundColor.b * h.intensity;
  }
  return { tris, normals, colors, triMat, materials: new Float32Array(materials.length ? materials : materialRow(new THREE.MeshStandardMaterial())), lights: L, lightCount: lc, hemi, triCount: total };
}

function faceNormal(tris, normals, t) {
  const p = t * 9;
  const ax = tris[p + 3] - tris[p], ay = tris[p + 4] - tris[p + 1], az = tris[p + 5] - tris[p + 2];
  const bx = tris[p + 6] - tris[p], by = tris[p + 7] - tris[p + 1], bz = tris[p + 8] - tris[p + 2];
  let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
  const len = Math.hypot(nx, ny, nz) || 1; nx /= len; ny /= len; nz /= len;
  for (let k = 0; k < 3; k++) { normals[p + k * 3] = nx; normals[p + k * 3 + 1] = ny; normals[p + k * 3 + 2] = nz; }
}
