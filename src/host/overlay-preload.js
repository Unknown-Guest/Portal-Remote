const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('bar', { disconnect: () => ipcRenderer.send('overlay-disconnect') });
