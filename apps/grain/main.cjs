// Electron main process for Grain: window, menus, the media protocol, file dialogs and FFmpeg jobs.
const { app, BrowserWindow, Menu, dialog, ipcMain, shell, protocol } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');
const { Readable } = require('stream');
const { spawn } = require('child_process');
const M = require('./media.cjs');
const { startControl, isHeadless } = require('./dist/control.cjs'); // the control socket (shared/automation/control-server.cjs, bundled at build)
const headless = isHeadless();

const ICON = path.join(__dirname, 'build', 'icon.png'); // Grain's own icon (the packaged .app gets it from electron-builder)
let win = null;
let doc = { path: null, dirty: false };
let allowClose = false;
let quitting = false; // Cmd+Q: once the unsaved-changes check lets the window close, finish quitting

// grain://app/... serves the app itself and grain://app/media/<path> the media files the user imported.
// One origin for both, so WebGL may read video frames and the page's security policy stays 'self' only.
protocol.registerSchemesAsPrivileged([{ scheme: 'grain', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

const allowed = new Set();      // files the page may write (picked in a save dialog)
const mediaOK = new Set();      // files the page may read through grain://media
const allowMedia = (p) => { if (p && M.kindOf(p) && fs.existsSync(p)) { mediaOK.add(path.resolve(p)); return true; } return false; };

const MIME = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', html: 'text/html', js: 'text/javascript', css: 'text/css', map: 'application/json' };
const mime = (p) => MIME[path.extname(p).slice(1).toLowerCase()] || 'application/octet-stream';

async function serveFile(file, req) {
  const st = await fsp.stat(file);
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') || '');
  const headers = { 'Content-Type': mime(file), 'Accept-Ranges': 'bytes' };
  if (range && (range[1] || range[2])) {
    let start = range[1] ? +range[1] : st.size - +range[2], end = range[1] && range[2] ? +range[2] : st.size - 1;
    end = Math.min(end, st.size - 1);
    if (start > end || start >= st.size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${st.size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': String(end - start + 1) } });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: { ...headers, 'Content-Length': String(st.size) } });
}

function registerProtocol() {
  protocol.handle('grain', async (req) => {
    const u = new URL(req.url);
    if (u.host !== 'app') return new Response('Not found', { status: 404 });
    try {
      if (u.pathname.startsWith('/media/')) {
        const p = path.resolve(decodeURIComponent(u.pathname.slice(7)));
        if (!mediaOK.has(p)) return new Response('Not imported', { status: 403 });
        return await serveFile(p, req);
      }
      const p = path.normalize(path.join(__dirname, decodeURIComponent(u.pathname)));
      if (!p.startsWith(__dirname + path.sep)) return new Response('Not found', { status: 404 });
      return await serveFile(p, req);
    } catch (e) { return new Response('Not found', { status: 404 }); }
  });
}

function send(action, arg) { win?.webContents.send('menu', action, arg); }

function createWindow() {
  win = new BrowserWindow({
    show: !headless, // rea batch runs the app with no visible window
    width: 1600, height: 980, minWidth: 1100, minHeight: 680,
    backgroundColor: '#0f1012', icon: ICON, titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: !headless, autoplayPolicy: 'no-user-gesture-required' },
  });
  win.loadURL('grain://app/index.html');
  win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith('https://')) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => { if (allowClose) return; e.preventDefault(); win.webContents.send('before-close'); });
  win.on('closed', () => { win = null; });
}

ipcMain.on('close-ok', () => { allowClose = true; win?.close(); if (quitting) app.quit(); });
ipcMain.on('close-cancel', () => { quitting = false; });
ipcMain.on('set-document', (_e, d) => {
  doc = d;
  if (!win) return;
  win.setDocumentEdited?.(!!d.dirty);
  if (d.path) win.setRepresentedFilename?.(d.path);
  win.setTitle((d.path ? path.basename(d.path) : 'Untitled') + ' — Grain');
});

/* ---------- dialogs and files ---------- */
ipcMain.handle('save-dialog', async (_e, { defaultName, filters }) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: doc.path ? path.join(path.dirname(doc.path), defaultName) : defaultName, filters });
  if (r.canceled) return null;
  allowed.add(r.filePath);
  return r.filePath;
});
ipcMain.handle('open-file', async (_e, { filters }) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  allowed.add(p);
  const text = await fsp.readFile(p, 'utf8');
  // A project names its media; opening it is the user's say-so to read those files.
  if (/\.grain$/i.test(p)) { try { for (const m of JSON.parse(text).media || []) { allowMedia(m.path); allowMedia(m.proxy); } } catch (e) { /* not JSON */ } }
  return { path: p, text };
});
ipcMain.handle('write-file', async (_e, p, data) => {
  if (!allowed.has(p)) throw new Error('Grain can only write to a place you chose in a dialog');
  await fsp.writeFile(p, typeof data === 'string' ? data : Buffer.from(data));
  return true;
});
ipcMain.handle('confirm', async (_e, message) => {
  const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Cancel', 'Continue'], defaultId: 0, cancelId: 0, message });
  return r.response === 1;
});

/* ---------- media ---------- */
async function probeAll(paths) {
  const out = [];
  for (const p of paths) {
    try { const info = await M.probe(p); allowMedia(p); out.push(info); }
    catch (e) { out.push({ path: p, error: e.message }); }
  }
  return out;
}
ipcMain.handle('import-dialog', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Media', extensions: M.MEDIA_EXT }] });
  return r.canceled ? [] : probeAll(r.filePaths);
});
// Drag and drop: the paths come from files the user dropped on the window.
ipcMain.handle('import-paths', (_e, paths) => probeAll(paths.filter((p) => M.kindOf(p))));
// Reopening the autosaved project: only existing media files, never other kinds of file.
ipcMain.handle('reopen-media', (_e, paths) => paths.map((p) => allowMedia(p)));
ipcMain.handle('thumbnail', (_e, p, t) => (mediaOK.has(path.resolve(p)) ? M.thumbnail(p, t) : null));
ipcMain.handle('peaks', async (_e, p) => (mediaOK.has(path.resolve(p)) ? M.peaks(p) : null));
ipcMain.handle('make-proxy', async (_e, p, dur) => {
  if (!mediaOK.has(path.resolve(p))) throw Error('Import the file first');
  const dir = path.join(app.getPath('userData'), 'proxies');
  await fsp.mkdir(dir, { recursive: true });
  const st = await fsp.stat(p);
  const out = path.join(dir, crypto.createHash('sha1').update(p + st.size + st.mtimeMs).digest('hex').slice(0, 16) + '.mp4');
  if (!fs.existsSync(out)) {
    const tmp = out + '.part.mp4';
    await M.makeProxy(p, tmp, dur, (f) => win?.webContents.send('proxy-progress', p, f));
    await fsp.rename(tmp, out);
  }
  allowMedia(out);
  return out;
});
ipcMain.handle('ffmpeg-info', async () => {
  const p = M.findFFmpeg();
  try { const r = await M.run(['-hide_banner', '-encoders']); return { path: p, ok: r.code === 0, x265: /libx265/.test(r.stdout.toString()) }; }
  catch (e) { return { path: p, ok: false, error: e.message }; }
});

/* ---------- export: frames in on stdin, FFmpeg encodes ---------- */
let job = null;
ipcMain.handle('export-start', async (_e, opts) => {
  if (job) throw Error('An export is already running');
  if (!allowed.has(opts.out)) throw Error('Choose where to save the export first');
  for (const a of opts.audioInputs || []) if (!mediaOK.has(path.resolve(a.path))) throw Error('Audio file was not imported: ' + a.path);
  const args = M.exportArgs(opts);
  const pr = spawn(M.findFFmpeg(), args, { stdio: ['pipe', 'ignore', 'pipe'] });
  const j = (job = { pr, log: '', done: null, closed: false });
  pr.stderr.on('data', (d) => { j.log = (j.log + d.toString()).slice(-6000); });
  pr.stdin.on('error', () => { /* reported on close */ });
  j.done = new Promise((res) => pr.on('close', (code) => { j.closed = true; pr.stdin.emit('drain'); res(code); }));
  return true;
});
ipcMain.handle('export-frame', async (_e, data) => {
  if (!job) throw Error('No export is running');
  const j = job, fail = () => Error('FFmpeg stopped: ' + j.log.split('\n').filter(Boolean).slice(-3).join(' / '));
  if (j.closed) throw fail();
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (!j.pr.stdin.write(buf)) await new Promise((res) => j.pr.stdin.once('drain', res));
  if (j.closed) throw fail();
  return true;
});
ipcMain.handle('export-finish', async (_e, cancel) => {
  if (!job) return { ok: false };
  const j = job;
  if (cancel) j.pr.kill('SIGKILL'); else j.pr.stdin.end();
  const code = await j.done;
  job = null;
  return { ok: code === 0 && !cancel, log: j.log.split('\n').filter(Boolean).slice(-4).join('\n') };
});
ipcMain.handle('reveal', (_e, p) => { if (allowed.has(p)) shell.showItemInFolder(p); });

/* ---------- menus ---------- */
let textFocused = false;
ipcMain.on('text-focus', (_e, v) => { textFocused = !!v; });

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
        { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { type: 'separator' },
        { label: 'Save Project', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: 'Save Project As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('saveAs') },
        { type: 'separator' },
        { label: 'Import Media…', accelerator: 'CmdOrCtrl+I', click: () => send('import') },
        { label: 'Load LUT…', click: () => send('loadLUT') },
        { label: 'Export Grade as LUT…', click: () => send('exportLUT') },
        { type: 'separator' },
        { label: 'Render Movie…', accelerator: 'CmdOrCtrl+R', click: () => send('page', 'deliver') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: (_m, w) => (textFocused ? w?.webContents.undo() : send('undo')) },
        { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', click: (_m, w) => (textFocused ? w?.webContents.redo() : send('redo')) },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      ],
    },
    {
      label: 'Timeline',
      submenu: [
        { label: 'Split at Playhead', accelerator: 'CmdOrCtrl+B', click: () => send('split') },
        { label: 'Add Dissolve', accelerator: 'CmdOrCtrl+T', click: () => send('dissolve') },
        { label: 'Ripple Delete (Shift+Delete)', click: () => send('rippleDelete') },
        { type: 'separator' },
        { label: 'Add Video Track', click: () => send('addTrack', 'video') },
        { label: 'Add Audio Track', click: () => send('addTrack', 'audio') },
        { type: 'separator' },
        { label: 'Timeline Settings…', click: () => send('settings') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Edit Page', accelerator: 'CmdOrCtrl+1', click: () => send('page', 'edit') },
        { label: 'Color Page', accelerator: 'CmdOrCtrl+2', click: () => send('page', 'color') },
        { label: 'Deliver Page', accelerator: 'CmdOrCtrl+3', click: () => send('page', 'deliver') },
        { type: 'separator' },
        { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'How Grain Works', click: () => send('help') }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Older Macs and some GPUs are on Chromium's WebGL2 blocklist; the viewer needs WebGL2.
app.commandLine.appendSwitch('ignore-gpu-blocklist');

app.whenReady().then(() => {
  if (headless) app.dock?.hide();
  if (!headless && process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(ICON); // show Grain's icon in the Dock during npm run grain too
  registerProtocol();
  buildMenu();
  createWindow();
  // Control socket: scripts and Claude can drive Grain (see shared/automation/README.md).
  startControl({
    app: 'grain', version: app.getVersion(), getWindow: () => win, quit: forceQuit,
    allowWrite: (p) => allowed.add(p),
    // A project opened by path names its media; opening it is the say-so to read those files.
    onOpen: (p, text) => { if (/\.grain$/i.test(p)) { try { for (const m of JSON.parse(text).media || []) { allowMedia(m.path); allowMedia(m.proxy); } } catch (e) { /* not JSON */ } } },
    methods: {
      'media.import': Object.assign(async ({ paths } = {}, { callPage }) => {
        if (!Array.isArray(paths) || !paths.length) throw new Error('Give paths: a list of media files');
        const abs = paths.map((p) => path.resolve(p.replace(/^~(?=\/)/, require('os').homedir())));
        const infos = await probeAll(abs.filter((p) => M.kindOf(p)));
        const skipped = abs.filter((p) => !M.kindOf(p));
        return { ...(await callPage('media.add', { infos })), skipped };
      }, {
        description: 'Import video, audio or image files into the media pool by path. Returns the new media ids.',
        params: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, description: 'Absolute paths (or ~/...)' } }, required: ['paths'] },
      }),
      'lut.load': Object.assign(async ({ path: p } = {}, { callPage }) => {
        if (typeof p !== 'string' || !/\.cube$/i.test(p)) throw new Error('Give path: a .cube file');
        const abs = path.resolve(p.replace(/^~(?=\/)/, require('os').homedir()));
        return callPage('luts.add', { name: path.basename(abs), text: await fsp.readFile(abs, 'utf8') });
      }, {
        description: 'Load a .cube LUT from a path so grades can use it (color.addNode with type lut).',
        params: { type: 'object', properties: { path: { type: 'string', description: 'Absolute path to a .cube file' } }, required: ['path'] },
      }),
    },
  });
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) { allowClose = false; createWindow(); } });
});
app.on('before-quit', () => { quitting = true; });
// Quits without the unsaved-changes question (app.quit over the control socket, and headless runs).
function forceQuit() { allowClose = true; quitting = true; win?.destroy(); app.quit(); }
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
