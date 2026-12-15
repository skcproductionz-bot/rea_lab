// File writers for geometry: OBJ (text), binary STL, GLB (via three.js), plus a tiny store-only ZIP writer.

import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { toMesh } from '../ui/viewport.js';

export function toOBJ(g, name = 'mesh') {
  const P = g.attrs.P.data, C = g.attrs.Cd?.data, L = ['# Exported from Studio', 'o ' + name];
  for (let i = 0; i < g.np; i++) {
    let s = 'v ' + P[i * 3].toFixed(5) + ' ' + P[i * 3 + 1].toFixed(5) + ' ' + P[i * 3 + 2].toFixed(5);
    if (C) s += ' ' + C[i * 3].toFixed(4) + ' ' + C[i * 3 + 1].toFixed(4) + ' ' + C[i * 3 + 2].toFixed(4);
    L.push(s);
  }
  for (const pr of g.prims) L.push('f ' + pr.map((i) => i + 1).join(' '));
  return L.join('\n') + '\n';
}

export function toSTL(g) {
  const P = g.attrs.P.data, t = g.triangles(), n = t.length / 3;
  const buf = new ArrayBuffer(84 + n * 50), dv = new DataView(buf);
  dv.setUint32(80, n, true);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), nn = new THREE.Vector3(), e = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    a.fromArray(P, t[i * 3] * 3); b.fromArray(P, t[i * 3 + 1] * 3); c.fromArray(P, t[i * 3 + 2] * 3);
    nn.subVectors(b, a).cross(e.subVectors(c, a)).normalize();
    let o = 84 + i * 50;
    for (const v of [nn, a, b, c]) { dv.setFloat32(o, v.x, true); dv.setFloat32(o + 4, v.y, true); dv.setFloat32(o + 8, v.z, true); o += 12; }
  }
  return new Uint8Array(buf);
}

export async function toGLB(g, name = 'mesh') {
  const mesh = toMesh(g, { smooth: true });
  mesh.name = name;
  return new Uint8Array(await new GLTFExporter().parseAsync(mesh, { binary: true }));
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = (d) => { let c = ~0; for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };

// files: [{name, data: Uint8Array}] -> Uint8Array of a .zip
export function zip(files) {
  const enc = new TextEncoder(), parts = [], cen = [];
  let off = 0;
  for (const f of files) {
    const name = enc.encode(f.name), data = f.data, crc = crc32(data), h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true);
    parts.push(new Uint8Array(h.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true); c.setUint32(42, off, true);
    cen.push(new Uint8Array(c.buffer), name);
    off += 30 + name.length + data.length;
  }
  const csz = cen.reduce((s, p) => s + p.length, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csz, true); e.setUint32(16, off, true);
  const all = [...parts, ...cen, new Uint8Array(e.buffer)], out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of all) { out.set(p, o); o += p.length; }
  return out;
}
