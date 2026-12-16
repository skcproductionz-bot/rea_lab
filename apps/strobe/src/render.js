// Final frames: builds the scene at a frame, lights and dresses it, and renders it off screen at render size.

import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Evaluator, sceneCamera, disposeTree } from './build.js';
import { renderFrame } from '../../../shared/render/pathtracer.js';

const envs = new WeakMap();
export function studioEnv(renderer) {
  let t = envs.get(renderer);
  if (!t) { const pm = new THREE.PMREMGenerator(renderer); t = pm.fromScene(new RoomEnvironment(), 0.04).texture; pm.dispose(); envs.set(renderer, t); }
  return t;
}

export function setupRenderer(r) {
  r.shadowMap.enabled = true;
  r.shadowMap.type = THREE.PCFSoftShadowMap;
  r.toneMapping = THREE.ACESFilmicToneMapping;
  r.toneMappingExposure = 1;
}

// Background, reflections, haze, and two soft default lights when the scene has none of its own.
export function dress(three, root, sv, renderer, { transparent = false, defaults } = {}) {
  three.background = transparent ? null : new THREE.Color(sv.bg);
  three.environment = studioEnv(renderer);
  three.environmentIntensity = sv.env;
  three.fog = sv.fog > 0 ? new THREE.FogExp2(sv.bg, sv.fog) : null;
  let lit = false;
  root.traverse((o) => { if (o.isLight && o.visible) lit = true; });
  if (defaults) for (const l of defaults) l.visible = !lit;
  return lit;
}

export function defaultLights() {
  const hemi = new THREE.HemisphereLight('#dfeaf0', '#2a2520', 1.2);
  const sun = new THREE.DirectionalLight('#fff4e6', 2.4);
  sun.position.set(6, 10, 4);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  const s = sun.shadow.camera; s.left = s.bottom = -15; s.right = s.top = 15; s.far = 80;
  sun.shadow.bias = -0.0004;
  return [hemi, sun];
}

export class FrameRenderer {
  constructor() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    setupRenderer(this.renderer);
    this.lights = defaultLights();
    this.out = document.createElement('canvas');
  }

  // Returns a canvas with the frame at render size. fallbackCam is used when the scene has no Camera.
  // `progress` is called with 0 to 1 during path-traced renders, which take seconds to minutes per frame.
  async frame(scene, frame, caches, fallbackCam, { progress, isCancelled } = {}) {
    const R = scene.render, ss = R.quality === 'high' ? 2 : 1, w = R.w, h = R.h;
    if (R.quality === 'path') return this.traced(scene, frame, caches, fallbackCam, { progress, isCancelled });
    const ev = new Evaluator(scene, frame, caches), root = ev.build(), three = new THREE.Scene();
    three.add(root);
    for (const l of this.lights) three.add(l);
    dress(three, root, scene.sceneValues(frame), this.renderer, { transparent: R.transparent, defaults: this.lights });
    let cam = sceneCamera(root);
    if (!cam) { cam = fallbackCam.clone(); cam.layers.set(0); }
    cam.aspect = w / h; cam.updateProjectionMatrix();
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w * ss, h * ss, false);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.render(three, cam);
    const o = this.out;
    o.width = w; o.height = h;
    const g = o.getContext('2d');
    g.clearRect(0, 0, w, h);
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(this.renderer.domElement, 0, 0, w, h);
    three.remove(root);
    disposeTree(root);
    caches.sweep();
    return o;
  }
}

FrameRenderer.prototype.traced = async function (scene, frame, caches, fallbackCam, { progress, isCancelled }) {
  const R = scene.render, w = R.w, h = R.h;
  const ev = new Evaluator(scene, frame, caches), root = ev.build(), three = new THREE.Scene();
  three.add(root);
  for (const l of this.lights) three.add(l);
  dress(three, root, scene.sceneValues(frame), this.renderer, { transparent: R.transparent, defaults: this.lights });
  let cam = sceneCamera(root);
  if (!cam) { cam = fallbackCam.clone(); cam.layers.set(0); }
  cam.aspect = w / h; cam.updateProjectionMatrix();
  try {
    const c = await renderFrame(this.renderer, three, cam, { w, h, samples: R.samples || 256, bounces: R.bounces || 8, transparent: R.transparent, onProgress: progress, isCancelled });
    const o = this.out;
    o.width = w; o.height = h;
    const g = o.getContext('2d');
    g.clearRect(0, 0, w, h); g.drawImage(c, 0, 0);
    return o;
  } finally {
    three.remove(root);
    disposeTree(root);
    caches.sweep();
  }
};

export const toPNG = (canvas) => new Promise((res) => canvas.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), 'image/png'));
