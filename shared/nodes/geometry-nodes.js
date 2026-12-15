// The procedural geometry node library. Each entry is a node type for core/graph.js.

import * as THREE from 'three';
import * as G from '../core/geometry.js';
import { hash, fbm, rng } from '../core/noise.js';
import { runScript } from '../core/script.js';

const D2R = Math.PI / 180;
const f = (k, label, def, min, max, step) => ({ k, label, t: 'float', def, min, max, step });
const n = (k, label, def, min, max) => ({ k, label, t: 'int', def, min, max });
const v3 = (k, label, def) => ({ k, label, t: 'vec3', def });
const b = (k, label, def) => ({ k, label, t: 'bool', def });

function applyMatrix(g, m) {
  return G.transform(g, m.elements, new THREE.Matrix3().getNormalMatrix(m).elements);
}
const translate = (t) => new THREE.Matrix4().makeTranslation(t[0], t[1], t[2]);

export const CATEGORIES = {
  gen: { label: 'Generate', color: '#3d7bd9' },
  mod: { label: 'Modify', color: '#d98a3d' },
  pts: { label: 'Points', color: '#9a6ad9' },
  sim: { label: 'Simulate', color: '#d9523d' },
  util: { label: 'Utility', color: '#56656d' },
};

export const NODE_TYPES = {
  box: {
    label: 'Box', cat: 'gen', ins: 0, help: 'A cube with an even number of divisions on every face.',
    params: [v3('size', 'Size', [1, 1, 1]), n('div', 'Divisions', 1, 1, 30), v3('t', 'Center', [0, 0, 0])],
    cook: (i, p) => applyMatrix(G.box(p.size, p.div), translate(p.t)),
  },
  sphere: {
    label: 'Sphere', cat: 'gen', ins: 0, help: 'A latitude and longitude sphere.',
    params: [f('r', 'Radius', 0.5, 0.01, 5), n('rows', 'Rows', 12, 3, 100), n('cols', 'Columns', 24, 3, 200), v3('t', 'Center', [0, 0, 0])],
    cook: (i, p) => applyMatrix(G.sphere(p.r, p.rows, p.cols), translate(p.t)),
  },
  grid: {
    label: 'Grid', cat: 'gen', ins: 0, help: 'A flat grid of quads on the ground plane.',
    params: [f('sx', 'Size X', 10, 0.1, 100), f('sz', 'Size Z', 10, 0.1, 100), n('rows', 'Rows', 40, 2, 400), n('cols', 'Columns', 40, 2, 400)],
    cook: (i, p) => G.grid(p.sx, p.sz, p.rows, p.cols),
  },
  torus: {
    label: 'Torus', cat: 'gen', ins: 0, help: 'A ring.',
    params: [f('R', 'Ring radius', 1, 0.01, 10), f('r', 'Tube radius', 0.3, 0.01, 5), n('rows', 'Rows', 32, 3, 200), n('cols', 'Columns', 16, 3, 100)],
    cook: (i, p) => G.torus(p.R, p.r, p.rows, p.cols),
  },
  tube: {
    label: 'Tube', cat: 'gen', ins: 0, help: 'An open or capped cylinder.',
    params: [f('r', 'Radius', 0.5, 0.01, 10), f('h', 'Height', 2, 0.01, 20), n('rows', 'Rows', 8, 2, 200), n('cols', 'Columns', 24, 3, 200), b('caps', 'End caps', true)],
    cook: (i, p) => G.tube(p.r, p.h, p.rows, p.cols, p.caps),
  },
  line: {
    label: 'Line', cat: 'gen', ins: 0, help: 'Points along a straight line, with no polygons.',
    params: [f('len', 'Length', 3, 0.01, 50), n('n', 'Points', 20, 2, 2000), v3('dir', 'Direction', [0, 1, 0])],
    cook: (i, p) => G.line(p.len, p.n, p.dir),
  },
  transform: {
    label: 'Transform', cat: 'mod', ins: 1, help: 'Move, rotate and scale.',
    params: [v3('t', 'Translate', [0, 0, 0]), v3('r', 'Rotate', [0, 0, 0]), v3('s', 'Scale', [1, 1, 1]), f('u', 'Uniform scale', 1, 0, 10)],
    cook: ([g], p) => {
      const m = new THREE.Matrix4().compose(new THREE.Vector3(...p.t),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(p.r[0] * D2R, p.r[1] * D2R, p.r[2] * D2R)),
        new THREE.Vector3(p.s[0] * p.u, p.s[1] * p.u, p.s[2] * p.u));
      return applyMatrix(g.clone(), m);
    },
  },
  noise: {
    label: 'Noise', cat: 'mod', ins: 1, help: 'Pushes points along their normals (or straight up) with layered Perlin noise. Raise Animate to make it move over time.',
    params: [f('amp', 'Amplitude', 0.3, 0, 5), f('freq', 'Frequency', 1, 0.01, 20), n('oct', 'Octaves', 4, 1, 8), v3('off', 'Offset', [0, 0, 0]),
      { k: 'mode', label: 'Direction', t: 'menu', def: 'normal', opts: [['normal', 'Along normal'], ['up', 'Straight up'], ['xyz', 'All directions']] },
      f('anim', 'Animate speed', 0, 0, 5)],
    time: (p) => p.anim > 0,
    cook: ([g], p, c) => {
      const o = g.clone();
      if (p.mode === 'normal' && !o.attrs.N) G.computeNormals(o);
      const P = o.attrs.P.data, N = o.attrs.N?.data, t = c.time * p.anim;
      for (let i = 0; i < o.np; i++) {
        const x = P[i * 3] * p.freq + p.off[0], y = P[i * 3 + 1] * p.freq + p.off[1], z = P[i * 3 + 2] * p.freq + p.off[2] + t;
        if (p.mode === 'xyz') {
          P[i * 3] += p.amp * fbm(x, y, z, p.oct); P[i * 3 + 1] += p.amp * fbm(x + 31, y, z, p.oct); P[i * 3 + 2] += p.amp * fbm(x, y + 57, z, p.oct);
        } else {
          const d = p.amp * fbm(x, y, z, p.oct);
          if (p.mode === 'up') P[i * 3 + 1] += d;
          else { P[i * 3] += N[i * 3] * d; P[i * 3 + 1] += N[i * 3 + 1] * d; P[i * 3 + 2] += N[i * 3 + 2] * d; }
        }
      }
      if (o.attrs.N) G.computeNormals(o);
      return o;
    },
  },
  color: {
    label: 'Color', cat: 'mod', ins: 1, help: 'Sets the Cd colour attribute on every point.',
    params: [{ k: 'mode', label: 'Mode', t: 'menu', def: 'const', opts: [['const', 'One colour'], ['ramp', 'Gradient by height'], ['rand', 'Random per point']] },
      { k: 'c1', label: 'Colour', t: 'color', def: '#c8b08a' }, { k: 'c2', label: 'Top colour (gradient)', t: 'color', def: '#f4f1ea' }, n('seed', 'Seed (random)', 1, 0, 999)],
    cook: ([g], p) => {
      const o = g.clone(), a = o.ensure('Cd', 3, 1), c1 = new THREE.Color(p.c1), c2 = new THREE.Color(p.c2), { lo, hi } = o.bounds, P = o.attrs.P.data;
      for (let i = 0; i < o.np; i++) {
        let c = c1;
        if (p.mode === 'ramp') c = c1.clone().lerp(c2, (P[i * 3 + 1] - lo[1]) / (hi[1] - lo[1] || 1));
        else if (p.mode === 'rand') c = new THREE.Color().setHSL(hash(i + p.seed * 977), 0.55, 0.55);
        a.data[i * 3] = c.r; a.data[i * 3 + 1] = c.g; a.data[i * 3 + 2] = c.b;
      }
      return o;
    },
  },
  scatter: {
    label: 'Scatter', cat: 'pts', ins: 1, help: 'Random points spread over the surface, weighted by polygon area. Each point gets the surface normal N.',
    params: [n('count', 'Count', 200, 1, 100000), n('seed', 'Seed', 1, 0, 9999)],
    cook: ([g], p) => {
      const P = g.attrs.P.data, tris = [], cum = [];
      let tot = 0;
      const a = new THREE.Vector3(), b2 = new THREE.Vector3(), c = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
      for (const pr of g.prims) for (let k = 1; k < pr.length - 1; k++) {
        a.fromArray(P, pr[0] * 3); b2.fromArray(P, pr[k] * 3); c.fromArray(P, pr[k + 1] * 3);
        const ar = e1.subVectors(b2, a).cross(e2.subVectors(c, a)).length() / 2;
        if (ar <= 0) continue;
        tot += ar; tris.push([pr[0], pr[k], pr[k + 1]]); cum.push(tot);
      }
      const o = new G.Geo(), R = rng(p.seed + 1), Nd = [], C = g.attrs.Cd, Cd = C ? [] : null;
      if (!tris.length) {
        for (let i = 0; i < Math.min(p.count, g.np); i++) { const j = Math.floor(R() * g.np); o.addPoint(P[j * 3], P[j * 3 + 1], P[j * 3 + 2]); }
        return o;
      }
      for (let s = 0; s < p.count; s++) {
        const t = R() * tot;
        let lo = 0, hi = cum.length - 1;
        while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < t) lo = m + 1; else hi = m; }
        const [i0, i1, i2] = tris[lo];
        let u = R(), v = R();
        if (u + v > 1) { u = 1 - u; v = 1 - v; }
        const w = 1 - u - v;
        o.addPoint(P[i0 * 3] * w + P[i1 * 3] * u + P[i2 * 3] * v, P[i0 * 3 + 1] * w + P[i1 * 3 + 1] * u + P[i2 * 3 + 1] * v, P[i0 * 3 + 2] * w + P[i1 * 3 + 2] * u + P[i2 * 3 + 2] * v);
        a.fromArray(P, i0 * 3); b2.fromArray(P, i1 * 3); c.fromArray(P, i2 * 3);
        e1.subVectors(b2, a).cross(e2.subVectors(c, a)).normalize();
        Nd.push(e1.x, e1.y, e1.z);
        if (Cd) for (let k = 0; k < 3; k++) Cd.push(C.data[i0 * 3 + k] * w + C.data[i1 * 3 + k] * u + C.data[i2 * 3 + k] * v);
      }
      o.attrs.N = { size: 3, data: Nd };
      if (Cd) o.attrs.Cd = { size: 3, data: Cd };
      return o;
    },
  },
  randomize: {
    label: 'Randomize', cat: 'pts', ins: 1, help: 'Gives each point a random value for one attribute, such as pscale for random sizes on Copy to Points.',
    params: [{ k: 'attr', label: 'Attribute', t: 'text', def: 'pscale' }, f('min', 'Min', 0.5, -10, 10), f('max', 'Max', 1.5, -10, 10), n('seed', 'Seed', 1, 0, 9999)],
    cook: ([g], p) => {
      const o = g.clone(), name = (p.attr || 'pscale').replace(/\W/g, '') || 'pscale', a = o.ensure(name, 1, 0);
      for (let i = 0; i < o.np; i++) a.data[i] = p.min + (p.max - p.min) * hash(i * 1.37 + p.seed * 101.3);
      return o;
    },
  },
  copy: {
    label: 'Copy to Points', cat: 'pts', ins: 2, inNames: ['Shape', 'Points'],
    help: "Stamps the shape (first input) onto every point of the second input. Uses each point's pscale for size, N to aim the shape's up axis, and Cd for colour.",
    params: [f('scale', 'Scale', 1, 0, 10), b('orient', 'Aim up axis along N', true), f('spin', 'Random spin (degrees)', 180, 0, 360), n('seed', 'Seed', 1, 0, 9999)],
    cook: ([src, pts], p) => {
      if (!pts) throw Error('Connect points to the second input');
      if (pts.np * src.np > 3e6) throw Error('Too much geometry: ' + pts.np + ' copies of ' + src.np + ' points');
      const out = [], PP = pts.attrs.P.data, ps = pts.attrs.pscale?.data, N = pts.attrs.N?.data, Cd = pts.attrs.Cd?.data;
      const up = new THREE.Vector3(0, 1, 0), nv = new THREE.Vector3(), q = new THREE.Quaternion(), q2 = new THREE.Quaternion(), m = new THREE.Matrix4(), s = new THREE.Vector3(), t = new THREE.Vector3();
      for (let i = 0; i < pts.np; i++) {
        const sc = p.scale * (ps ? ps[i] : 1);
        q.identity();
        if (p.orient && N) { nv.fromArray(N, i * 3).normalize(); q.setFromUnitVectors(up, nv); }
        if (p.spin) { q2.setFromAxisAngle(up, (hash(i * 7.13 + p.seed) * 2 - 1) * p.spin * D2R); q.multiply(q2); }
        m.compose(t.fromArray(PP, i * 3), q, s.set(sc, sc, sc));
        const c = applyMatrix(src.clone(), m);
        if (Cd) { const a = c.ensure('Cd', 3, 1); for (let k = 0; k < c.np; k++) { a.data[k * 3] *= Cd[i * 3]; a.data[k * 3 + 1] *= Cd[i * 3 + 1]; a.data[k * 3 + 2] *= Cd[i * 3 + 2]; } }
        out.push(c);
      }
      return G.merge(out);
    },
  },
  merge: {
    label: 'Merge', cat: 'util', ins: 4, optionalInputs: true, help: 'Combines up to four inputs into one geometry.', params: [],
    cook: (ins) => G.merge(ins.filter(Boolean)),
  },
  script: {
    label: 'Point Script', cat: 'pts', ins: 1, help: 'Runs your code once per point. See the help for the language.',
    params: [{ k: 'code', label: 'Code', t: 'code', def: '// Runs once per point\n@P.y += sin(@P.x * 3 + @Time * 2) * 0.2;\n@Cd = vec(0.2, fit(@P.y, -0.5, 0.5, 0.3, 1), 0.9);' }],
    time: (p) => /@(Time|Frame)/.test(p.code),
    cook: ([g], p, c) => runScript(g, p.code, c),
  },
  particles: {
    label: 'Particles', cat: 'sim', ins: 1,
    help: 'A particle solver. Emits from the input points each frame, then applies velocity, gravity, drag and a ground bounce. Cooks frame by frame from frame 1.',
    params: [n('rate', 'Births per frame', 20, 0, 2000), f('life', 'Life (seconds)', 3, 0.1, 30), v3('vel', 'Start velocity', [0, 4, 0]), f('spread', 'Random spread', 1.5, 0, 20),
      f('nspeed', 'Speed along N', 0, 0, 20), v3('grav', 'Gravity', [0, -9.8, 0]), f('drag', 'Drag', 0.2, 0, 5), f('bounce', 'Ground bounce', 0.5, 0, 1), n('seed', 'Seed', 1, 0, 9999)],
    time: () => true,
    cook: ([g], p, c, node) => simParticles(g, p, c, node),
  },
};

// The solver keeps its own state on the node and steps it one frame at a time.
function simParticles(src, p, c, node) {
  let S = node._sim;
  const dt = 1 / (c.fps || 24);
  if (!S || S.ver !== node.ver || c.frame < S.frame) S = node._sim = { ver: node.ver, frame: 0, P: [], v: [], age: [], life: [], id: [], next: 0, R: rng(p.seed + 3) };
  const SP = src.attrs.P.data, SN = src.attrs.N?.data;
  while (S.frame < c.frame) {
    S.frame++;
    const R = S.R;
    for (let k = 0; k < p.rate && src.np; k++) {
      const j = Math.floor(R() * src.np);
      S.P.push(SP[j * 3], SP[j * 3 + 1], SP[j * 3 + 2]);
      let vx = p.vel[0] + (R() * 2 - 1) * p.spread, vy = p.vel[1] + (R() * 2 - 1) * p.spread, vz = p.vel[2] + (R() * 2 - 1) * p.spread;
      if (SN && p.nspeed) { vx += SN[j * 3] * p.nspeed; vy += SN[j * 3 + 1] * p.nspeed; vz += SN[j * 3 + 2] * p.nspeed; }
      S.v.push(vx, vy, vz); S.age.push(0); S.life.push(p.life * (0.7 + 0.6 * R())); S.id.push(S.next++);
    }
    const k = 1 - Math.min(p.drag * dt, 1), P = [], v = [], age = [], life = [], id = [];
    for (let i = 0; i < S.age.length; i++) {
      const a = S.age[i] + dt;
      if (a > S.life[i]) continue;
      let vx = (S.v[i * 3] + p.grav[0] * dt) * k, vy = (S.v[i * 3 + 1] + p.grav[1] * dt) * k, vz = (S.v[i * 3 + 2] + p.grav[2] * dt) * k;
      const x = S.P[i * 3] + vx * dt, z = S.P[i * 3 + 2] + vz * dt;
      let y = S.P[i * 3 + 1] + vy * dt;
      if (p.bounce > 0 && y < 0) { y = -y * p.bounce; vy = -vy * p.bounce; vx *= 0.9; vz *= 0.9; }
      P.push(x, y, z); v.push(vx, vy, vz); age.push(a); life.push(S.life[i]); id.push(S.id[i]);
    }
    Object.assign(S, { P, v, age, life, id });
  }
  const o = new G.Geo();
  o.np = S.age.length;
  o.attrs = {
    P: { size: 3, data: S.P.slice() }, v: { size: 3, data: S.v.slice() }, age: { size: 1, data: S.age.slice() },
    id: { size: 1, data: S.id.slice() }, pscale: { size: 1, data: S.age.map((a, i) => 1 - a / S.life[i]) },
  };
  return o;
}
