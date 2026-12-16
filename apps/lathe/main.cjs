// Electron main process for Lathe: window, native menus, file dialogs and file writes.
const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const { startControl, isHeadless } = require('./dist/control.cjs'); // the control socket (shared/automation/control-server.cjs, bundled at build)
const headless = isHeadless();

let win = null;
let doc = { path: null, dirty: false };
let allowClose = false;
let quitting = false; // Cmd+Q: once the unsaved-changes check lets the window close, finish quitting

function send(action, arg) { win?.webContents.send('menu', action, arg); }

function createWindow() {
  win = new BrowserWindow({
    show: !headless, // rea batch runs the app with no visible window
    width: 1480, height: 940, minWidth: 900, minHeight: 600,
    backgroundColor: '#14181b', titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: !headless },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith('https://')) shell.openExternal(url); return { action: 'deny' }; });
  win.on('close', (e) => {
    if (allowClose) return;
    e.preventDefault();
    win.webContents.send('before-close');
  });
  win.on('closed', () => { win = null; });
}

ipcMain.on('close-ok', () => { allowClose = true; win?.close(); if (quitting) app.quit(); });
ipcMain.on('close-cancel', () => { quitting = false; });
ipcMain.on('set-document', (_e, d) => {
  doc = d;
  if (!win) return;
  win.setDocumentEdited?.(!!d.dirty);
  if (d.path) win.setRepresentedFilename?.(d.path);
  win.setTitle((d.path ? path.basename(d.path) : 'Untitled') + ' — Lathe');
});
// Only paths the user picked in a dialog this session may be written.
const allowed = new Set();
const allowedDirs = new Set();
ipcMain.handle('save-dialog', async (_e, { defaultName, filters }) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: doc.path ? path.join(path.dirname(doc.path), defaultName) : defaultName, filters });
  if (r.canceled) return null;
  allowed.add(r.filePath);
  return r.filePath;
});
ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], message: 'Choose a folder' });
  if (r.canceled) return null;
  allowedDirs.add(r.filePaths[0]);
  return r.filePaths[0];
});
ipcMain.handle('open-file', async (_e, { filters }) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  allowed.add(p);
  return { path: p, text: await fs.readFile(p, 'utf8') };
});
// Makes a GLB smaller with glTF-Transform (shared/io/optimize.js, bundled to dist/optimize.mjs at build). Writes nothing.
ipcMain.handle('optimize-glb', async (_e, data, level) => (await import('./dist/optimize.mjs')).optimizeGLB(new Uint8Array(data), level));
ipcMain.handle('write-file', async (_e, p, data) => {
  const ok = allowed.has(p) || [...allowedDirs].some((d) => path.dirname(p) === d);
  if (!ok) throw new Error('Lathe can only write to a place you chose in a dialog');
  await fs.writeFile(p, typeof data === 'string' ? data : Buffer.from(data));
  return true;
});
ipcMain.handle('confirm', async (_e, message) => {
  const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Cancel', 'Continue'], defaultId: 0, cancelId: 0, message });
  return r.response === 1;
});

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Scene', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
        { label: 'Demo Scene', click: () => send('demo') },
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('saveAs') },
        { type: 'separator' },
        { label: 'Export GLB (meshes, skeleton, animation)…', accelerator: 'CmdOrCtrl+Shift+E', click: () => send('exportGLB') },
        { label: 'Export Compact GLB (web viewers)…', click: () => send('exportGLBCompact') },
        { label: 'Export OBJ (still meshes)…', click: () => send('exportOBJ') },
        { label: 'Playblast to Video…', click: () => send('playblast') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: (_m, w) => (focusedText() ? w?.webContents.undo() : send('undo')) },
        { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', click: (_m, w) => (focusedText() ? w?.webContents.redo() : send('redo')) },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        { type: 'separator' },
        { label: 'Duplicate', click: () => send('duplicate') },
        { label: 'Delete', click: () => send('delete') },
        { label: 'Group', click: () => send('group') },
        { label: 'Parent (P)', click: () => send('parent') },
        { label: 'Unparent (Shift+P)', click: () => send('unparent') },
      ],
    },
    {
      label: 'Create',
      submenu: ['cube', 'sphere', 'cylinder', 'plane', 'torus'].map((k) => ({ label: k[0].toUpperCase() + k.slice(1), click: () => send(k) }))
        .concat([{ type: 'separator' }, { label: 'Camera from View', click: () => send('camera') }, { label: 'Joint Tool', click: () => send('jointTool') }]),
    },
    {
      label: 'Mesh',
      submenu: [
        { label: 'Extrude Faces', click: () => send('extrude') },
        { label: 'Inset Faces', click: () => send('inset') },
        { label: 'Bevel Edges', click: () => send('bevel') },
        { label: 'Loop Cut', click: () => send('loopCut') },
        { label: 'Select Edge Loop', click: () => send('edgeLoop') },
        { label: 'Delete Faces', click: () => send('deleteFaces') },
      ],
    },
    {
      label: 'Rig',
      submenu: [
        { label: 'Joint Tool', click: () => send('jointTool') },
        { label: 'Bind Skin', click: () => send('bind') },
        { label: 'Unbind Skin', click: () => send('unbind') },
      ],
    },
    {
      label: 'Animate',
      submenu: [
        { label: 'Set Key (S)', click: () => send('setKey') },
        { label: 'Key Translate', click: () => send('keyT') },
        { label: 'Key Rotate', click: () => send('keyR') },
        { label: 'Delete Keys on This Frame', click: () => send('delKeys') },
        { type: 'separator' },
        { label: 'Play or Pause', click: () => send('play') },
        { label: 'Show or Hide Graph Editor', click: () => send('graph') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Frame All', click: () => send('frameAll') },
        { type: 'separator' },
        { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'How Lathe Works', click: () => send('help') }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Text fields keep their own undo; the graph undo applies everywhere else.
let textFocused = false;
ipcMain.on('text-focus', (_e, v) => { textFocused = !!v; });
const focusedText = () => textFocused;

app.whenReady().then(() => {
  if (headless) app.dock?.hide();
  buildMenu();
  createWindow();
  // Control socket: scripts and Claude can drive Lathe (see shared/automation/README.md).
  startControl({ app: 'lathe', version: app.getVersion(), getWindow: () => win, quit: forceQuit, allowWrite: (p) => allowed.add(p), allowFolder: (d) => allowedDirs.add(d) });
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) { allowClose = false; createWindow(); } });
});
app.on('before-quit', () => { quitting = true; });
// Quits without the unsaved-changes question (app.quit over the control socket, and headless runs).
function forceQuit() { allowClose = true; quitting = true; win?.destroy(); app.quit(); }
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
