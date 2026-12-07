'use strict';
const { contextBridge, ipcRenderer } = require('electron');
function subscribe(channel, callback) {
  const handler = (_event, message) => callback(message);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}
contextBridge.exposeInMainWorld('downloader', {
  resetFolder: () => ipcRenderer.invoke('reset-folder'),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  loadPreferences: () => ipcRenderer.invoke('load-preferences'),
  saveToken: token => ipcRenderer.invoke('save-token', token),
  clearToken: () => ipcRenderer.invoke('clear-token'),
  addRepo: repo => ipcRenderer.invoke('add-repo', repo),
  addOwnerRepos: payload => ipcRenderer.invoke('add-owner-repos', payload),
  addStarredRepos: payload => ipcRenderer.invoke('add-starred-repos', payload),
  setStarredSync: enabled => ipcRenderer.invoke('set-starred-sync', enabled),
  clearOwners: () => ipcRenderer.invoke('clear-owners'),
  removeRepos: repos => ipcRenderer.invoke('remove-repos', repos),
  archiveMany: options => ipcRenderer.invoke('archive-many', options),
  cancel: () => ipcRenderer.invoke('cancel'),
  openFolder: () => ipcRenderer.invoke('open-folder'),
  startLan: options => ipcRenderer.invoke('start-lan', options),
  listLanAddresses: () => ipcRenderer.invoke('list-lan-addresses'),
  stopLan: () => ipcRenderer.invoke('stop-lan'),
  saveSchedule: settings => ipcRenderer.invoke('save-schedule', settings),
  onProgress: callback => subscribe('archive-progress', callback),
  onRepositoriesUpdated: callback => subscribe('repositories-updated', callback),
  onScheduledBackup: callback => subscribe('scheduled-backup', callback)
});
