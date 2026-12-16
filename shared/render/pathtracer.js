// The progressive path tracer, running on the graphics card through three.js (WebGL 2).
//
// PathTracer: packs a scene once, then each call to sample() adds one more light path per pixel to a running
// sum held in a float texture. display() shows the average so far. Noise fades as samples pile up.
// LiveTrace: drives a PathTracer inside an interactive viewport. It restarts when the camera moves, rebuilds
// when the scene changes, and stops working once the image has converged so the laptop stays cool.

import * as THREE from 'three';
import { buildBVH } from './bvh.js';
import { packScene, signature, LIGHT_TEXELS } from './scene-pack.js';
import { VERT, TRACE_FRAG, DISPLAY_FRAG, TEX_W } from './shaders.js';

function dataTexture(data, texelsPerItem, count) {
  const texels = Math.max(1, count * texelsPerItem), rows = Math.ceil(texels / TEX_W);
  const buf = new Float32Array(TEX_W * rows * 4);
  buf.set(data.subarray(0, Math.min(data.length, buf.length)));
  const t = new THREE.DataTexture(buf, TEX_W, rows, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

// Interleave per-corner xyz (9 floats per triangle) into 3 RGBA texels, in BVH leaf order.
function cornerTexels(src, order, w) {
  const n = order.length, out = new Float32Array(n * 12);
  for (let i = 0; i < n; i++) {
    const s = order[i] * 9, o = i * 12;
    for (let k = 0; k < 3; k++) { out[o + k * 4] = src[s + k * 3]; out[o + k * 4 + 1] = src[s + k * 3 + 1]; out[o + k * 4 + 2] = src[s + k * 3 + 2]; }
    if (w) out[o + 3] = w[order[i]];
  }
  return out;
}

export class PathTracer {
  constructor(renderer, { bounces = 8, clamp = 12, aperture = 0, focus = 10 } = {}) {
    if (!renderer.capabilities.isWebGL2) throw new Error('The path tracer needs WebGL 2');
    this.renderer = renderer;
    this.opts = { bounces, clamp, aperture, focus, env: 0, background: new THREE.Color(0, 0, 0), transparent: false, exposure: 1, tone: 'auto' };
    this.samples = 0;
    this.frame = 0;
    this.stats = { tris: 0, nodes: 0, buildMs: 0 };
    const linear = renderer.extensions.has('OES_texture_float_linear');
    this.rtOpts = { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false, minFilter: THREE.NearestFilter, magFilter: linear ? THREE.LinearFilter : THREE.NearestFilter, generateMipmaps: false };
    this.rt = [new THREE.WebGLRenderTarget(1, 1, this.rtOpts), new THREE.WebGLRenderTarget(1, 1, this.rtOpts)];
    const empty = dataTexture(new Float32Array(4), 1, 1);
    this.traceMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: TRACE_FRAG, depthTest: false, depthWrite: false,
      uniforms: {
        uNodes: { value: empty }, uTri: { value: empty }, uNrm: { value: empty }, uCol: { value: empty }, uMat: { value: empty }, uLights: { value: empty }, uPrev: { value: null },
        uTriCount: { value: 0 }, uLightCount: { value: 0 }, uFrame: { value: 0 }, uBounces: { value: bounces },
        uHemiSky: { value: new THREE.Vector3() }, uHemiGround: { value: new THREE.Vector3() }, uBg: { value: new THREE.Vector3() },
        uBgAlpha: { value: 1 }, uEnv: { value: 0 }, uAperture: { value: 0 }, uFocus: { value: 10 }, uClamp: { value: clamp },
        uCamWorld: { value: new THREE.Matrix4() }, uProjInv: { value: new THREE.Matrix4() }, uRes: { value: new THREE.Vector2(1, 1) },
      },
    });
    this.displayMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: DISPLAY_FRAG, depthTest: false, depthWrite: false, transparent: false,
      uniforms: { uAccum: { value: null }, uSamples: { value: 1 }, uExposure: { value: 1 }, uTone: { value: 0 } },
    });
    const quad = new THREE.BufferGeometry();
    quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Mesh(quad, this.traceMat);
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.textures = [];
  }

  // Flatten the scene, build the BVH, and upload everything. Call again whenever the scene changes.
  setScene(root) {
    const t0 = performance.now();
    const s = packScene(root);
    const bvh = buildBVH(s.tris);
    for (const t of this.textures) t.dispose();
    const u = this.traceMat.uniforms;
    const nodes = dataTexture(bvh.nodes, 2, bvh.nodeCount);
    const tri = dataTexture(cornerTexels(s.tris, bvh.order, s.triMat), 3, s.triCount);
    const nrm = dataTexture(cornerTexels(s.normals, bvh.order), 3, s.triCount);
    const col = dataTexture(cornerTexels(s.colors, bvh.order), 3, s.triCount);
    const mat = dataTexture(s.materials, 4, s.materials.length / 16);
    const lights = dataTexture(s.lights, LIGHT_TEXELS, Math.max(1, s.lightCount));
    this.textures = [nodes, tri, nrm, col, mat, lights];
    u.uNodes.value = nodes; u.uTri.value = tri; u.uNrm.value = nrm; u.uCol.value = col; u.uMat.value = mat; u.uLights.value = lights;
    u.uTriCount.value = s.triCount; u.uLightCount.value = s.lightCount;
    u.uHemiSky.value.set(s.hemi[0], s.hemi[1], s.hemi[2]); u.uHemiGround.value.set(s.hemi[3], s.hemi[4], s.hemi[5]);
    this.stats = { tris: s.triCount, nodes: bvh.nodeCount, lights: s.lightCount, buildMs: Math.round(performance.now() - t0) };
    this.reset();
    return this.stats;
  }

  setSize(w, h) {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    if (this.rt[0].width === w && this.rt[0].height === h) return;
    for (const r of this.rt) r.setSize(w, h);
    this.reset();
  }

  reset() {
    const r = this.renderer, prev = r.getRenderTarget(), cc = r.getClearColor(new THREE.Color()), ca = r.getClearAlpha();
    r.setClearColor(0x000000, 0);
    for (const t of this.rt) { r.setRenderTarget(t); r.clear(true, false, false); }
    r.setRenderTarget(prev);
    r.setClearColor(cc, ca);
    this.samples = 0;
  }

  // Add `count` samples per pixel as seen from `camera`.
  sample(camera, count = 1) {
    const r = this.renderer, u = this.traceMat.uniforms, o = this.opts, prev = r.getRenderTarget();
    camera.updateMatrixWorld();
    u.uCamWorld.value.copy(camera.matrixWorld);
    u.uProjInv.value.copy(camera.projectionMatrixInverse);
    u.uRes.value.set(this.rt[0].width, this.rt[0].height);
    u.uBounces.value = o.bounces; u.uClamp.value = o.clamp; u.uEnv.value = o.env;
    u.uAperture.value = o.aperture; u.uFocus.value = o.focus;
    u.uBg.value.set(o.transparent ? 0 : o.background.r, o.transparent ? 0 : o.background.g, o.transparent ? 0 : o.background.b);
    u.uBgAlpha.value = o.transparent ? 0 : 1;
    this.quad.material = this.traceMat;
    for (let i = 0; i < count; i++) {
      u.uPrev.value = this.rt[0].texture;
      u.uFrame.value = this.frame++;
      r.setRenderTarget(this.rt[1]);
      r.render(this.quadScene, this.quadCam);
      this.rt.reverse();
      this.samples++;
    }
    r.setRenderTarget(prev);
  }

  // Draw the average so far, tone mapped, into `target` (null means the canvas).
  display(target = null) {
    const r = this.renderer, u = this.displayMat.uniforms, o = this.opts, prev = r.getRenderTarget();
    u.uAccum.value = this.rt[0].texture;
    u.uSamples.value = this.samples;
    u.uExposure.value = o.exposure * (r.toneMapping === THREE.NoToneMapping ? 1 : r.toneMappingExposure);
    u.uTone.value = o.tone === 'aces' || (o.tone === 'auto' && r.toneMapping === THREE.ACESFilmicToneMapping) ? 1 : 0;
    this.quad.material = this.displayMat;
    r.setRenderTarget(target);
    r.render(this.quadScene, this.quadCam);
    r.setRenderTarget(prev);
  }

  // Takes background, environment strength and transparency from the scene, so it matches the raster look.
  matchScene(scene) {
    const o = this.opts;
    if (scene.background?.isColor) o.background.copy(scene.background);
    o.transparent = !scene.background;
    o.env = scene.environment ? scene.environmentIntensity ?? 1 : 0;
  }

  dispose() {
    for (const t of this.textures) t.dispose();
    for (const r of this.rt) r.dispose();
    this.traceMat.dispose(); this.displayMat.dispose(); this.quad.geometry.dispose();
  }
}

// Renders a finished frame off screen: `samples` paths per pixel at w × h. Yields to the UI between batches
// and reports progress. Returns a canvas.
export async function renderFrame(renderer, scene, camera, { w, h, samples = 256, transparent = false, onProgress, isCancelled, bounces = 8 } = {}) {
  const pt = new PathTracer(renderer, { bounces });
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(w, h, false);
    pt.setScene(scene);
    pt.matchScene(scene);
    if (transparent) pt.opts.transparent = true;
    pt.setSize(w, h);
    const batch = Math.max(1, Math.round(4e6 / (w * h)));
    while (pt.samples < samples) {
      if (isCancelled?.()) break;
      pt.sample(camera, Math.min(batch, samples - pt.samples));
      // Reading one pixel back makes the browser wait for the GPU, so the UI stays responsive between batches.
      renderer.readRenderTargetPixels(pt.rt[0], 0, 0, 1, 1, new Float32Array(4));
      onProgress?.(pt.samples / samples, pt);
      await new Promise((r) => setTimeout(r, 0));
    }
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    pt.display(null);
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    out.getContext('2d').drawImage(renderer.domElement, 0, 0, w, h);
    return out;
  } finally { pt.dispose(); }
}

export class LiveTrace {
  constructor(renderer, { maxSamples = 1024, settleMs = 250, scale = 1 } = {}) {
    this.renderer = renderer;
    this.pt = new PathTracer(renderer);
    Object.assign(this, { maxSamples, settleMs, scale });
    this.sig = null; this.packedSig = null; this.changedAt = 0; this.camKey = ''; this.onStatus = null;
  }

  get samples() { return this.pt.samples; }

  // Call every animation frame in place of renderer.render(scene, camera). Returns false when the caller
  // should draw the normal raster view this frame (the scene is still being edited).
  render(scene, camera) {
    const now = performance.now(), sig = signature(scene);
    if (sig !== this.sig) { this.sig = sig; this.changedAt = now; }
    if (sig !== this.packedSig) {
      if (now - this.changedAt < this.settleMs && this.packedSig !== null) { this.status('Updating…'); return false; }
      this.pt.setScene(scene);
      this.packedSig = sig;
    }
    this.pt.matchScene(scene);
    const r = this.renderer, size = r.getDrawingBufferSize(new THREE.Vector2()), pr = r.getPixelRatio();
    this.pt.setSize((size.x / pr) * this.scale, (size.y / pr) * this.scale);
    camera.updateMatrixWorld();
    const key = camera.matrixWorld.elements.join(',') + camera.projectionMatrix.elements.join(',');
    if (key !== this.camKey) { this.camKey = key; this.pt.reset(); }
    // GPU work is asynchronous, so pace by the real frame interval: more samples per frame while frames stay
    // quick, fewer when they slow down. The first few frames after a reset use one sample for snappy orbiting.
    const dt = now - (this.lastFrame || now);
    this.lastFrame = now;
    if (this.pt.samples < 8) this.spf = 1;
    else if (dt < 22) this.spf = Math.min((this.spf || 1) + 1, 16);
    else if (dt > 40) this.spf = Math.max((this.spf || 1) - 1, 1);
    if (this.pt.samples < this.maxSamples) this.pt.sample(camera, Math.min(this.spf || 1, this.maxSamples - this.pt.samples));
    this.pt.display(null);
    this.status(`${this.pt.samples}${this.pt.samples >= this.maxSamples ? ' (done)' : ''} samples · ${this.pt.stats.tris.toLocaleString()} triangles`);
    return true;
  }

  status(text) { if (text !== this.lastStatus) { this.lastStatus = text; this.onStatus?.(text); } }
  invalidate() { this.packedSig = null; }
  dispose() { this.pt.dispose(); }
}
