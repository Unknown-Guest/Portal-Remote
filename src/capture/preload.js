const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('main', {
  send: (m) => ipcRenderer.send('capture', m),
  on: (fn) => ipcRenderer.on('capture', (_e, m) => fn(m)),
});
