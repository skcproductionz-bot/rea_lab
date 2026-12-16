// The control socket every REA app opens in its Electron main process, so scripts, the `rea` command line
// and Claude (through tools/rea-mcp) can drive the app.
//
// How it works:
//  - It listens on 127.0.0.1 only, on a random free port, and writes { app, pid, port, token } to
//    ~/.rea/control/<app>.json (readable only by you). A client must send that token first.
//  - Messages are one JSON object per line: { "id": 1, "method": "nodes.add", "params": { ... } }.
//    Replies are { "id": 1, "result": ... } or { "id": 1, "error": { "message": "..." } }.
//  - A few methods run here in the main process (screenshots, scripts, opening a file by path).
//    Every other method is passed to the page, where shared/automation/registry.js runs the app's command.
//  - A command that writes a file says so in its spec (writes: 'file' or 'folder'). The path it names is
//    then allowed for that one write, the same way a path picked in a save dialog is.
// Set REA_CONTROL=0 to turn the socket off.

const net = require('net');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const controlDir = () => process.env.REA_CONTROL_DIR || path.join(os.homedir(), '.rea', 'control');
const fail = (message, code = 'error') => Object.assign(new Error(message), { code });
const expand = (p) => (p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);

function resolveOut(p, what) {
  if (typeof p !== 'string' || !p.trim()) throw fail(`Give the ${what} as a path`, 'bad_params');
  const abs = path.resolve(expand(p.trim()));
  if (!path.isAbsolute(expand(p.trim()))) throw fail(`The ${what} must be an absolute path (or start with ~/): ${p}`, 'bad_params');
  return abs;
}

/**
 * startControl({ app, version, getWindow, allowWrite, allowFolder, onOpen, methods, log })
 *   app          short app name, e.g. 'kiln'
 *   getWindow()  the BrowserWindow to drive (or null)
 *   allowWrite(p)   lets the page write file p (adds it to the app's dialog-approved set)
 *   allowFolder(d)  lets the page write files directly inside folder d
 *   onOpen(p, text) called before a document opened by path is handed to the page (Grain allows its media)
 *   methods      extra main-process methods: { name: async (params, ctx) => result }, ctx.callPage(method, params)
 *   quit         quits the app without the unsaved-changes question (for app.quit and headless runs)
 * Returns { port, file, close() } or null when turned off.
 */
function startControl(opts) {
  if (process.env.REA_CONTROL === '0') return null;
  const { app, version = '0', getWindow, allowWrite = () => {}, allowFolder = () => {}, onOpen, methods = {}, log = () => {} } = opts;
  const quit = opts.quit || (() => process.exit(0));
  const token = crypto.randomBytes(24).toString('hex');
  const dir = controlDir();
  const file = path.join(dir, app + '.json');
  let specs = null; // the page's command list, fetched once

  async function pageReady(w, waitMs = 20000) {
    const t0 = Date.now();
    for (;;) {
      if (!w || w.isDestroyed()) throw fail('The app window is closed', 'no_window');
      try { if (await w.webContents.executeJavaScript('!!(window.__rea && window.__rea.ready)')) return; } catch (e) { /* still loading */ }
      if (Date.now() - t0 > waitMs) throw fail('The app page is not ready: still loading, or it hit an error while starting (see its log or DevTools).', 'not_ready');
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  async function callPage(method, params) {
    const w = getWindow();
    await pageReady(w);
    const r = await w.webContents.executeJavaScript(`window.__rea.call(${JSON.stringify(method)}, ${JSON.stringify(params ?? {})})`, true);
    if (r && typeof r === 'object' && '__error' in r) throw fail(r.__error, r.__code || 'command_failed');
    return r;
  }

  async function getSpecs() { return (specs ||= await callPage('commands.list', {})); }

  // Allows the output path a writing command names, and creates its folder.
  async function prepareWrites(method, params) {
    const spec = (await getSpecs()).find((s) => s.name === method);
    if (!spec || !spec.writes) return params;
    const out = { ...params };
    if (spec.writes === 'file' && out.path != null) {
      out.path = resolveOut(out.path, 'output file');
      await fsp.mkdir(path.dirname(out.path), { recursive: true });
      allowWrite(out.path);
    }
    if (spec.writes === 'folder' && out.folder != null) {
      out.folder = resolveOut(out.folder, 'output folder');
      await fsp.mkdir(out.folder, { recursive: true });
      allowFolder(out.folder);
    }
    return out;
  }

  const builtins = {
    ping: async () => ({ pong: true, app }),
    'app.info': async () => {
      const w = getWindow();
      return { app, version, pid: process.pid, platform: process.platform, headless: isHeadless(), window: !!(w && !w.isDestroyed()), title: w && !w.isDestroyed() ? w.getTitle() : null };
    },
    // Quits the app without the unsaved-changes question. The reply goes out first.
    'app.quit': async () => { setTimeout(quit, 50); return { quitting: true }; },
    'app.focus': async () => { const w = getWindow(); if (!w) throw fail('The app window is closed', 'no_window'); if (w.isMinimized()) w.restore(); w.show(); w.focus(); return { ok: true }; },
    // A PNG of the whole window, scaled down to maxWidth (default 1280) so it stays small.
    'app.screenshot': async ({ maxWidth = 1280 } = {}) => {
      const w = getWindow();
      if (!w || w.isDestroyed()) throw fail('The app window is closed', 'no_window');
      // Wait for two animation frames so the picture shows the latest change, not the frame before it.
      try { await w.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))'); } catch (e) { /* page busy: capture what is there */ }
      let img = await w.webContents.capturePage();
      const size = img.getSize();
      if (size.width > maxWidth) img = img.resize({ width: Math.round(maxWidth), quality: 'good' });
      const s = img.getSize();
      return { mime: 'image/png', width: s.width, height: s.height, data: img.toPNG().toString('base64') };
    },
    // Runs JavaScript inside the page. `api` holds the app's commands and internals; return a JSON-friendly value.
    'script.run': async ({ code } = {}) => {
      if (typeof code !== 'string' || !code.trim()) throw fail('Give the script as code', 'bad_params');
      const w = getWindow();
      await pageReady(w);
      const wrapped = `(async () => { try { const api = window.__rea.api; const __v = await (async () => {\n${code}\n})(); return window.__rea.encode(__v === undefined ? null : __v); } catch (e) { return { __error: (e && e.stack) ? String(e.stack).split('\\n').slice(0, 4).join('\\n') : String(e) }; } })()`;
      const r = await w.webContents.executeJavaScript(wrapped, true);
      if (r && typeof r === 'object' && '__error' in r) throw fail(r.__error, 'script_failed');
      return { result: r };
    },
    // Opens a document by path: the file is read here and handed to the page's document.load command.
    'document.open': async ({ path: p } = {}) => {
      const abs = resolveOut(p, 'file');
      const text = await fsp.readFile(abs, 'utf8');
      if (onOpen) await onOpen(abs, text);
      allowWrite(abs);
      return callPage('document.load', { path: abs, text });
    },
  };

  async function dispatch(method, params) {
    if (methods[method]) return methods[method](params || {}, { callPage, prepareWrites });
    if (builtins[method]) return builtins[method](params || {});
    if (method === 'commands.list') {
      const list = await getSpecs();
      const main = [
        { name: 'app.info', description: 'App name, version, process id and window title.', params: { type: 'object', properties: {} } },
        { name: 'app.focus', description: 'Bring the app window to the front.', params: { type: 'object', properties: {} } },
        { name: 'app.quit', description: 'Quit the app now, without asking about unsaved changes.', params: { type: 'object', properties: {} } },
        { name: 'app.screenshot', description: 'A PNG of the app window (base64), to check what the app shows.', params: { type: 'object', properties: { maxWidth: { type: 'number', description: 'Scale down to this width in pixels (default 1280).' } } } },
        { name: 'script.run', description: 'Run JavaScript inside the app. `api` holds api.call(command, params) and the app internals; return a JSON value.', params: { type: 'object', properties: { code: { type: 'string', description: 'Body of an async function.' } }, required: ['code'] } },
        { name: 'document.open', description: 'Open a document from a path on disk, without asking.', params: { type: 'object', properties: { path: { type: 'string', description: 'Absolute path, or one starting with ~/.' } }, required: ['path'] } },
        ...Object.keys(methods).map((name) => ({ name, description: methods[name].description || '', params: methods[name].params || { type: 'object', properties: {} } })),
      ];
      return [...main, ...list.filter((s) => !main.some((m) => m.name === s.name))];
    }
    return callPage(method, await prepareWrites(method, params || {}));
  }

  const server = net.createServer((sock) => {
    sock.setEncoding('utf8');
    let buf = '', authed = false;
    const reply = (msg) => { if (!sock.destroyed) sock.write(JSON.stringify(msg) + '\n'); };
    sock.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > 64 * 1024 * 1024) { sock.destroy(); return; }
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch (e) { reply({ id: null, error: { code: 'bad_json', message: 'Each line must be one JSON object' } }); sock.end(); return; }
        const { id = null, method, params } = msg;
        if (!authed) {
          const given = Buffer.from(String(params?.token || '')), want = Buffer.from(token);
          if (method === 'auth' && given.length === want.length && crypto.timingSafeEqual(given, want)) { authed = true; reply({ id, result: { app, version } }); }
          else { reply({ id, error: { code: 'unauthorized', message: 'Send {"method":"auth","params":{"token":...}} first, with the token from ' + file } }); sock.end(); }
          continue;
        }
        Promise.resolve()
          .then(() => dispatch(method, params))
          .then((result) => reply({ id, result: result === undefined ? null : result }))
          .catch((e) => { log('control: ' + method + ' failed: ' + e.message); reply({ id, error: { code: e.code || 'error', message: e.message } }); });
      }
    });
    sock.on('error', () => {});
  });

  const handle = { port: 0, file, token, close };
  server.listen(0, '127.0.0.1', () => {
    handle.port = server.address().port;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const info = { app, version, pid: process.pid, port: handle.port, token, startedAt: new Date().toISOString() };
      fs.writeFileSync(file, JSON.stringify(info, null, 2), { mode: 0o600 });
      fs.chmodSync(file, 0o600);
      log(`control socket for ${app} on 127.0.0.1:${handle.port}`);
    } catch (e) { log('control: could not write ' + file + ': ' + e.message); }
  });
  server.on('error', (e) => log('control: ' + e.message));

  function close() {
    try { server.close(); } catch (e) { /* already closed */ }
    try { const cur = JSON.parse(fs.readFileSync(file, 'utf8')); if (cur.pid === process.pid) fs.unlinkSync(file); } catch (e) { /* gone */ }
  }
  process.once('exit', close);

  // A headless app started by `rea batch` quits by itself if the batch process goes away.
  const parent = Number(process.env.REA_PARENT_PID);
  if (parent > 0) {
    const timer = setInterval(() => {
      try { process.kill(parent, 0); } catch (e) { if (e.code !== 'EPERM') { clearInterval(timer); log('control: the batch that started me is gone, quitting'); quit(); } }
    }, 2000);
    timer.unref?.();
  }
  return handle;
}

// Headless: no visible window (started with --headless, or REA_HEADLESS=1). Used by `rea batch`.
function isHeadless() { return process.argv.includes('--headless') || process.env.REA_HEADLESS === '1'; }

module.exports = { startControl, controlDir, isHeadless };
