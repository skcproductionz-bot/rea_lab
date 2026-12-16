// Kiln's commands for the control socket (see shared/automation/README.md).
// Each one uses the same graph and editor calls as the node network UI, then commits one undo step.

import { exposeAutomation, params, S, findIn } from '../../../shared/automation/registry.js';

const r4 = (x) => Math.round(x * 1e4) / 1e4;
const OPTIMIZE = S.oneOf(['off', 'clean', 'compact'], 'GLB size: clean (default, lossless, opens anywhere), compact (much smaller, for three.js and web viewers), off');

export function registerKilnAutomation(k) {
  const { graph, editor, types, categories } = k;
  const node = (ref) => findIn(graph.nodes, typeof ref === 'string' && /^\d+$/.test(ref) ? +ref : ref, 'node');
  const byName = (id) => graph.byId(id)?.name ?? null;
  const summary = (nd) => ({
    id: nd.id, name: nd.name, type: nd.type, params: nd.params,
    inputs: nd.inputs.map((id) => (id == null ? null : { id, name: byName(id) })),
    display: graph.disp === nd.id, selected: graph.sel === nd.id, error: nd.err ? nd.err.message : null,
  });
  const done = (kind = 'graph') => { editor.rebuild(); k.changed(kind); };
  function checkParams(type, p) {
    const T = types[type], known = new Map(T.params.map((q) => [q.k, q]));
    for (const [key, v] of Object.entries(p || {})) {
      const q = known.get(key);
      if (!q) throw new Error(`${T.label} has no setting "${key}". It has: ${T.params.map((x) => x.k).join(', ')}`);
      if (q.t === 'vec3' && !(Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) throw new Error(`"${key}" needs three numbers`);
      if ((q.t === 'float' || q.t === 'int') && !Number.isFinite(v)) throw new Error(`"${key}" needs a number`);
      if (q.t === 'bool' && typeof v !== 'boolean') throw new Error(`"${key}" needs true or false`);
      if (q.t === 'menu' && !q.opts.some((o) => o[0] === v)) throw new Error(`"${key}" must be one of: ${q.opts.map((o) => o[0]).join(', ')}`);
    }
  }
  // New nodes go to the right of the node they take input from, or below everything else.
  function place(from) {
    if (from) return { x: from.x + 200, y: from.y };
    const maxY = graph.nodes.reduce((m, n) => Math.max(m, n.y), -90);
    return { x: 20, y: maxY + 90 };
  }
  function geoStats(g) {
    if (!g) return null;
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const P = g.attrs.P.data;
    for (let i = 0; i < P.length; i += 3) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], P[i + a]); hi[a] = Math.max(hi[a], P[i + a]); }
    if (!g.np) lo = hi = [0, 0, 0];
    return { points: g.np, polygons: g.prims.length, attributes: Object.keys(g.attrs), bounds: { min: lo.map(r4), max: hi.map(r4) } };
  }

  const commands = {
    'scene.info': {
      description: 'Everything about the open scene: file, frame range, every node with its settings and wiring, and which node is displayed.',
      run: () => ({ ...k.file(), frame: graph.ctx.frame, end: k.getEnd(), fps: graph.ctx.fps, nodes: graph.nodes.map(summary) }),
    },
    'nodes.types': {
      description: 'The node types you can add, with their settings (key, label, kind, default, range or menu options).',
      params: params({ category: S.opt(S.str('Only this category: gen, mod, pts, sim or util')) }),
      run: ({ category }) => Object.entries(types).filter(([, T]) => !category || T.cat === category).map(([type, T]) => ({
        type, label: T.label, category: categories[T.cat]?.label || T.cat, inputs: T.ins, help: T.help || '',
        params: T.params.map((q) => ({ key: q.k, label: q.label, kind: q.t, default: q.def, ...(q.min != null ? { min: q.min, max: q.max } : {}), ...(q.opts ? { options: q.opts.map((o) => o[0]) } : {}) })),
      })),
    },
    'nodes.add': {
      description: 'Add a node. Optionally wire another node into its first input (input), set its settings, and show it in the viewport.',
      params: params({
        type: S.str('Node type, e.g. grid, noise, scatter, copy, script (see nodes.types)'),
        name: S.opt(S.str('Node name; made unique if taken')),
        params: S.opt(S.map('Settings by key, e.g. { "amp": 1.2 }')),
        input: S.opt(S.ref('Node (id or name) to wire into input 0')),
        display: S.opt(S.bool('Show this node in the viewport (default: true when it continues the displayed node)')),
        x: S.opt(S.num('Network position')), y: S.opt(S.num('Network position')),
      }),
      run: ({ type, name, params: p, input, display, x, y }) => {
        if (!types[type]) throw new Error(`No node type "${type}". Types: ${Object.keys(types).join(', ')}`);
        checkParams(type, p);
        const from = input != null ? node(input) : null;
        if (from && types[type].ins === 0) throw new Error(`${types[type].label} takes no inputs`);
        const pos = place(from);
        const nd = graph.addNode(type, x ?? pos.x, y ?? pos.y, p, name);
        if (from) nd.inputs[0] = from.id;
        if (display ?? (graph.disp == null || (from && from.id === graph.disp))) graph.disp = nd.id;
        graph.sel = nd.id;
        done();
        return summary(nd);
      },
    },
    'nodes.set': {
      description: 'Change settings of a node (by id or name). Only the keys you give change.',
      params: params({ node: S.ref('Node id or name'), params: S.map('Settings by key') }),
      run: ({ node: ref, params: p }) => {
        const nd = node(ref);
        checkParams(nd.type, p);
        for (const [key, v] of Object.entries(p)) graph.setParam(nd, key, Array.isArray(v) ? v.slice() : v);
        k.changed('params');
        return summary(nd);
      },
    },
    'nodes.rename': {
      description: 'Rename a node.',
      params: params({ node: S.ref('Node id or name'), name: S.str('New name') }),
      run: ({ node: ref, name }) => {
        const nd = node(ref);
        if (graph.nodes.some((n) => n !== nd && n.name === name)) throw new Error(`A node is already called "${name}"`);
        nd.name = name; done(); return summary(nd);
      },
    },
    'nodes.connect': {
      description: 'Wire the output of one node into an input of another.',
      params: params({ from: S.ref('Source node'), to: S.ref('Destination node'), input: S.opt(S.int('Input index, default 0')) }),
      run: ({ from, to, input = 0 }) => {
        const a = node(from), b = node(to);
        if (input < 0 || input >= types[b.type].ins) throw new Error(`${b.name} has ${types[b.type].ins} input(s)`);
        if (!graph.connect(a.id, b.id, input)) throw new Error('That wire would make a loop');
        done(); return summary(b);
      },
    },
    'nodes.disconnect': {
      description: 'Remove the wire going into one input of a node.',
      params: params({ node: S.ref('Node'), input: S.opt(S.int('Input index, default 0')) }),
      run: ({ node: ref, input = 0 }) => { const nd = node(ref); graph.disconnect(nd.id, input); done(); return summary(nd); },
    },
    'nodes.delete': {
      description: 'Delete a node. Wires into the nodes after it are cut.',
      params: params({ node: S.ref('Node') }),
      run: ({ node: ref }) => { const nd = node(ref); graph.deleteNode(nd.id); done(); return { deleted: nd.name }; },
    },
    'nodes.display': {
      description: 'Show a node in the viewport (the round display flag).',
      params: params({ node: S.ref('Node') }),
      run: ({ node: ref }) => { const nd = node(ref); graph.disp = nd.id; done('display'); return summary(nd); },
    },
    'nodes.select': {
      description: 'Select a node so its settings show in the panel.',
      params: params({ node: S.ref('Node') }),
      run: ({ node: ref }) => { const nd = node(ref); editor.select(nd.id); return summary(nd); },
    },
    'nodes.cook': {
      description: 'Cook a node (default: the displayed one) and report points, polygons, attributes, bounds and any error.',
      params: params({ node: S.opt(S.ref('Node')) }),
      run: ({ node: ref }) => {
        const nd = ref != null ? node(ref) : graph.byId(graph.disp);
        if (!nd) throw new Error('No node is displayed. Pass node, or call nodes.display first.');
        const t0 = performance.now();
        let g = null, error = null;
        try { g = graph.cook(nd); } catch (e) { error = e.message; }
        return { node: nd.name, ms: +(performance.now() - t0).toFixed(2), error, ...geoStats(g) };
      },
    },
    'nodes.layout': {
      description: 'Tidy the network view so every node is on screen.',
      run: () => { editor.fit(); return { ok: true }; },
    },
    'scene.new': {
      description: 'Start a new scene without asking, empty or from an example.',
      params: params({ preset: S.opt(S.oneOf(['blank', 'rocks', 'tower', 'fountain'], 'Example to start from (default blank)')) }),
      run: async ({ preset = 'blank' }) => { await k.newScene(preset); return k.file(); },
    },
    'document.load': {
      description: 'Load scene text (used by document.open, which reads the file by path).',
      params: params({ text: S.str('The .kiln file contents'), path: S.opt(S.str('Where it came from')) }),
      run: ({ text, path }) => { k.load(text, path || null); return { ...k.file(), nodes: graph.nodes.length }; },
    },
    'document.save': {
      description: 'Save the scene as a .kiln file. Without path, saves over the open file.',
      params: params({ path: S.opt(S.str('Absolute path ending in .kiln')) }), writes: 'file',
      run: async ({ path }) => ({ saved: await k.save(path) }),
    },
    export: {
      description: 'Export the displayed geometry as GLB, OBJ or STL to a path. GLBs are optimised (see optimize).',
      params: params({ format: S.oneOf(['glb', 'obj', 'stl'], 'File format'), path: S.str('Absolute output path'), optimize: S.opt(OPTIMIZE) }), writes: 'file',
      run: async ({ format, path, optimize }) => k.exportTo(format, path, optimize),
    },
    'export.sequence': {
      description: 'Cook every frame and write one OBJ per frame into a folder.',
      params: params({ folder: S.str('Absolute output folder'), start: S.opt(S.int('First frame, default 1')), end: S.opt(S.int('Last frame, default the scene end')) }), writes: 'folder',
      run: async ({ folder, start, end }) => k.exportSequence(folder, start, end),
    },
    'frame.set': {
      description: 'Go to a frame (time-dependent nodes recook).',
      params: params({ frame: S.int('Frame number, from 1') }),
      run: ({ frame }) => { k.setFrame(Math.max(1, Math.min(k.getEnd(), frame))); return { frame: graph.ctx.frame }; },
    },
    'frame.range': {
      description: 'Set the last frame of the animation.',
      params: params({ end: S.int('Last frame, at least 2') }),
      run: ({ end }) => { k.setEnd(end); return { end: k.getEnd() }; },
    },
    'view.frameAll': { description: 'Fit the 3D view to the geometry.', run: () => { k.viewport.frameAll(); return { ok: true }; } },
    'view.render': {
      description: 'Turn the path-traced Render view on or off.',
      params: params({ on: S.bool('true for path tracing') }),
      run: ({ on }) => { k.setTrace(on); return { on }; },
    },
    undo: { description: 'Undo the last change.', run: () => ({ undone: k.history.undo() }) },
    redo: { description: 'Redo.', run: () => ({ redone: k.history.redo() }) },
  };

  return exposeAutomation({ app: 'kiln', version: k.version, commands, api: k.api });
}
