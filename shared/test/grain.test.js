import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { Graph } from '../core/graph.js';
import * as G from '../color/grade.js';
import { COLOR_TYPES, defaultGrade } from '../color/color-nodes.js';
import * as T from '../timeline/timeline.js';

const close = (a, b, eps = 1e-3) => a.every((v, i) => Math.abs(v - b[i]) < eps);

test('a default corrector leaves colour untouched', () => {
  const f = G.makeCorrector({});
  for (const c of [[0, 0, 0], [1, 1, 1], [0.2, 0.5, 0.9]]) assert.ok(close(f(c), c), JSON.stringify(f(c)));
});

test('lift moves shadows, gain moves highlights, gamma bends the middle', () => {
  const lift = G.makeCorrector({ liftM: 0.1 }), gain = G.makeCorrector({ gainM: -0.5 }), gam = G.makeCorrector({ gammaM: 0.5 });
  assert.ok(lift([0, 0, 0])[0] > 0.09 && Math.abs(lift([1, 1, 1])[0] - 1) < 1e-6);
  assert.ok(Math.abs(gain([1, 1, 1])[0] - 0.5) < 1e-6 && gain([0, 0, 0])[0] === 0);
  assert.ok(gam([0.5, 0.5, 0.5])[0] > 0.6 && gam([0, 0, 0])[0] === 0 && Math.abs(gam([1, 1, 1])[0] - 1) < 1e-6);
});

test('colour wheel offsets round-trip and do not change average brightness', () => {
  const rgb = G.wheelToRGB(0.3, -0.4, 0.25);
  assert.ok(Math.abs(rgb[0] + rgb[1] + rgb[2]) < 1e-9);
  assert.ok(close(G.rgbToWheel(rgb, 0.25), [0.3, -0.4], 1e-9));
});

test('curves are smooth, pass through their points and never overshoot', () => {
  const f = G.makeCurve([[0, 0], [0.25, 0.1], [0.75, 0.9], [1, 1]]);
  assert.ok(Math.abs(f(0.25) - 0.1) < 1e-9 && Math.abs(f(0.75) - 0.9) < 1e-9);
  let prev = -1;
  for (let x = 0; x <= 1; x += 0.01) { const y = f(x); assert.ok(y >= prev - 1e-9 && y >= 0 && y <= 1); prev = y; }
  assert.equal(G.makeCurve([[0, 0], [1, 1]]), null);
});

test('.cube files parse, apply and write back', () => {
  const ident = G.bakeLUT((c) => c, 5), text = G.toCube(ident, 5, 'id');
  const lut = G.parseCube(text);
  assert.equal(lut.size, 5);
  assert.ok(close(G.applyCube(lut, [0.33, 0.71, 0.05]), [0.33, 0.71, 0.05], 1e-5));
  const inv = G.parseCube(G.toCube(G.bakeLUT((c) => c.map((v) => 1 - v), 9), 9));
  assert.ok(close(G.applyCube(inv, [0.2, 0.4, 0.6]), [0.8, 0.6, 0.4], 1e-5));
  assert.throws(() => G.parseCube('LUT_3D_SIZE 4\n0 0 0\n'), /incomplete/);
});

test('an HSL key selects the chosen hue softly', () => {
  const p = { hueC: 0, hueW: 40, satLo: 0.1, soft: 0.1, lumLo: 0, lumHi: 1 };
  assert.ok(G.hslKey([0.9, 0.1, 0.1], p) > 0.99);
  assert.ok(G.hslKey([0.1, 0.1, 0.9], p) < 0.01);
  assert.ok(G.hslKey([0.5, 0.5, 0.5], p) < 0.01);
});

test('a grade node tree cooks to one colour function, serial and parallel', () => {
  const g = defaultGrade(new Graph(COLOR_TYPES));
  const corr = g.byId(g.disp);
  g.setParam(corr, 'gainM', -0.5);
  let fn = g.cookDisplay().result.fn;
  assert.ok(close(fn([1, 1, 1]), [0.5, 0.5, 0.5]));
  const src = g.nodes.find((n) => n.type === 'source'), mono = g.addNode('mono', 230, 160), mix = g.addNode('mix', 430, 100, { amount: 1 });
  mono.inputs[0] = src.id; mix.inputs = [corr.id, mono.id]; g.disp = mix.id; g.markDirty(mix);
  fn = g.cookDisplay().result.fn;
  const out = fn([1, 0, 0]);
  assert.ok(Math.abs(out[0] - out[1]) < 1e-9 && out[0] > 0.29 && out[0] < 0.31);
  const saved = JSON.stringify(g.toJSON()), g2 = new Graph(COLOR_TYPES);
  g2.load(saved);
  assert.ok(close(g2.cookDisplay().result.fn([1, 0, 0]), out));
});

const proj = () => {
  const p = T.newProject();
  p.fps = 25;
  p.media.push({ id: 'm1', kind: 'video', dur: 10, hasAudio: true, name: 'a.mp4' }, { id: 'm2', kind: 'video', dur: 4, hasAudio: false, name: 'b.mp4' }, { id: 'm3', kind: 'image', name: 'logo.png' });
  return p;
};

test('placing media makes linked video and audio clips; stills get five seconds', () => {
  const p = proj();
  const [v, a] = T.placeMedia(p, p.media[0], 0);
  assert.equal(v.dur, 250); assert.equal(a.track, 'A1'); assert.equal(v.link, a.link);
  const [s] = T.placeMedia(p, p.media[2], 250);
  assert.equal(s.dur, 125); assert.equal(T.duration(p), 375);
});

test('overwrite, split, trim and ripple keep clips consistent', () => {
  const p = proj();
  const [v] = T.placeMedia(p, p.media[0], 0);
  T.placeMedia(p, p.media[1], 50, 'V1'); // lands in the middle: splits the first clip
  const v1 = T.onTrack(p, 'V1');
  assert.deepEqual(v1.map((c) => [c.start, c.dur, c.in]), [[0, 50, 0], [50, 100, 0], [150, 100, 150]]);
  const made = T.split(p, v, 25);
  assert.equal(made.length, 2, 'split cuts the linked audio too');
  assert.equal(T.onTrack(p, 'A1').length, 2);
  // Trim the end of the first piece: never past its media, never below one frame.
  const first = T.onTrack(p, 'V1')[0];
  assert.equal(T.trim(p, first, 'end', -100), -24);
  assert.equal(first.dur, 1);
  // Ripple delete closes the gap on that track.
  const before = T.onTrack(p, 'V1').map((c) => c.start);
  T.remove(p, [first], true);
  assert.deepEqual(T.onTrack(p, 'V1').map((c) => c.start), before.slice(1).map((s) => s - 1));
});

test('dissolves draw the outgoing clip under the incoming one', () => {
  const p = proj();
  T.placeMedia(p, p.media[1], 0);
  const [b] = T.placeMedia(p, p.media[0], 100);
  b.trans = 20;
  const L = T.videoLayersAt(p, 110);
  assert.equal(L.length, 2);
  assert.equal(L[0].clip.media, 'm2'); assert.ok(L[1].alpha > 0.5 && L[1].alpha < 0.6);
  assert.equal(L[0].t, 99 / 25, 'outgoing clip holds its last real frame when it runs out of media');
});

test('the audio mix is a valid FFmpeg filter graph, one input per clip', () => {
  const p = proj();
  const [, a] = T.placeMedia(p, p.media[0], 10);
  a.fadeIn = 12; a.fadeOut = 25; a.volume = 0.8;
  const [, a2] = T.placeMedia(p, p.media[0], 300); // the same file twice gets two inputs
  a2.in = 50; a2.dur = 50;
  const mix = T.audioMix(p);
  assert.equal(mix.inputs.length, 2);
  assert.deepEqual(mix.inputs[1], { media: 'm1', ss: '2.000000', t: '2.000000' });
  assert.match(mix.filter, /adelay=400\|400/);
  assert.match(mix.filter, /amix=inputs=2.*atrim=duration=22\.000000\[aout\]$/);
  let ff = null;
  try { ff = createRequire(import.meta.url)('ffmpeg-static'); } catch (e) { /* not installed */ }
  if (!ff) return;
  // Run it for real, with a 10 s tone standing in for the file.
  const ins = mix.inputs.flatMap((x) => ['-ss', x.ss, '-t', x.t, '-f', 'lavfi', '-i', 'sine=f=440:d=10']);
  const out = execFileSync(ff, ['-hide_banner', '-f', 'lavfi', '-i', 'color=c=black:s=16x16:d=22', ...ins, '-filter_complex', mix.filter, '-map', '0:v', '-map', '[aout]', '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
});

test('FFmpeg file info parsing', () => {
  const M = createRequire(import.meta.url)('../../apps/grain/media.cjs');
  const text = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'x.mov':
  Duration: 00:01:02.50, start: 0.000000, bitrate: 50000 kb/s
  Stream #0:0[0x1](und): Video: prores (HQ) (apch / 0x68637061), yuv422p10le(tv, bt709, progressive), 3840x2160, 700000 kb/s, SAR 1:1 DAR 16:9, 23.98 fps, 23.98 tbr, 24k tbn (default)
  Stream #0:1[0x2](und): Audio: pcm_s24le (in24 / 0x34326E69), 48000 Hz, stereo, s32 (24 bit), 2304 kb/s (default)`;
  const i = M.parseInfo(text, '/v/x.mov');
  assert.equal(i.dur, 62.5); assert.equal(i.w, 3840); assert.equal(i.h, 2160); assert.equal(i.fps, 23.98);
  assert.equal(i.vcodec, 'prores'); assert.ok(i.hasAudio); assert.ok(i.needsProxy);
  const h = M.parseInfo(text.replace('prores (HQ)', 'h264 (High)'), '/v/x.mp4');
  assert.equal(h.needsProxy, false);
});
