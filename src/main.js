'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { runArchive, parseRepo } = require('./worker');
const storePath = () => path.join(app.getPath('userData'), 'preferences.json');
async function readStore() { try { return JSON.parse(await fs.readFile(storePath(), 'utf8')); } catch { return {}; } }
async function writeStore(value) { await fs.mkdir(path.dirname(storePath()), {recursive:true}); await fs.writeFile(storePath(), JSON.stringify(value, null, 2), {mode:0o600}); }
const normalizedRepo = (value) => { const {owner,repo} = parseRepo(value); return `${owner}/${repo}`; };
let window;
let active = false;
function createWindow() {
  window = new BrowserWindow({ width: 900, height: 730, minWidth: 680, minHeight: 560, webPreferences: {
    preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true
  }});
  window.setMenuBarVisibility(false);
  window.loadFile(path.join(__dirname, 'index.html'));
}
app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
ipcMain.handle('choose-folder', async () => {
  const r = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('default-folder', () => app.getPath('downloads'));
ipcMain.handle('open-folder', async (_e, folder) => {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) return false;
  try { const st = await fs.stat(folder); if (!st.isDirectory()) return false; await shell.openPath(folder); return true; } catch { return false; }
});
ipcMain.handle('archive', async (event, input) => {
  if (active) throw new Error('An archive is already running.');
  active = true;
  try {
    return await runArchive(input, (msg) => {
      if (!event.sender.isDestroyed()) event.sender.send('archive-progress', msg);
    });
  } finally { active = false; }
});
ipcMain.handle('load-preferences', async () => {
  const prefs = await readStore();
  let token = '';
  if (prefs.encryptedToken && safeStorage.isEncryptionAvailable()) {
    try { token = safeStorage.decryptString(Buffer.from(prefs.encryptedToken, 'base64')); } catch { /* token unavailable */ }
  }
  return { token, savedToken: !!prefs.encryptedToken, repos: Array.isArray(prefs.repos) ? prefs.repos : [], folder: prefs.folder || app.getPath('downloads') };
});
ipcMain.handle('save-token', async (_event, token) => {
  if (typeof token !== 'string' || token.length > 4096) throw new Error('Invalid token.');
  const prefs = await readStore();
  if (token && !safeStorage.isEncryptionAvailable()) throw new Error('Secure OS token storage is unavailable. Token was not saved.');
  if (token) prefs.encryptedToken = safeStorage.encryptString(token.trim()).toString('base64');
  else delete prefs.encryptedToken;
  await writeStore(prefs);
  return true;
});
ipcMain.handle('save-folder', async (_event, folder) => {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('Invalid folder.');
  const prefs = await readStore(); prefs.folder = folder; await writeStore(prefs); return true;
});
ipcMain.handle('remove-repos', async (_event, repos) => {
  if (!Array.isArray(repos)) throw new Error('Invalid selection.');
  const selected = new Set(repos.map(normalizedRepo));
  const prefs = await readStore(); prefs.repos = (prefs.repos || []).filter(r => !selected.has(r));
  await writeStore(prefs); return prefs.repos;
});
ipcMain.handle('archive-many', async (event, input) => {
  if (active) throw new Error('An archive is already running.');
  if (!Array.isArray(input?.repos) || !input.repos.length || input.repos.length > 100) throw new Error('Select 1 to 100 repositories.');
  const repos = [...new Set(input.repos.map(normalizedRepo))];
  active = true;
  const results = [];
  try {
    for (let i = 0; i < repos.length; i++) {
      const repo = repos[i];
      if (!event.sender.isDestroyed()) event.sender.send('archive-progress', {stage:`Repository ${i+1}/${repos.length}`,detail:repo});
      try {
        const result = await runArchive({repo, token:input.token, folder:input.folder}, msg => {
          if (!event.sender.isDestroyed()) event.sender.send('archive-progress', {stage:`${i+1}/${repos.length} · ${msg.stage}`,detail:msg.detail});
        });
        results.push({repo, ok:true, ...result});
        const prefs = await readStore();
        prefs.repos = [repo, ...(prefs.repos || []).filter(r => r !== repo)].slice(0, 200);
        await writeStore(prefs);
      } catch (error) { results.push({repo, ok:false, error:error.message}); }
    }
    return results;
  } finally { active = false; }
});
