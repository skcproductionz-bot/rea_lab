// The only bridge between the page and the computer: a few narrow, dialog-gated calls.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('native', {
  saveDialog: (opts) => ipcRenderer.invoke('save-dialog', opts),
  openFile: (opts) => ipcRenderer.invoke('open-file', opts),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  writeFile: (path, data) => ipcRenderer.invoke('write-file', path, data),
  optimizeGLB: (data, level) => ipcRenderer.invoke('optimize-glb', data, level),
  confirm: (message) => ipcRenderer.invoke('confirm', message),
  setDocument: (d) => ipcRenderer.send('set-document', d),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, action, arg) => cb(action, arg)),
  onBeforeClose: (check) => ipcRenderer.on('before-close', async () => { if (await check()) ipcRenderer.send('close-ok'); else ipcRenderer.send('close-cancel'); }),
});

const isText = (el) => el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && /^(text|number|search)$/.test(el.type)));
window.addEventListener('focusin', (e) => ipcRenderer.send('text-focus', isText(e.target)));
window.addEventListener('focusout', () => ipcRenderer.send('text-focus', false));
