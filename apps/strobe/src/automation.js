// Strobe's commands for the control socket (see shared/automation/README.md).
// Each one edits the scene the same way the inspector does, then rebuilds and commits one undo step.

import { exposeAutomation, params, S, findIn } from '../../../shared/automation/registry.js';
import { TYPES, CATEGORIES, MATERIAL_PARAMS, SCENE_PARAMS, RENDER_PARAMS } from './types.js';

const describeParam = (q) => ({ key: q.k, label: q.label, kind: q.t, default: q.def, ...(q.min != null ? { min: q.min, max: q.max } : {}), ...(q.opts ? { options: q.opts.map((o) => o[0]) } : {}), ...(q.of ? { of: q.of } : {}), ...(q.show ? { onlyWhen: { [q.by || 'mode']: q.show } } : {}) });
const HEX = /^#[0-9a-f]{6}$/i;

export function registerStrobeAutomation(st) {
  const scene = st.scene;
  const obj = (ref) => findIn(scene.objects, ref, 'object');
  const mat = (ref) => findIn(scene.materials, ref, 'material');
  // Checks values against a settings list; names in ref and refs settings become ids.
  function settle(list, values, label) {
    const known = new Map(list.map((q) => [q.k, q])), out = {};
    for (const [k, v] of Object.entries(values || {})) {
      const q = known.get(k);
      if (!q) throw new Error(`${label} has no setting "${k}". It has: ${list.map((x) => x.k).join(', ')}`);
      if (q.t === 'vec3' && !(Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) throw new Error(`"${k}" needs three numbers`);
      if ((q.t === 'float' || q.t === 'int') && !Number.isFinite(v)) throw new Error(`"${k}" needs a number`);
      if (q.t === 'bool' && typeof v !== 'boolean') throw new Error(`"${k}" needs true or false`);
      if (q.t === 'color' && !HEX.test(v)) throw new Error(`"${k}" needs a colour like #ff6b4a`);
      if (q.t === 'menu' && !q.opts.some((o) => o[0] === v)) throw new Error(`"${k}" must be one of: ${q.opts.map((o) => o[0]).join(', ')}`);
      if (q.t === 'ref') { out[k] = v === '' ? '' : obj(v).id; continue; }
      if (q.t === 'refs') { if (!Array.isArray(v)) throw new Error(`"${k}" needs a list of objects`); out[k] = v.map((x) => obj(x).id); continue; }
      if (q.t === 'mat') { out[k] = v === '' ? '' : mat(v).id; continue; }
      out[k] = Array.isArray(v) ? v.slice() : v;
    }
    return out;
  }
  const keyed = (e) => Object.keys(e.keys || {}).filter((k) => e.keys[k]?.length);
  const summary = (o) => ({ id: o.id, name: o.name, type: o.type, category: TYPES[o.type].cat, parent: o.parent ? scene.obj(o.parent)?.name ?? null : null, visible: o.visible, params: scene.values(o, st.frame()), keyed: keyed(o) });
  const matSummary = (m) => ({ id: m.id, name: m.name, params: scene.values(m, st.frame()), keyed: keyed(m) });
  const refList = (d) => S.arr({ type: ['string'] }, d);

  const commands = {
    'scene.info': {
      description: 'The whole scene: every object (tree order, parent, settings at the current frame, keyed settings), materials, scene and render settings, frame range.',
      run: () => ({ ...st.file(), frame: st.frame(), settings: scene.settings, render: scene.render, objects: scene.objects.map(summary), materials: scene.materials.map(matSummary), selected: st.sel() }),
    },
    'types.list': {
      description: 'Object types you can add (shapes, splines, generators, effectors, fields, scene) with their settings, plus material, scene and render settings.',
      params: params({ category: S.opt(S.oneOf(CATEGORIES.map((c) => c[0]), 'Only this category')) }),
      run: ({ category }) => ({
        types: Object.values(TYPES).filter((T) => !category || T.cat === category).map((T) => ({ type: T.type, label: T.label, category: T.cat, help: T.help || '', params: T.params.map(describeParam) })),
        ...(category ? {} : { material: MATERIAL_PARAMS.map(describeParam), scene: SCENE_PARAMS.map(describeParam), render: RENDER_PARAMS.map(describeParam) }),
      }),
    },
    'objects.add': {
      description: 'Add an object. Generators (cloner, array, extrude, sweep, lathe) work on their children, so add the children with parent set to the generator. A new effector is linked to `link` (a cloner) or the last cloner; a new field to `link` (an effector).',
      params: params({
        type: S.str('Type, e.g. cube, text, cloner, random, sphereField, light, camera (see types.list)'),
        name: S.opt(S.str('Name; made unique if taken')),
        parent: S.opt(S.ref('Parent object (id or name)')),
        params: S.opt(S.map('Settings by key, e.g. { "pos": [0, 1, 0], "radius": 0.5 }')),
        link: S.opt(S.ref('Cloner for a new effector, or effector for a new field')),
      }),
      run: ({ type, name, parent, params: p, link }) => {
        if (!TYPES[type]) throw new Error(`No type "${type}". Types: ${Object.keys(TYPES).join(', ')}`);
        const values = settle(TYPES[type].params, p, TYPES[type].label);
        const par = parent != null && parent !== '' ? obj(parent) : null;
        return summary(st.add(type, { name, parent: par ? par.id : null, params: values, link: link != null ? obj(link) : null }));
      },
    },
    'objects.set': {
      description: 'Change settings of an object. Animated settings (or key: true) set a key on the frame (default the current one). Also renames, hides or moves the object in the tree.',
      params: params({
        object: S.ref('Object id or name'), params: S.opt(S.map('Settings by key')),
        key: S.opt(S.bool('Set keys for these settings')), frame: S.opt(S.int('Frame for the keys')), interp: S.opt(S.oneOf(['smooth', 'ease', 'linear', 'step'], 'Key interpolation')),
        name: S.opt(S.str('New name')), visible: S.opt(S.bool('Show or hide')), parent: S.opt(S.ref('New parent, or "" for the top level')),
      }),
      run: (p) => {
        const o = obj(p.object);
        const values = settle(TYPES[o.type].params, p.params, o.name);
        if (p.parent !== undefined) { const to = p.parent === '' || p.parent == null ? null : obj(p.parent).id; if (!scene.move(o.id, to)) throw new Error('An object cannot go inside itself'); }
        if (p.name) o.name = scene.uniqueName(p.name);
        if (p.visible != null) o.visible = p.visible;
        st.setValues(o, values, p);
        return summary(o);
      },
    },
    'objects.delete': {
      description: 'Delete an object and everything under it.',
      params: params({ object: S.ref('Object') }),
      run: ({ object }) => ({ deleted: [...st.remove(obj(object).id)].length }),
    },
    'objects.duplicate': { description: 'Duplicate an object with its children.', params: params({ object: S.ref('Object') }), run: ({ object }) => summary(st.duplicate(obj(object).id)) },
    'objects.select': { description: 'Select an object so the inspector shows it.', params: params({ object: S.ref('Object') }), run: ({ object }) => { const o = obj(object); st.select('obj', o.id); return summary(o); } },
    'materials.add': {
      description: 'Add a material, optionally applying it to objects.',
      params: params({ name: S.opt(S.str('Name')), params: S.opt(S.map('Material settings, e.g. { "color": "#4ac1ff", "metalness": 1, "roughness": 0.2 }')), apply: S.opt(refList('Objects to put it on')) }),
      run: ({ name, params: p, apply = [] }) => { const m = st.addMaterial(settle(MATERIAL_PARAMS, p, 'Material'), name, apply.map((x) => obj(x))); return matSummary(m); },
    },
    'materials.set': {
      description: 'Change a material\'s settings (keys them when animated or key: true).',
      params: params({ material: S.ref('Material id or name'), params: S.map('Settings'), key: S.opt(S.bool('Set keys')), frame: S.opt(S.int('Frame')), interp: S.opt(S.oneOf(['smooth', 'ease', 'linear', 'step'], 'Interpolation')) }),
      run: (p) => { const m = mat(p.material); st.setValues(m, settle(MATERIAL_PARAMS, p.params, m.name), p); return matSummary(m); },
    },
    'materials.apply': {
      description: 'Put a material on objects (splines inside a generator pass it to the generator).',
      params: params({ material: S.ref('Material'), objects: refList('Objects') }),
      run: ({ material, objects }) => { const m = mat(material); for (const o of objects) st.applyMaterial(m.id, obj(o).id); return matSummary(m); },
    },
    'keys.delete': {
      description: 'Delete the keys of an object (or material) on one frame, for some or all settings.',
      params: params({ object: S.ref('Object or material'), frame: S.int('Frame'), params: S.opt(S.arr({ type: 'string' }, 'Only these settings')) }),
      run: ({ object, frame, params: only }) => ({ deleted: st.deleteKeys(scene.byId(object) || scene.objects.find((o) => o.name === object) || mat(object), frame, only) }),
    },
    'scene.settings': {
      description: 'Frame range, frame rate, background colour, studio reflections and haze.',
      params: params({ start: S.opt(S.int('First frame')), end: S.opt(S.int('Last frame')), fps: S.opt(S.num('Frames per second')), bg: S.opt(S.str('Background colour')), env: S.opt(S.num('Studio reflections 0 to 3')), fog: S.opt(S.num('Haze 0 to 0.2')) }),
      run: (p) => st.setScene(p, settle(SCENE_PARAMS, Object.fromEntries(Object.entries(p).filter(([k]) => ['bg', 'env', 'fog'].includes(k))), 'Scene')),
    },
    'render.settings': {
      description: 'Render size, quality (draft, high, path), samples, bounces, transparency and file name prefix.',
      params: params(Object.fromEntries(RENDER_PARAMS.map((q) => [q.k, S.opt(q.t === 'int' ? S.int(q.label) : q.t === 'bool' ? S.bool(q.label) : q.t === 'menu' ? S.oneOf(q.opts.map((o) => o[0]), q.label) : S.str(q.label))]))),
      run: (p) => st.setRender(settle(RENDER_PARAMS, p, 'Render')),
    },
    'frame.set': { description: 'Go to a frame.', params: params({ frame: S.int('Frame') }), run: ({ frame }) => { st.setFrame(frame); return { frame: st.frame() }; } },
    'render.still': {
      description: 'Render one frame (default the current) with the render settings, through the scene camera, to a PNG.',
      params: params({ path: S.str('Absolute output path ending in .png'), frame: S.opt(S.int('Frame')) }), writes: 'file',
      run: ({ path, frame }) => st.renderStillTo(path, frame),
    },
    'render.sequence': {
      description: 'Render a range of frames to numbered PNGs in a folder. Can take minutes when path traced.',
      params: params({ folder: S.str('Absolute output folder'), start: S.opt(S.int('First frame')), end: S.opt(S.int('Last frame')) }), writes: 'folder',
      run: ({ folder, start, end }) => st.renderSequenceTo(folder, start, end),
    },
    export: {
      description: 'Export the scene at a frame as GLB. Cloner copies share one mesh in compact mode, so big clones shrink a lot.',
      params: params({ path: S.str('Absolute output path ending in .glb'), frame: S.opt(S.int('Frame')), optimize: S.opt(S.oneOf(['off', 'clean', 'compact'], 'GLB size: clean (default, lossless, opens anywhere), compact (much smaller, for three.js and web viewers), off')) }), writes: 'file',
      run: ({ path, frame, optimize }) => st.exportTo(path, frame, optimize),
    },
    'scene.new': {
      description: 'Start a new scene without asking, empty or from an example.',
      params: params({ preset: S.opt(S.oneOf(['blank', 'wave', 'title', 'spiral', 'scatter'], 'Example (default blank)')) }),
      run: async ({ preset = 'blank' }) => { await st.newScene(preset); return st.file(); },
    },
    'document.load': {
      description: 'Load scene text (used by document.open, which reads the file by path).',
      params: params({ text: S.str('The .strobe file contents'), path: S.opt(S.str('Where it came from')) }),
      run: ({ text, path }) => { st.load(text, path || null); return { ...st.file(), objects: scene.objects.length }; },
    },
    'document.save': {
      description: 'Save the scene as a .strobe file. Without path, saves over the open file.',
      params: params({ path: S.opt(S.str('Absolute path ending in .strobe')) }), writes: 'file',
      run: async ({ path }) => ({ saved: await st.save(path) }),
    },
    'view.camera': { description: 'Look through the scene camera (true) or the free orbit view (false).', params: params({ on: S.bool('Camera view') }), run: ({ on }) => ({ on: st.setCamView(on) }) },
    'view.render': { description: 'Turn the path-traced Render view on or off.', params: params({ on: S.bool('true for path tracing') }), run: ({ on }) => ({ on: st.setTrace(on) }) },
    'view.frame': { description: 'Fit the view to the selection.', run: () => { st.frameSelection(); return { ok: true }; } },
    play: { description: 'Start or stop playback.', params: params({ on: S.bool('Play') }), run: ({ on }) => { st.togglePlay(on); return { playing: on }; } },
    undo: { description: 'Undo the last change.', run: () => ({ undone: st.history.undo() }) },
    redo: { description: 'Redo.', run: () => ({ redone: st.history.redo() }) },
  };

  return exposeAutomation({ app: 'strobe', version: st.version, commands, api: st.api });
}
