// Lathe's commands for the control socket (see shared/automation/README.md).
// Each one goes through the same scene, selection and history calls as the toolbar, so undo works.

import { exposeAutomation, params, S, findIn } from '../../../shared/automation/registry.js';
import { CHANNELS } from './scene.js';

const r4 = (x) => Math.round(x * 1e4) / 1e4;
const KINDS = ['cube', 'sphere', 'cylinder', 'plane', 'torus', 'camera', 'group', 'joint'];

export function registerLatheAutomation(L) {
  const scene = () => L.scene;
  const obj = (ref) => findIn(scene().nodes, ref, 'object');
  const summary = (n) => {
    const s = scene(), v = s.local(n);
    const out = { id: n.id, name: n.name, type: n.type, parent: n.parent ? s.get(n.parent)?.name ?? n.parent : null, t: v.t.map(r4), r: v.r.map(r4), s: v.s.map(r4), visible: n.vis !== false };
    if (n.type === 'mesh') out.mesh = { points: n.mesh.P.length / 3, faces: n.mesh.F.length, bound: !!n.skin };
    if (n.type === 'camera') out.focal = n.focal;
    const keyed = s.anim.withPrefix(n.id + '.').map(([k, c]) => ({ channel: k.slice(n.id.length + 1), frames: c.toJSON().map((x) => x.f) }));
    if (keyed.length) out.keys = keyed;
    return out;
  };
  const xyz = (d) => S.opt(S.vec3(d));

  const commands = {
    'scene.info': {
      description: 'The whole scene: every object (mesh, joint, camera, group) with its transform at the current frame, parent, keyed channels, and the frame range and selection.',
      run: () => { const s = scene(); return { ...L.file(), frame: s.frame, start: s.start, end: s.end, fps: s.fps, lookThrough: s.lookThrough, selected: L.sel().map((id) => s.get(id)?.name), objects: s.nodes.map(summary) }; },
    },
    'objects.add': {
      description: 'Create a primitive mesh (cube, sphere, cylinder, plane, torus), a camera, a group or a joint, with an optional name, parent and transform. Rotations are in degrees.',
      params: params({ kind: S.oneOf(KINDS, 'What to create'), name: S.opt(S.str('Name; made unique if taken')), parent: S.opt(S.ref('Parent object (id or name)')), t: xyz('Translate x, y, z'), r: xyz('Rotate x, y, z in degrees'), s: xyz('Scale x, y, z'), focal: S.opt(S.num('Camera focal length in mm')) }),
      run: (p) => summary(L.add(p.kind, p)),
    },
    'objects.set': {
      description: 'Move, rotate, scale, rename, hide or reparent an object. Animated channels (or key: true) set a key on the current frame.',
      params: params({ object: S.ref('Object id or name'), t: xyz('Translate'), r: xyz('Rotate in degrees'), s: xyz('Scale'), name: S.opt(S.str('New name')), visible: S.opt(S.bool('Show or hide')), parent: S.opt(S.ref('New parent, or "" for none')), key: S.opt(S.bool('Also set keys for the channels you change')), focal: S.opt(S.num('Camera focal length')) }),
      run: (p) => summary(L.set(obj(p.object), p)),
    },
    'objects.delete': {
      description: 'Delete objects and everything under them.',
      params: params({ objects: S.arr({ type: ['string', 'integer'] }, 'Object ids or names') }),
      run: ({ objects }) => { const ids = objects.map((o) => obj(o).id); return { deleted: L.remove(ids) }; },
    },
    'objects.duplicate': {
      description: 'Duplicate an object with its children and animation.',
      params: params({ object: S.ref('Object') }),
      run: ({ object }) => summary(L.duplicate(obj(object).id)),
    },
    'objects.select': {
      description: 'Select objects (the last one is the primary), as clicking in the outliner would.',
      params: params({ objects: S.arr({ type: ['string', 'integer'] }, 'Object ids or names; empty clears') }),
      run: ({ objects }) => { L.select(objects.map((o) => obj(o).id)); return { selected: L.sel().map((id) => scene().get(id).name) }; },
    },
    'mesh.info': {
      description: 'A mesh\'s faces with their centre and normal in object space (up to limit), to choose faces for mesh.edit. Edges are named "a-b" by point index.',
      params: params({ object: S.ref('Mesh'), limit: S.opt(S.int('Most faces to list, default 200')) }),
      run: ({ object, limit = 200 }) => {
        const n = obj(object);
        if (n.type !== 'mesh') throw new Error(n.name + ' is not a mesh');
        const P = n.mesh.P, F = n.mesh.F;
        const pt = (i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
        const faces = F.slice(0, limit).map((f, i) => {
          const ps = f.map(pt), c = [0, 1, 2].map((a) => r4(ps.reduce((s, p) => s + p[a], 0) / ps.length));
          const [a, b, d] = ps, u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
          const nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0], len = Math.hypot(nx, ny, nz) || 1;
          return { face: i, points: f, center: c, normal: [nx, ny, nz].map((x) => r4(x / len)) };
        });
        return { object: n.name, points: P.length / 3, faces: F.length, listed: faces };
      },
    },
    'mesh.edit': {
      description: 'Run a modelling operation on a mesh: extrude, inset or deleteFaces on faces (indices), bevel or loopCut on edges ("a-b" point pairs). amount sets the distance, inset amount, bevel width or cut position.',
      params: params({ object: S.ref('Mesh'), op: S.oneOf(['extrude', 'inset', 'bevel', 'loopCut', 'deleteFaces'], 'Operation'), faces: S.opt(S.arr({ type: 'integer' }, 'Face indices (extrude, inset, deleteFaces)')), edges: S.opt(S.arr({ type: 'string' }, 'Edges as "a-b" (bevel, loopCut)')), amount: S.opt(S.num('Amount')) }),
      run: (p) => { const n = obj(p.object); L.meshOp(n, p); return summary(n); },
    },
    'rig.bind': {
      description: 'Bind meshes to a joint chain with automatic weights.',
      params: params({ meshes: S.arr({ type: ['string', 'integer'] }, 'Meshes'), root: S.ref('Root joint of the chain') }),
      run: ({ meshes, root }) => L.bind(meshes.map((m) => obj(m).id), obj(root).id),
    },
    'rig.unbind': {
      description: 'Unbind meshes from their joints (they go back to their original shape).',
      params: params({ meshes: S.arr({ type: ['string', 'integer'] }, 'Meshes') }),
      run: ({ meshes }) => L.unbind(meshes.map((m) => obj(m).id)),
    },
    'keys.set': {
      description: 'Set keys on objects at a frame (default the current one) for some or all of t.x t.y t.z r.x r.y r.z s.x s.y s.z.',
      params: params({ objects: S.arr({ type: ['string', 'integer'] }, 'Objects'), frame: S.opt(S.int('Frame')), channels: S.opt(S.arr({ type: 'string', enum: CHANNELS }, 'Channels, default all nine')) }),
      run: ({ objects, frame, channels }) => L.setKeys(objects.map((o) => obj(o).id), frame, channels || CHANNELS),
    },
    'keys.delete': {
      description: 'Delete the keys of objects on one frame.',
      params: params({ objects: S.arr({ type: ['string', 'integer'] }, 'Objects'), frame: S.int('Frame') }),
      run: ({ objects, frame }) => L.deleteKeys(objects.map((o) => obj(o).id), frame),
    },
    'keys.list': {
      description: 'Every key of an object: channel, frame, value and interpolation.',
      params: params({ object: S.ref('Object') }),
      run: ({ object }) => { const n = obj(object); return scene().anim.withPrefix(n.id + '.').map(([k, c]) => ({ channel: k.slice(n.id.length + 1), keys: c.toJSON() })); },
    },
    'frame.set': { description: 'Go to a frame.', params: params({ frame: S.int('Frame') }), run: ({ frame }) => { L.setFrame(frame); return { frame: scene().frame }; } },
    'frame.range': {
      description: 'Set the playback range and frame rate.',
      params: params({ start: S.opt(S.int('First frame')), end: S.opt(S.int('Last frame')), fps: S.opt(S.num('Frames per second')) }),
      run: (p) => L.setRange(p),
    },
    'camera.lookThrough': {
      description: 'Look through a camera in the viewport, or pass "" for the perspective view.',
      params: params({ camera: S.ref('Camera, or ""') }),
      run: ({ camera }) => { const id = camera === '' ? null : obj(camera).id; L.lookThrough(id); return { lookThrough: id && scene().get(id).name }; },
    },
    'scene.new': {
      description: 'Start a new scene without asking: empty, or the demo character.',
      params: params({ demo: S.opt(S.bool('Start from the demo scene')) }),
      run: async ({ demo }) => { await L.newScene(!!demo); return L.file(); },
    },
    'document.load': {
      description: 'Load scene text (used by document.open, which reads the file by path).',
      params: params({ text: S.str('The .lathe file contents'), path: S.opt(S.str('Where it came from')) }),
      run: ({ text, path }) => { L.load(text, path || null); return { ...L.file(), objects: scene().nodes.length }; },
    },
    'document.save': {
      description: 'Save the scene as a .lathe file. Without path, saves over the open file.',
      params: params({ path: S.opt(S.str('Absolute path ending in .lathe')) }), writes: 'file',
      run: async ({ path }) => ({ saved: await L.save(path) }),
    },
    export: {
      description: 'Export the scene: GLB (meshes, skeleton, cameras and animation) or OBJ (still meshes).',
      params: params({ format: S.oneOf(['glb', 'obj'], 'File format'), path: S.str('Absolute output path'), optimize: S.opt(S.oneOf(['off', 'clean', 'compact'], 'GLB size: clean (default, lossless, opens anywhere), compact (much smaller, for three.js and web viewers), off')) }), writes: 'file',
      run: ({ format, path, optimize }) => L.exportTo(format, path, optimize),
    },
    playblast: {
      description: 'Record the animation to a video file (MP4 where the system supports it, else WebM) through a camera or the perspective view.',
      params: params({ path: S.str('Absolute output path (.mp4 or .webm)'), width: S.opt(S.int('Default 1280')), height: S.opt(S.int('Default 720')), camera: S.opt(S.ref('Camera to look through')) }), writes: 'file',
      run: ({ path, width = 1280, height = 720, camera }) => L.playblastTo(path, width, height, camera != null && camera !== '' ? obj(camera).id : ''),
    },
    'view.frame': { description: 'Fit the view to the selection (or everything).', run: () => { L.frameView(); return { ok: true }; } },
    'view.render': { description: 'Turn the path-traced Render view on or off.', params: params({ on: S.bool('true for path tracing') }), run: ({ on }) => ({ on: L.setTrace(on) }) },
    undo: { description: 'Undo the last change.', run: () => ({ undone: L.history.undo() }) },
    redo: { description: 'Redo.', run: () => ({ redone: L.history.redo() }) },
  };

  return exposeAutomation({ app: 'lathe', version: L.version, commands, api: L.api });
}


