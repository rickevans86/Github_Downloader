'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('downloader', {
  resetFolder: () => ipcRenderer.invoke('reset-folder'),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  loadPreferences: () => ipcRenderer.invoke('load-preferences'),
  saveToken: token => ipcRenderer.invoke('save-token', token),
  clearToken: () => ipcRenderer.invoke('clear-token'),
  addRepo: repo => ipcRenderer.invoke('add-repo', repo),
  removeRepos: repos => ipcRenderer.invoke('remove-repos', repos),
  archiveMany: options => ipcRenderer.invoke('archive-many', options),
  cancel: () => ipcRenderer.invoke('cancel'),
  openFolder: () => ipcRenderer.invoke('open-folder'),
  onProgress: callback => {
    const handler = (_event, message) => callback(message);
    ipcRenderer.on('archive-progress', handler);
    return () => ipcRenderer.removeListener('archive-progress', handler);
  }
});
