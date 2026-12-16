// A stand-in for an Electron app in tests: the real control server (main process half) plus the real
// registry (page half), joined by a fake webContents that runs the page code in a vm context.
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { exposeAutomation, params, S } from '../automation/registry.js';

const require = createRequire(import.meta.url);
const { startControl } = require('../automation/control-server.cjs');

export function startFakeApp({ app = 'kiln', commands, allowed = new Set(), folders = new Set(), methods, onQuit = () => {} } = {}) {
  const window = {};
  const ctx = vm.createContext({ window, requestAnimationFrame: (f) => setTimeout(f, 0), JSON, Promise, Error, String });
  globalThis.window = window;
  exposeAutomation({ app, version: '9.9.9', commands, api: { answer: 42 } });
  delete globalThis.window;
  const win = {
    destroyed: false,
    isDestroyed() { return this.destroyed; }, isMinimized: () => false, show() {}, focus() {}, restore() {},
    getTitle: () => 'Untitled — Fake',
    webContents: {
      executeJavaScript: async (code) => vm.runInContext(code, ctx),
      capturePage: async () => ({ getSize: () => ({ width: 10, height: 5 }), resize() { return this; }, toPNG: () => Buffer.from('png!') }),
    },
  };
  const handle = startControl({ app, version: '9.9.9', getWindow: () => win, allowWrite: (p) => allowed.add(p), allowFolder: (d) => folders.add(d), methods, quit: () => { handle.close(); onQuit(); } });
  return { handle, win, window, allowed, folders };
}

export const sampleCommands = () => {
  const state = { nodes: [] };
  return {
    state,
    commands: {
      'nodes.add': { description: 'Add a node', params: params({ type: S.str('Type'), size: S.opt(S.num('Size')) }), run: ({ type, size = 1 }) => { const n = { id: state.nodes.length + 1, type, size }; state.nodes.push(n); return n; } },
      'nodes.fail': { description: 'Always fails', run: () => { throw new Error('nope'); } },
      export: { description: 'Writes a file', params: params({ path: S.str('Path') }), writes: 'file', run: ({ path }) => ({ path }) },
      'export.folder': { description: 'Writes files', params: params({ folder: S.str('Folder') }), writes: 'folder', run: ({ folder }) => ({ folder }) },
      'document.load': { description: 'Load', params: params({ text: S.str('t'), path: S.opt(S.str('p')) }), run: ({ text, path }) => ({ text, path }) },
    },
  };
};
