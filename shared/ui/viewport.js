// A reusable three.js viewport: orbit camera, lights, ground grid, and display of Geo objects.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { computeNormals } from '../core/geometry.js';

export function toBufferGeometry(g, smooth) {
  const P = g.attrs.P.data, C = g.attrs.Cd?.data, tris = g.triangles(), geo = new THREE.BufferGeometry();
  if (smooth) {
    geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    if (C) geo.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
    geo.setIndex(tris);
    const N = g.attrs.N?.data || computeNormals(g.clone()).attrs.N.data;
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  } else {
    const p = new Float32Array(tris.length * 3), c = C ? new Float32Array(tris.length * 3) : null;
    tris.forEach((i, k) => { for (let j = 0; j < 3; j++) { p[k * 3 + j] = P[i * 3 + j]; if (c) c[k * 3 + j] = C[i * 3 + j]; } });
    geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
    if (c) geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
    geo.computeVertexNormals();
  }
  return geo;
}

export function toMesh(g, { smooth = true } = {}) {
  return new THREE.Mesh(toBufferGeometry(g, smooth), new THREE.MeshStandardMaterial({
    color: g.attrs.Cd ? '#ffffff' : '#b9c4c9', vertexColors: !!g.attrs.Cd, roughness: 0.75, metalness: 0, side: THREE.DoubleSide, flatShading: !smooth,
  }));
}

export class Viewport {
  constructor(el, { background = '#0b0f11' } = {}) {
    this.el = el;
    this.opts = { wire: false, points: false, smooth: true };
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.prepend(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(background);
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.01, 2000);
    this.camera.position.set(9, 7, 11);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.scene.add(new THREE.HemisphereLight('#dfeaf0', '#2a2520', 1.1));
    const sun = new THREE.DirectionalLight('#fff4e6', 2.2);
    sun.position.set(6, 10, 4);
    this.scene.add(sun);
    this.grid = new THREE.GridHelper(40, 40, '#2c3a41', '#1a2328');
    this.scene.add(this.grid);
    this.objects = [];
    this.geo = null;
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(el);
    const loop = () => { this.controls.update(); this.renderer.render(this.scene, this.camera); this.raf = requestAnimationFrame(loop); };
    loop();
  }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(h, 1);
    this.camera.updateProjectionMatrix();
  }

  set(key, value) { this.opts[key] = value; this.show(this.geo); }

  show(g) {
    for (const o of this.objects) { this.scene.remove(o); o.geometry.dispose(); o.material.dispose(); }
    this.objects = [];
    this.geo = g;
    if (!g) return;
    if (g.prims.length) {
      const mesh = toMesh(g, { smooth: this.opts.smooth });
      this.objects.push(mesh);
      if (this.opts.wire) this.objects.push(new THREE.LineSegments(new THREE.WireframeGeometry(mesh.geometry), new THREE.LineBasicMaterial({ color: '#3fd0c9', transparent: true, opacity: 0.7 })));
    }
    if (!g.prims.length || this.opts.points) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(g.attrs.P.data, 3));
      if (g.attrs.Cd) geo.setAttribute('color', new THREE.Float32BufferAttribute(g.attrs.Cd.data, 3));
      this.objects.push(new THREE.Points(geo, new THREE.PointsMaterial({ size: g.prims.length ? 3 : 5, sizeAttenuation: false, vertexColors: !!g.attrs.Cd, color: g.attrs.Cd ? '#fff' : '#ffd23f' })));
    }
    for (const o of this.objects) this.scene.add(o);
    // Keep the ground grid under the geometry so it never cuts through it.
    this.grid.position.y = g.np ? Math.min(0, g.bounds.lo[1]) - 0.001 : 0;
  }

  frameAll() {
    const g = this.geo;
    if (!g || !g.np) return;
    const { lo, hi } = g.bounds, c = new THREE.Vector3((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2);
    const r = Math.max(Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2, 0.5);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(c);
    this.camera.position.copy(c).addScaledVector(dir, r * 2.6);
    this.controls.update();
  }

  screenshot() { this.renderer.render(this.scene, this.camera); return this.renderer.domElement.toDataURL('image/png'); }
}
