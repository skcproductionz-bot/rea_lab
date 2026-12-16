// Every kind of object Strobe knows: its menu, its settings (with defaults) and how it behaves.
// Param kinds: float int vec3 color bool menu text ref (one object) refs (a list of objects) mat (a material).

const XFORM = [
  { k: 'pos', t: 'vec3', label: 'Position', def: [0, 0, 0], step: 0.1 },
  { k: 'rot', t: 'vec3', label: 'Rotation (degrees)', def: [0, 0, 0], step: 1 },
  { k: 'scl', t: 'vec3', label: 'Scale', def: [1, 1, 1], step: 0.05 },
];
const MAT = { k: 'mat', t: 'mat', label: 'Material', def: '' };
const f = (k, label, def, min, max, extra = {}) => ({ k, t: 'float', label, def, min, max, ...extra });
const i = (k, label, def, min, max, extra = {}) => ({ k, t: 'int', label, def, min, max, ...extra });

const EFFECT = [
  f('strength', 'Strength', 1, 0, 1),
  { k: 'fields', t: 'refs', label: 'Fields (none ticked = everywhere)', def: [], of: 'field' },
  { k: 'P', t: 'vec3', label: 'Move by', def: [0, 0, 0], step: 0.1 },
  { k: 'R', t: 'vec3', label: 'Rotate by (degrees)', def: [0, 0, 0], step: 1 },
  f('U', 'Grow by (uniform scale)', 0, -1, 3),
  { k: 'S', t: 'vec3', label: 'Grow by per axis', def: [0, 0, 0], step: 0.05 },
  { k: 'colorOn', t: 'bool', label: 'Colour the clones', def: false },
  { k: 'color', t: 'color', label: 'Colour', def: '#ff6b4a' },
];
const FIELD = [
  ...XFORM,
  f('falloff', 'Soft edge', 0.5, 0, 1),
  { k: 'invert', t: 'bool', label: 'Invert', def: false },
];

export const CATEGORIES = [
  ['primitive', 'Shapes', '#8fb3c4'],
  ['spline', 'Splines', '#c9a3ff'],
  ['generator', 'Generators', '#7ee08a'],
  ['effector', 'Effectors', '#ff8f6b'],
  ['field', 'Fields', '#ffd23f'],
  ['scene', 'Scene', '#c7ced2'],
];

export const TYPES = {
  // ---- shapes ----
  cube: { cat: 'primitive', label: 'Cube', params: [...XFORM, MAT, { k: 'size', t: 'vec3', label: 'Size', def: [2, 2, 2], step: 0.1 }, f('round', 'Rounded corners', 0, 0, 1), i('segs', 'Corner segments', 4, 1, 12)] },
  sphere: { cat: 'primitive', label: 'Sphere', params: [...XFORM, MAT, f('radius', 'Radius', 1, 0.01, 20), i('segs', 'Segments', 32, 3, 128)] },
  cylinder: { cat: 'primitive', label: 'Cylinder', params: [...XFORM, MAT, f('radius', 'Radius', 1, 0.01, 20), f('height', 'Height', 2, 0.01, 40), i('segs', 'Segments', 32, 3, 128), { k: 'caps', t: 'bool', label: 'Caps', def: true }] },
  cone: { cat: 'primitive', label: 'Cone', params: [...XFORM, MAT, f('bottom', 'Bottom radius', 1, 0, 20), f('top', 'Top radius', 0, 0, 20), f('height', 'Height', 2, 0.01, 40), i('segs', 'Segments', 32, 3, 128)] },
  torus: { cat: 'primitive', label: 'Torus', params: [...XFORM, MAT, f('ring', 'Ring radius', 1, 0.01, 20), f('pipe', 'Pipe radius', 0.3, 0.01, 10), i('segs', 'Segments', 48, 3, 200)] },
  plane: { cat: 'primitive', label: 'Plane', params: [...XFORM, MAT, f('w', 'Width', 4, 0.01, 100), f('h', 'Depth', 4, 0.01, 100), i('segs', 'Segments', 1, 1, 100)] },
  capsule: { cat: 'primitive', label: 'Capsule', params: [...XFORM, MAT, f('radius', 'Radius', 0.5, 0.01, 10), f('height', 'Height', 1, 0, 20)] },
  null: { cat: 'primitive', label: 'Null (group)', params: [...XFORM, MAT] },

  // ---- splines (drawn in the XY plane unless noted) ----
  circle: { cat: 'spline', label: 'Circle', params: [...XFORM, f('radius', 'Radius', 1, 0.01, 20)] },
  rectangle: { cat: 'spline', label: 'Rectangle', params: [...XFORM, f('w', 'Width', 2, 0.01, 40), f('h', 'Height', 2, 0.01, 40), f('round', 'Rounding', 0, 0, 1)] },
  star: { cat: 'spline', label: 'Star', params: [...XFORM, i('points', 'Points', 5, 2, 64), f('outer', 'Outer radius', 1, 0.01, 20), f('inner', 'Inner radius', 0.45, 0.01, 20)] },
  polygon: { cat: 'spline', label: 'Polygon', params: [...XFORM, i('sides', 'Sides', 6, 3, 64), f('radius', 'Radius', 1, 0.01, 20)] },
  helix: { cat: 'spline', label: 'Helix', params: [...XFORM, f('r0', 'Start radius', 1, 0, 20), f('r1', 'End radius', 1, 0, 20), f('height', 'Height', 4, 0, 40), f('turns', 'Turns', 3, 0.1, 50)] },
  text: { cat: 'spline', label: 'Text', params: [...XFORM, { k: 'text', t: 'text', label: 'Text', def: 'STROBE' }, f('size', 'Size', 1, 0.05, 20), { k: 'font', t: 'menu', label: 'Font', def: 'sansBold', opts: [['sansBold', 'Sans bold'], ['sans', 'Sans'], ['serifBold', 'Serif bold']] }, { k: 'align', t: 'menu', label: 'Align', def: 'center', opts: [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']] }] },

  // ---- generators ----
  cloner: {
    cat: 'generator', label: 'Cloner', wraps: true, help: 'Copies its children. Tick effectors below to change the clones.',
    params: [...XFORM, MAT,
      { k: 'mode', t: 'menu', label: 'Mode', def: 'grid', opts: [['linear', 'Linear'], ['grid', 'Grid'], ['radial', 'Radial'], ['object', 'On an object']] },
      i('count', 'Count', 8, 1, 2000, { show: ['linear', 'radial', 'object'] }),
      { k: 'offset', t: 'vec3', label: 'Step between clones', def: [0, 1.2, 0], step: 0.1, show: ['linear'] },
      { k: 'stepRot', t: 'vec3', label: 'Turn per clone (degrees)', def: [0, 0, 0], step: 1, show: ['linear'] },
      { k: 'grid', t: 'vec3', label: 'Grid count X Y Z', def: [5, 1, 5], step: 1, int: true, min: 1, show: ['grid'] },
      { k: 'size', t: 'vec3', label: 'Grid size', def: [8, 0, 8], step: 0.1, show: ['grid'] },
      f('radius', 'Radius', 3, 0, 50, { show: ['radial'] }),
      { k: 'plane', t: 'menu', label: 'Plane', def: 'xz', opts: [['xz', 'Flat (XZ)'], ['xy', 'Upright (XY)'], ['zy', 'Side (ZY)']], show: ['radial'] },
      f('a0', 'Start angle', 0, -360, 360, { show: ['radial'] }),
      f('a1', 'End angle', 360, -360, 720, { show: ['radial'] }),
      { k: 'target', t: 'ref', label: 'Object to cover', def: '', of: 'shape', show: ['object'] },
      { k: 'spread', t: 'menu', label: 'Spread', def: 'surface', opts: [['surface', 'Over the surface'], ['points', 'On the points']], show: ['object'] },
      { k: 'align', t: 'bool', label: 'Turn clones to face out', def: true, show: ['radial', 'object'] },
      { k: 'pick', t: 'menu', label: 'Which child to copy', def: 'iterate', opts: [['iterate', 'Each in turn'], ['random', 'Random']] },
      i('seed', 'Seed', 1, 0, 9999, { show: ['object'], also: 'pick' }),
      { k: 'effectors', t: 'refs', label: 'Effectors (applied top to bottom)', def: [], of: 'effector' },
    ],
  },
  array: { cat: 'generator', label: 'Array', wraps: true, help: 'A quick ring of copies of its children that can ripple.', params: [...XFORM, MAT, i('copies', 'Copies', 12, 1, 500), f('radius', 'Radius', 3, 0, 50), f('amp', 'Ripple height', 0, 0, 10), f('freq', 'Ripples around', 2, 0, 20), f('speed', 'Ripple speed', 0.5, -5, 5)] },
  extrude: { cat: 'generator', label: 'Extrude', wraps: true, help: 'Gives depth to the splines inside it. Put a Text spline in it for 3D type.', params: [...XFORM, MAT, f('depth', 'Depth', 0.4, 0.001, 20), f('bevel', 'Bevel', 0.03, 0, 1), i('bevelSegs', 'Bevel segments', 3, 1, 12)] },
  sweep: { cat: 'generator', label: 'Sweep', wraps: true, help: 'Runs the first spline inside it (the profile) along the second (the path). Animate Grow to draw it on.', params: [...XFORM, MAT, f('start', 'Start %', 0, 0, 100), f('end', 'Grow %', 100, 0, 100), f('endScale', 'End scale', 1, 0, 5), f('twist', 'Twist (degrees)', 0, -1440, 1440), f('profileScale', 'Profile scale', 0.15, 0.001, 10), i('segs', 'Segments', 200, 4, 2000), { k: 'caps', t: 'bool', label: 'Caps', def: true }] },
  lathe: { cat: 'generator', label: 'Lathe', wraps: true, help: 'Spins the spline inside it around the up axis, like a potter\'s wheel.', params: [...XFORM, MAT, f('angle', 'Angle', 360, 1, 360), i('segs', 'Segments', 48, 3, 256)] },

  // ---- effectors ----
  plain: { cat: 'effector', label: 'Plain', help: 'Moves, turns, grows or colours every clone by the same amount, scaled by its fields.', params: [...EFFECT] },
  random: { cat: 'effector', label: 'Random', help: 'Moves, turns and grows each clone by a different random amount.', params: [...EFFECT, i('seed', 'Seed', 1, 0, 9999), { k: 'mode', t: 'menu', label: 'Kind', def: 'random', opts: [['random', 'Random (fixed)'], ['noise', 'Noise (flows over time)']] }, f('nscale', 'Noise size', 0.3, 0.01, 5), f('speed', 'Noise speed', 0.5, 0, 10)] },
  step: { cat: 'effector', label: 'Step', help: 'Applies more to each clone in turn: none on the first, all on the last.', params: [...EFFECT, { k: 'ramp', t: 'menu', label: 'Ramp', def: 'linear', opts: [['linear', 'Even'], ['ease', 'Eased'], ['in', 'Slow start'], ['out', 'Slow end']] }] },
  wave: { cat: 'effector', label: 'Wave', help: 'A sine wave that runs through the clones by their order.', params: [...EFFECT, f('freq', 'Waves across clones', 1, 0, 20), f('speed', 'Waves per second', 0.5, -10, 10), f('phase', 'Phase', 0, 0, 1)] },
  delay: { cat: 'effector', label: 'Delay', help: 'Makes the clones lag behind the effectors above it, for a smooth follow-through.', params: [f('strength', 'Strength', 1, 0, 1), { k: 'fields', t: 'refs', label: 'Fields (none ticked = everywhere)', def: [], of: 'field' }, f('frames', 'Lag (frames)', 8, 1, 60)] },

  // ---- fields ----
  sphereField: { cat: 'field', label: 'Sphere field', params: [...FIELD, f('radius', 'Radius', 2, 0.01, 50)] },
  boxField: { cat: 'field', label: 'Box field', params: [...FIELD, { k: 'size', t: 'vec3', label: 'Size', def: [4, 4, 4], step: 0.1 }] },
  linearField: { cat: 'field', label: 'Linear field', help: 'Ramps from 0 to full along its X axis.', params: [...FIELD, f('length', 'Length', 4, 0.01, 100)] },
  noiseField: { cat: 'field', label: 'Noise field', params: [...FIELD, f('nscale', 'Noise size', 0.4, 0.01, 5), f('speed', 'Speed', 0.4, 0, 10), f('contrast', 'Contrast', 1, 0, 5)] },

  // ---- scene ----
  light: { cat: 'scene', label: 'Light', params: [...XFORM, { k: 'kind', t: 'menu', label: 'Kind', def: 'spot', opts: [['point', 'Point (bulb)'], ['spot', 'Spot'], ['sun', 'Sun'], ['area', 'Area (soft panel)']] }, { k: 'color', t: 'color', label: 'Colour', def: '#ffffff' }, f('intensity', 'Brightness', 40, 0, 500), { k: 'shadows', t: 'bool', label: 'Shadows', def: true }, f('angle', 'Cone angle', 35, 1, 89, { show: ['spot'], by: 'kind' }), f('soft', 'Edge softness', 0.4, 0, 1, { show: ['spot'], by: 'kind' }), f('w', 'Panel width', 4, 0.1, 50, { show: ['area'], by: 'kind' }), f('h', 'Panel height', 2, 0.1, 50, { show: ['area'], by: 'kind' })] },
  camera: { cat: 'scene', label: 'Camera', params: [...XFORM, f('fov', 'Field of view (degrees)', 35, 5, 120), { k: 'target', t: 'ref', label: 'Always look at', def: '', of: 'any' }] },
  floor: { cat: 'scene', label: 'Floor', params: [{ k: 'pos', t: 'vec3', label: 'Position', def: [0, 0, 0], step: 0.1 }, MAT, { k: 'shadowOnly', t: 'bool', label: 'Only catch shadows', def: false }] },
};

for (const [type, T] of Object.entries(TYPES)) {
  T.type = type;
  T.spatial = T.params.some((p) => p.k === 'pos');
}

export const MATERIAL_PARAMS = [
  { k: 'color', t: 'color', label: 'Colour', def: '#d9dde0' },
  { k: 'metalness', t: 'float', label: 'Metal', def: 0, min: 0, max: 1 },
  { k: 'roughness', t: 'float', label: 'Roughness', def: 0.4, min: 0, max: 1 },
  { k: 'clearcoat', t: 'float', label: 'Clear coat', def: 0, min: 0, max: 1 },
  { k: 'transmission', t: 'float', label: 'Glass (see-through)', def: 0, min: 0, max: 1 },
  { k: 'ior', t: 'float', label: 'Glass bend (IOR)', def: 1.5, min: 1, max: 2.4 },
  { k: 'emissive', t: 'color', label: 'Glow colour', def: '#ffffff' },
  { k: 'glow', t: 'float', label: 'Glow strength', def: 0, min: 0, max: 20 },
  { k: 'opacity', t: 'float', label: 'Opacity', def: 1, min: 0, max: 1 },
];

export const SCENE_PARAMS = [
  { k: 'bg', t: 'color', label: 'Background', def: '#14181b' },
  { k: 'env', t: 'float', label: 'Studio reflections', def: 0.6, min: 0, max: 3 },
  { k: 'fog', t: 'float', label: 'Haze', def: 0, min: 0, max: 0.2 },
];
export const RENDER_PARAMS = [
  { k: 'w', t: 'int', label: 'Width', def: 1920, min: 16, max: 7680, anim: false },
  { k: 'h', t: 'int', label: 'Height', def: 1080, min: 16, max: 4320, anim: false },
  { k: 'quality', t: 'menu', label: 'Quality', def: 'high', opts: [['draft', 'Draft (fast)'], ['high', 'High (2× supersampled)'], ['path', 'Path traced (film quality)']], anim: false },
  { k: 'samples', t: 'int', label: 'Samples per pixel', def: 256, min: 16, max: 8192, anim: false, show: ['path'], by: 'quality' },
  { k: 'bounces', t: 'int', label: 'Light bounces', def: 8, min: 1, max: 24, anim: false, show: ['path'], by: 'quality' },
  { k: 'transparent', t: 'bool', label: 'Transparent background (PNG alpha)', def: false, anim: false },
  { k: 'prefix', t: 'text', label: 'File name', def: 'strobe', anim: false },
];

export function defaults(list) {
  const o = {};
  for (const p of list) o[p.k] = Array.isArray(p.def) ? p.def.slice() : p.def;
  return o;
}

// Whether a param should be shown, given the object's current values (e.g. only Grid settings in grid mode).
export function visibleParam(p, params) {
  if (!p.show) return true;
  const by = p.by || 'mode';
  return p.show.includes(params[by]) || (p.also && params[p.also] === 'random');
}

export const isA = (T, of) => of === 'any' ? T.spatial : of === 'shape' ? ['primitive', 'generator'].includes(T.cat) : T.cat === of;
