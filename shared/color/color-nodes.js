// Node types for a colour grade, for the shared Graph in core/graph.js.
// Each node cooks to { fn } where fn maps the clip's original colour [r,g,b] to this node's output colour.
// Because every result is a function of the source pixel, serial and parallel trees both compose cleanly,
// and the output node's fn can be baked into one 3D LUT (see grade.js bakeLUT).

import { makeCorrector, hslKey, hueRotate, luma, applyCube } from './grade.js';

const ID = (c) => c;
const up = (ins, i = 0) => (ins[i] && ins[i].fn) || ID;
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export const COLOR_CATEGORIES = {
  src: { label: 'Source', color: '#7f8c93' },
  pri: { label: 'Primary', color: '#ff9f43' },
  sec: { label: 'Secondary', color: '#c77dff' },
  look: { label: 'Look', color: '#4cc9f0' },
  mix: { label: 'Combine', color: '#9be564' },
};

const wheel = (k, label) => [{ k, label, t: 'wheel', def: [0, 0, 0] }, { k: k + 'M', label: label + ' master', t: 'wheelm', def: 0 }];
const curve = (k, label) => ({ k, label, t: 'curve', def: [[0, 0], [1, 1]] });

export const LUT_OPTIONS = [['', 'None loaded']]; // filled in by the app as .cube files are loaded

export const COLOR_TYPES = {
  source: {
    label: 'Source', cat: 'src', ins: 0, help: 'The clip as it was shot',
    params: [], cook: () => ({ fn: ID }),
  },
  corrector: {
    label: 'Corrector', cat: 'pri', ins: 1, help: 'Wheels, contrast, saturation and curves',
    params: [
      ...wheel('lift', 'Lift'), ...wheel('gamma', 'Gamma'), ...wheel('gain', 'Gain'), ...wheel('offset', 'Offset'),
      { k: 'contrast', label: 'Contrast', t: 'float', def: 1, min: 0, max: 2.5 },
      { k: 'pivot', label: 'Contrast pivot', t: 'float', def: 0.435, min: 0, max: 1 },
      { k: 'sat', label: 'Saturation', t: 'float', def: 1, min: 0, max: 2.5 },
      { k: 'hue', label: 'Hue rotate (degrees)', t: 'float', def: 0, min: -180, max: 180 },
      { k: 'temp', label: 'Temperature (cool ↔ warm)', t: 'float', def: 0, min: -1, max: 1 },
      { k: 'tint', label: 'Tint (green ↔ magenta)', t: 'float', def: 0, min: -1, max: 1 },
      curve('curve', 'Master curve'), curve('curveR', 'Red curve'), curve('curveG', 'Green curve'), curve('curveB', 'Blue curve'),
    ],
    cook: (ins, p) => { const f = up(ins), c = makeCorrector(p); return { fn: (x) => c(f(x)) }; },
  },
  qualifier: {
    label: 'HSL Key', cat: 'sec', ins: 1, help: 'Picks a colour range and corrects only that',
    params: [
      { k: 'hueC', label: 'Hue centre (degrees)', t: 'float', def: 25, min: 0, max: 360 },
      { k: 'hueW', label: 'Hue width (degrees)', t: 'float', def: 40, min: 1, max: 360 },
      { k: 'satLo', label: 'Minimum saturation', t: 'float', def: 0.15, min: 0, max: 1 },
      { k: 'lumLo', label: 'Luminance low', t: 'float', def: 0, min: 0, max: 1 },
      { k: 'lumHi', label: 'Luminance high', t: 'float', def: 1, min: 0, max: 1 },
      { k: 'soft', label: 'Softness', t: 'float', def: 0.12, min: 0.001, max: 0.6 },
      { k: 'shift', label: 'Inside: hue shift', t: 'float', def: 0, min: -180, max: 180 },
      { k: 'ksat', label: 'Inside: saturation', t: 'float', def: 1, min: 0, max: 2.5 },
      { k: 'kgain', label: 'Inside: brightness', t: 'float', def: 1, min: 0, max: 2.5 },
      { k: 'invert', label: 'Invert key (correct everything else)', t: 'bool', def: false },
      { k: 'matte', label: 'Show the key as black and white', t: 'bool', def: false },
    ],
    cook: (ins, p) => {
      const f = up(ins);
      return {
        fn: (x) => {
          const c = f(x);
          let k = hslKey(c, p);
          if (p.invert) k = 1 - k;
          if (p.matte) return [k, k, k];
          let o = hueRotate(c, p.shift);
          const l = luma(o);
          o = o.map((v) => (l + (v - l) * p.ksat) * p.kgain);
          return mixc(c, o, k);
        },
      };
    },
  },
  lut: {
    label: 'LUT', cat: 'look', ins: 1, help: 'Applies a .cube look-up table',
    params: [
      { k: 'lut', label: 'LUT file', t: 'menu', def: '', opts: LUT_OPTIONS },
      { k: 'amount', label: 'Amount', t: 'float', def: 1, min: 0, max: 1 },
    ],
    cook: (ins, p, ctx) => {
      const f = up(ins), L = p.lut && ctx.luts && ctx.luts[p.lut];
      if (p.lut && !L) throw Error('LUT not loaded: ' + p.lut);
      if (!L) return { fn: f };
      return { fn: (x) => { const c = f(x); return mixc(c, applyCube(L, c), p.amount); } };
    },
  },
  mono: {
    label: 'Black & White', cat: 'look', ins: 1, help: 'Desaturates with a colour filter, like on film',
    params: [
      { k: 'r', label: 'Red filter', t: 'float', def: 0.3, min: -1, max: 2 },
      { k: 'g', label: 'Green filter', t: 'float', def: 0.59, min: -1, max: 2 },
      { k: 'b', label: 'Blue filter', t: 'float', def: 0.11, min: -1, max: 2 },
      { k: 'amount', label: 'Amount', t: 'float', def: 1, min: 0, max: 1 },
    ],
    cook: (ins, p) => {
      const f = up(ins), s = p.r + p.g + p.b || 1;
      return { fn: (x) => { const c = f(x), v = (c[0] * p.r + c[1] * p.g + c[2] * p.b) / s; return mixc(c, [v, v, v], p.amount); } };
    },
  },
  mix: {
    label: 'Mixer', cat: 'mix', ins: 2, inNames: ['A', 'B'], optionalInputs: true, help: 'Blends two branches of the tree',
    params: [{ k: 'amount', label: 'Amount of B', t: 'float', def: 0.5, min: 0, max: 1 }],
    cook: (ins, p) => { const a = up(ins, 0), b = up(ins, 1); return { fn: (x) => mixc(a(x), b(x), p.amount) }; },
  },
};

// A fresh grade: Source → Corrector, with the corrector as the output.
export function defaultGrade(graph) {
  graph.clear();
  const s = graph.addNode('source', 30, 60);
  const c = graph.addNode('corrector', 230, 60);
  c.inputs[0] = s.id;
  graph.disp = c.id; graph.sel = c.id;
  return graph;
}
