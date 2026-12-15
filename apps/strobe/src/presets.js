// Example scenes. Each one shows a different part of the tool and plays straight away.

function stage(s, { cam = [9, 6, 12], target, bg = '#14181b', floor = '#1c2226' } = {}) {
  s.settings.bg = bg;
  const fm = s.addMaterial({ color: floor, roughness: 0.85 }, 'Floor');
  s.add('floor', { params: { mat: fm.id } });
  s.add('light', { name: 'Key light', params: { kind: 'spot', pos: [6, 10, 6], rot: [-50, 40, 0], intensity: 260, angle: 40, soft: 0.6 } });
  s.add('light', { name: 'Fill light', params: { kind: 'area', pos: [-8, 5, 4], rot: [-20, -60, 0], intensity: 12, w: 6, h: 4, color: '#bcd7ff', shadows: false } });
  s.add('light', { name: 'Rim light', params: { kind: 'point', pos: [-3, 6, -8], intensity: 60, color: '#ffd2b0', shadows: false } });
  const c = s.add('camera', { params: { pos: cam, fov: 35 } });
  if (target) c.params.target = target.id;
  return c;
}
const key = (s, ent, k, pairs, i) => { for (const [f, v] of pairs) s.set(ent, k, v, f, { autokey: true, interp: i }); };

export function buildPreset(s, name) {
  s.clear();
  if (name === 'blank') {
    s.add('light', { name: 'Sun', params: { kind: 'sun', pos: [5, 10, 5], rot: [-55, 35, 0], intensity: 25 } });
    s.add('floor', {});
    return;
  }
  if (name === 'wave') {
    s.settings.end = 150;
    const coral = s.addMaterial({ color: '#2c3e48', roughness: 0.35, clearcoat: 0.6 }, 'Slate');
    const cl = s.add('cloner', { name: 'Grid', params: { mode: 'grid', grid: [14, 1, 14], size: [13, 0, 13], mat: coral.id, pos: [0, 1.1, 0] } });
    s.add('cube', { parent: cl.id, params: { size: [0.8, 0.8, 0.8], round: 0.3, segs: 3 } });
    const wave = s.add('wave', { name: 'Ripple', params: { P: [0, 0.7, 0], R: [20, 0, 0], freq: 2.5, speed: 0.6 } });
    const lift = s.add('plain', { name: 'Lift and colour', params: { P: [0, 1.5, 0], U: 0.35, colorOn: true, color: '#ff6b4a' } });
    const fld = s.add('sphereField', { name: 'Hot spot', parent: lift.id, params: { radius: 3.2, falloff: 0.8 } });
    const delay = s.add('delay', { name: 'Settle', params: { frames: 10, strength: 0.8 } });
    lift.params.fields = [fld.id];
    cl.params.effectors = [wave.id, lift.id, delay.id];
    key(s, fld, 'pos', [[0, [-7, 0, -7]], [75, [7, 0, 2]], [150, [-7, 0, -7]]]);
    stage(s, { cam: [12, 9, 13], target: cl });
    return;
  }
  if (name === 'title') {
    s.settings.end = 120;
    s.settings.bg = '#0d0f14';
    const gold = s.addMaterial({ color: '#f2c14e', metalness: 1, roughness: 0.25 }, 'Gold');
    const glow = s.addMaterial({ color: '#ff6b4a', emissive: '#ff3d1f', glow: 1.4 }, 'Glow');
    const ext = s.add('extrude', { name: 'Title', params: { depth: 0.5, bevel: 0.05, mat: gold.id, pos: [0, 1.6, 0] } });
    s.add('text', { parent: ext.id, params: { text: 'MOTION', size: 1.2 } });
    key(s, ext, 'rot', [[0, [0, -90, 0]], [45, [0, 0, 0]]], 'ease');
    key(s, ext, 'scl', [[0, [0.01, 0.01, 0.01]], [30, [1, 1, 1]]], 'ease');
    const sw = s.add('sweep', { name: 'Ribbon', params: { mat: glow.id, profileScale: 0.06, end: 0, segs: 400, pos: [0, 1.6, 0] } });
    s.add('circle', { parent: sw.id, params: { radius: 1 } });
    s.add('helix', { parent: sw.id, params: { r0: 4.2, r1: 4.2, height: 1.2, turns: 2, rot: [90, 0, 0] } });
    key(s, sw, 'end', [[10, 0], [80, 100]], 'ease');
    key(s, sw, 'start', [[70, 0], [120, 100]], 'ease');
    const cl = s.add('cloner', { name: 'Dots', params: { mode: 'radial', count: 48, radius: 5.2, plane: 'xy', pos: [0, 1.6, -1.5], mat: gold.id } });
    s.add('sphere', { parent: cl.id, params: { radius: 0.08, segs: 12 } });
    const rnd = s.add('random', { name: 'Shimmer', params: { mode: 'noise', P: [0.4, 0.4, 0.4], U: 1.5, speed: 1.2, nscale: 0.6 } });
    cl.params.effectors = [rnd.id];
    const cam = stage(s, { cam: [0, 2.4, 13], bg: '#0d0f14', floor: '#101218' });
    cam.params.fov = 40;
    key(s, cam, 'pos', [[0, [-3, 3.4, 14]], [120, [2.5, 2.0, 11]]], 'ease');
    cam.params.target = ext.id;
    return;
  }
  if (name === 'spiral') {
    s.settings.end = 180;
    s.settings.bg = '#07080c';
    const glow = s.addMaterial({ color: '#cfe9ff', emissive: '#2a9fd6', glow: 0.5, roughness: 0.3 }, 'Neon');
    const cl = s.add('cloner', { name: 'Spiral', params: { mode: 'linear', count: 140, offset: [0, 0.055, 0], stepRot: [0, 13.7, 0], mat: glow.id } });
    s.add('cube', { parent: cl.id, params: { size: [3.2, 0.06, 0.12], round: 0.5, segs: 2 } });
    const st = s.add('step', { name: 'Taper', params: { U: -0.75, ramp: 'ease', colorOn: true, color: '#ff4fb8' } });
    const w = s.add('wave', { name: 'Twist wave', params: { R: [0, 40, 0], freq: 1.5, speed: 0.4 } });
    cl.params.effectors = [st.id, w.id];
    key(s, cl, 'rot', [[0, [0, 0, 0]], [180, [0, 360, 0]]], 'linear');
    const look = s.add('null', { name: 'Look here', params: { pos: [0, 3.6, 0] } });
    stage(s, { cam: [9, 7, 11], target: look, bg: '#07080c', floor: '#0b0d12' });
    s.objects.find((o) => o.name === 'Key light').params.intensity = 80;
    return;
  }
  if (name === 'scatter') {
    s.settings.end = 120;
    const base = s.addMaterial({ color: '#29323a', roughness: 0.6 }, 'Rock');
    const spikes = s.addMaterial({ color: '#7ee08a', roughness: 0.4, clearcoat: 0.5 }, 'Spikes');
    const ball = s.add('sphere', { name: 'Planet', params: { radius: 2, segs: 48, mat: base.id, pos: [0, 2.4, 0] } });
    key(s, ball, 'rot', [[0, [0, 0, 0]], [120, [0, 120, 0]]], 'linear');
    const cl = s.add('cloner', { name: 'Spikes', parent: ball.id, params: { mode: 'object', count: 400, target: ball.id, align: true, seed: 3, mat: spikes.id } });
    s.add('cone', { parent: cl.id, params: { bottom: 0.06, height: 0.36, segs: 8, pos: [0, 0.18, 0] } });
    const rnd = s.add('random', { name: 'Vary', params: { U: 0.4, R: [12, 0, 12] } });
    const grow = s.add('plain', { name: 'Pulse', params: { U: 0.9, colorOn: true, color: '#ffd23f' } });
    const nf = s.add('noiseField', { parent: grow.id, params: { nscale: 0.9, speed: 0.8, contrast: 2.2 } });
    grow.params.fields = [nf.id];
    cl.params.effectors = [rnd.id, grow.id];
    // the cloner sits inside the planet so it spins with it: point it back at the planet's surface space
    cl.parent = ball.id;
    stage(s, { cam: [6, 5, 8], target: ball });
    return;
  }
}
