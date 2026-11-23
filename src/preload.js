'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('downloader', {
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  defaultFolder: () => ipcRenderer.invoke('default-folder'),
  loadPreferences: () => ipcRenderer.invoke('load-preferences'),
  saveToken: (token) => ipcRenderer.invoke('save-token', token),
  saveFolder: (folder) => ipcRenderer.invoke('save-folder', folder),
  removeRepos: (repos) => ipcRenderer.invoke('remove-repos', repos),
  archiveMany: (options) => ipcRenderer.invoke('archive-many', options),
  archive: (options) => ipcRenderer.invoke('archive', options),
  openFolder: (folder) => ipcRenderer.invoke('open-folder', folder),
  onProgress: (callback) => {
    const handler = (_event, message) => callback(message);
    ipcRenderer.on('archive-progress', handler);
    return () => ipcRenderer.removeListener('archive-progress', handler);
  }
});
