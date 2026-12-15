// The only bridge between the page and the computer: a few narrow, dialog-gated calls.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('native', {
  saveDialog: (opts) => ipcRenderer.invoke('save-dialog', opts),
  openFile: (opts) => ipcRenderer.invoke('open-file', opts),
  writeFile: (path, data) => ipcRenderer.invoke('write-file', path, data),
  confirm: (message) => ipcRenderer.invoke('confirm', message),
  setDocument: (d) => ipcRenderer.send('set-document', d),
  importDialog: () => ipcRenderer.invoke('import-dialog'),
  importFiles: (files) => ipcRenderer.invoke('import-paths', [...files].map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
  reopenMedia: (paths) => ipcRenderer.invoke('reopen-media', paths),
  thumbnail: (path, t) => ipcRenderer.invoke('thumbnail', path, t),
  peaks: (path) => ipcRenderer.invoke('peaks', path),
  makeProxy: (path, dur) => ipcRenderer.invoke('make-proxy', path, dur),
  onProxyProgress: (cb) => ipcRenderer.on('proxy-progress', (_e, p, f) => cb(p, f)),
  ffmpegInfo: () => ipcRenderer.invoke('ffmpeg-info'),
  exportStart: (opts) => ipcRenderer.invoke('export-start', opts),
  exportFrame: (bytes) => ipcRenderer.invoke('export-frame', bytes),
  exportFinish: (cancel) => ipcRenderer.invoke('export-finish', cancel),
  reveal: (p) => ipcRenderer.invoke('reveal', p),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, action, arg) => cb(action, arg)),
  onBeforeClose: (check) => ipcRenderer.on('before-close', async () => { if (await check()) ipcRenderer.send('close-ok'); else ipcRenderer.send('close-cancel'); }),
});

const isText = (el) => el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && /^(text|number|search)$/.test(el.type)));
window.addEventListener('focusin', (e) => ipcRenderer.send('text-focus', isText(e.target)));
window.addEventListener('focusout', () => ipcRenderer.send('text-focus', false));
