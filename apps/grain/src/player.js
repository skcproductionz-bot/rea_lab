// The viewer engine: a WebGL2 compositor that stacks video layers, each through its own grade LUT,
// and a player that keeps one media element per clip in sync with the timeline clock.

import { videoLayersAt, audioAt, duration } from '../../../shared/timeline/timeline.js';

const VS = `#version 300 es
in vec2 a; uniform vec4 rect; out vec2 uv;
void main(){ uv = a; gl_Position = vec4(mix(rect.xy, rect.zw, a), 0., 1.); }`;
const FS = `#version 300 es
precision highp float; precision highp sampler3D;
uniform sampler2D img; uniform sampler3D lut; uniform bool useLut; uniform float lutN; uniform float alpha;
in vec2 uv; out vec4 o;
void main(){
  vec3 c = texture(img, uv).rgb;
  if (useLut) { c = clamp(c, 0., 1.); c = texture(lut, c * (lutN - 1.) / lutN + .5 / lutN).rgb; }
  o = vec4(clamp(c, 0., 1.), alpha);
}`;

export class Compositor {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = (this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true }));
    if (!gl) throw Error('This computer does not support WebGL2');
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(o)); return o; };
    const p = (this.prog = gl.createProgram());
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS));
    gl.bindAttribLocation(p, 0, 'a'); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
    this.u = Object.fromEntries(['rect', 'img', 'lut', 'useLut', 'lutN', 'alpha'].map((k) => [k, gl.getUniformLocation(p, k)]));
    const buf = gl.createBuffer();
    this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    // A 1-texel identity stand-in, so the LUT sampler always has a 3D texture bound.
    this.noLut = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, this.noLut);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.texs = new WeakMap();   // media element -> texture
    this.luts = new Map();       // clip id -> { tex, key, n }
    this.fbos = new Map();       // "WxH" -> { fb, tex }
  }

  texFor(el) {
    const gl = this.gl;
    let t = this.texs.get(el);
    if (!t) {
      t = { tex: gl.createTexture(), uploaded: false };
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      this.texs.set(el, t);
    }
    const isVideo = el.tagName === 'VIDEO';
    if (isVideo ? el.readyState >= 2 : !t.uploaded && el.complete && el.naturalWidth) {
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el); t.uploaded = true; } catch (e) { /* frame not ready */ }
    }
    return t.uploaded ? t.tex : null;
  }

  setLUT(id, key, data, n) {
    const gl = this.gl;
    let L = this.luts.get(id);
    if (L && L.key === key) return;
    if (!L) { L = { tex: gl.createTexture() }; this.luts.set(id, L); }
    gl.bindTexture(gl.TEXTURE_3D, L.tex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_3D, k, v);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, n, n, n, 0, gl.RGBA, gl.FLOAT, data);
    Object.assign(L, { key, n });
  }
  dropLUT(id) { const L = this.luts.get(id); if (L) { this.gl.deleteTexture(L.tex); this.luts.delete(id); } }

  fbo(w, h) {
    const gl = this.gl, k = w + 'x' + h;
    let f = this.fbos.get(k);
    if (f) return f;
    f = { fb: gl.createFramebuffer(), tex: gl.createTexture(), w, h };
    gl.bindTexture(gl.TEXTURE_2D, f.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, f.tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.fbos.set(k, f);
    return f;
  }

  // layers: [{ el, w, h, alpha, clip, lut: bool }]. W x H is the project frame; target null = the canvas.
  draw(layers, W, H, target = null, { bypass = false } = {}) {
    const gl = this.gl;
    const tw = target ? target.w : this.canvas.width, th = target ? target.h : this.canvas.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, tw, th);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog); gl.bindVertexArray(this.vao);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const fa = W / H;
    for (const L of layers) {
      const tex = this.texFor(L.el);
      if (!tex || L.alpha <= 0) continue;
      const ma = (L.w || W) / (L.h || H), c = L.clip, s = c.scale ?? 1;
      const sx = (ma > fa ? 1 : ma / fa) * s, sy = (ma > fa ? fa / ma : 1) * s, cx = (c.x || 0) * 2, cy = (c.y || 0) * 2;
      gl.uniform4f(this.u.rect, cx - sx, cy - sy, cx + sx, cy + sy);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(this.u.img, 0);
      const lut = !bypass && this.luts.get(c.id);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_3D, lut ? lut.tex : this.noLut); gl.uniform1i(this.u.lut, 1);
      gl.uniform1i(this.u.useLut, lut ? 1 : 0); gl.uniform1f(this.u.lutN, lut ? lut.n : 2);
      gl.uniform1f(this.u.alpha, Math.min(1, L.alpha));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disable(gl.BLEND);
  }

  read(target) {
    const gl = this.gl, out = new Uint8Array(target.w * target.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
    gl.readPixels(0, 0, target.w, target.h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out;
  }
}

const waitFor = (el, ev, ms) => new Promise((res) => { const t = setTimeout(done, ms); function done() { clearTimeout(t); el.removeEventListener(ev, done); res(); } el.addEventListener(ev, done); });
const frameShown = (el, ms) => new Promise((res) => { if (!el.requestVideoFrameCallback) return res(); const t = setTimeout(res, ms); el.requestVideoFrameCallback(() => { clearTimeout(t); res(); }); });

export class Player {
  constructor(comp, { project, urlOf, onFrame = () => {}, onError = () => {} }) {
    Object.assign(this, { comp, project, urlOf, onFrame, onError });
    this.frame = 0; this.playing = false; this.bypass = false; this.loop = false;
    this.els = new Map();
    this.box = document.createElement('div');
    this.box.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;overflow:hidden;opacity:0;pointer-events:none';
    document.body.appendChild(this.box);
    this.dirty = true;
    const loop = () => { this.tick(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  get p() { return this.project(); }

  element(key, media, kind) {
    let e = this.els.get(key);
    const url = this.urlOf(media);
    if (e && e.url !== url) { this.release(key); e = null; }
    if (!e) {
      const el = kind === 'image' ? new Image() : document.createElement(kind === 'audio' ? 'audio' : 'video');
      if (kind !== 'image') { el.preload = 'auto'; el.playsInline = true; el.muted = kind === 'video'; }
      el.addEventListener(kind === 'image' ? 'load' : 'seeked', () => (this.dirty = true));
      if (kind === 'video') el.addEventListener('loadeddata', () => (this.dirty = true));
      el.addEventListener('error', () => this.onError(media, el.error));
      el.src = url;
      this.box.appendChild(el);
      e = { el, url, kind, used: 0 };
      this.els.set(key, e);
    }
    e.used = performance.now();
    return e.el;
  }
  release(key) { const e = this.els.get(key); if (!e) return; if (e.kind !== 'image') { e.el.pause(); e.el.removeAttribute('src'); e.el.load(); } e.el.remove(); this.els.delete(key); }
  forget(mediaId) { for (const [k] of this.els) if (k.endsWith(':' + mediaId)) this.release(k); }

  layerEls(f) {
    const out = [];
    for (const L of videoLayersAt(this.p, f)) {
      if (!L.media) continue;
      const img = L.media.kind === 'image';
      const el = this.element((img ? 'i:' : 'v' + L.clip.id + ':') + L.media.id, L.media, img ? 'image' : 'video');
      out.push({ ...L, el, w: L.media.w, h: L.media.h });
    }
    return out;
  }

  seek(f) { this.frame = Math.max(0, Math.min(Math.round(f), Math.max(0, duration(this.p) - 1))); if (this.playing) { this.t0 = performance.now(); this.f0 = this.frame; } this.dirty = true; this.onFrame(this.frame); }
  play() { if (this.playing) return; if (this.frame >= duration(this.p) - 1) this.frame = 0; this.playing = true; this.t0 = performance.now(); this.f0 = this.frame; this.dirty = true; }
  pause() { this.playing = false; this.frame = Math.round(this.frame); for (const e of this.els.values()) if (e.kind !== 'image') e.el.pause(); this.dirty = true; this.onFrame(this.frame); }
  toggle() { this.playing ? this.pause() : this.play(); }

  tick() {
    const p = this.p, fps = p.fps;
    if (this.playing) {
      const end = duration(p);
      this.frame = this.f0 + ((performance.now() - this.t0) / 1000) * fps;
      if (this.frame >= end) { if (this.loop && end > 0) { this.t0 = performance.now(); this.f0 = this.frame = 0; } else { this.frame = Math.max(0, end - 1); this.pause(); } }
      this.onFrame(Math.floor(this.frame));
    }
    if (!this.playing && !this.dirty) return;
    this.dirty = false;
    const f = Math.floor(this.frame), active = new Set();
    const layers = this.layerEls(f);
    for (const L of layers) {
      if (L.media.kind === 'image') continue;
      active.add(L.el);
      this.syncEl(L.el, L.t, 1);
    }
    for (const A of audioAt(p, f)) {
      if (!A.media) continue;
      const el = this.element('a' + A.clip.id + ':' + A.media.id, A.media, 'audio');
      active.add(el);
      el.volume = Math.max(0, Math.min(1, A.gain));
      if (this.playing) this.syncEl(el, A.t, 1); else el.pause();
    }
    // Look ahead so the next clip is already loaded and parked on its first frame when the cut arrives.
    if (this.playing) {
      for (const L of this.layerEls(f + Math.round(p.fps * 0.8))) {
        if (L.media.kind === 'image' || active.has(L.el)) continue;
        active.add(L.el);
        if (!L.el.paused) L.el.pause();
        if (Math.abs(L.el.currentTime - L.t) > 0.5) L.el.currentTime = Math.max(0, L.t - 0.8);
      }
    }
    for (const [k, e] of this.els) {
      if (e.kind === 'image' || active.has(e.el)) continue;
      if (!e.el.paused) e.el.pause();
      if (performance.now() - e.used > 20000) this.release(k);
    }
    this.lastLayers = layers;
    this.render();
  }

  syncEl(el, t, rate) {
    const fps = this.p.fps;
    if (this.playing) {
      if (el.paused) { el.currentTime = t; el.playbackRate = rate; el.play().catch(() => {}); }
      else if (Math.abs(el.currentTime - t) > 0.15) el.currentTime = t;
    } else {
      if (!el.paused) el.pause();
      const target = t + 0.25 / fps;
      if (Math.abs(el.currentTime - target) > 0.4 / fps) el.currentTime = target;
    }
  }

  render(target = null) {
    const p = this.p;
    this.comp.draw(this.lastLayers || [], p.width, p.height, target, { bypass: this.bypass });
  }

  // Export: positions every element exactly, then draws into an offscreen frame and reads the pixels.
  async renderExact(f, target) {
    const fps = this.p.fps, layers = this.layerEls(f);
    await Promise.all(layers.map(async (L) => {
      const el = L.el;
      if (L.media.kind === 'image') { if (!el.complete) await waitFor(el, 'load', 5000); return; }
      if (el.readyState < 1) await waitFor(el, 'loadedmetadata', 8000);
      el.pause();
      const target = Math.min(L.t + 0.25 / fps, Math.max(0, (el.duration || L.t) - 0.001));
      if (Math.abs(el.currentTime - target) > 1e-4 || el.readyState < 2) {
        const shown = frameShown(el, 250);
        el.currentTime = target;
        await waitFor(el, 'seeked', 8000);
        await shown;
      }
    }));
    this.comp.draw(layers, this.p.width, this.p.height, target, { bypass: false });
    return this.comp.read(target);
  }
}
