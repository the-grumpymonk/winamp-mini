// Bridge for the Visualizer picker window only.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('bridge', {
  get: () => ipcRenderer.invoke('viz:get'),
  cmd: (c) => ipcRenderer.invoke('viz:cmd', c),
  close: () => ipcRenderer.invoke('viz:close'),
  onUpdate: (cb) => ipcRenderer.on('viz:update', (e, s) => cb(s)),
});
