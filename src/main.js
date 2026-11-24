'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { isApplicationPage } = require('./application-page');
const { runArchive } = require('./worker');
const { createPreferences, uniqueRepos } = require('./preferences');

const page = path.join(__dirname, 'index.html');
let window;
let preferences;
let active;
let quitting = false;
let closing = false;
let completedFolder;

function downloadFolder(prefs) {
  if (typeof prefs.folder === 'string' && path.isAbsolute(prefs.folder)) return prefs.folder;
  // The portable launcher extracts Electron to a temporary directory.
  const portableDirectory = process.env.PORTABLE_EXECUTABLE_DIR;
  const appDirectory = app.isPackaged
    ? (portableDirectory && path.isAbsolute(portableDirectory) ? portableDirectory : path.dirname(app.getPath('exe')))
    : app.getAppPath();
  return path.join(appDirectory, 'Downloads');
}

function createWindow() {
  window = new BrowserWindow({
    width: 900, height: 780, minWidth: 680, minHeight: 560,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true,
      nodeIntegration: false, sandbox: true
    }
  });
  window.setMenuBarVisibility(false);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.on('close', event => {
    if (!active) return;
    event.preventDefault();
    closing = true;
    cancel();
  });
  window.loadFile(page);
}

app.whenReady().then(() => {
  preferences = createPreferences(path.join(app.getPath('userData'), 'preferences.json'));
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('before-quit', event => {
  if (!active) return;
  event.preventDefault();
  quitting = true;
  cancel();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

function handle(channel, callback) {
  ipcMain.handle(channel, (event, input) => {
    const frame = event.senderFrame;
    if (event.sender !== window?.webContents || !frame || frame.parent || !isApplicationPage(frame.url, page)) {
      throw new Error('Untrusted application frame.');
    }
    return callback(input, event.sender);
  });
}

function secureStorageAvailable() {
  if (!safeStorage.isEncryptionAvailable()) return false;
  if (process.platform !== 'linux') return true;
  return ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(safeStorage.getSelectedStorageBackend());
}

function cancel() {
  active?.abort(new Error('Download cancelled.'));
}

handle('choose-folder', async () => {
  const result = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] });
  if (result.canceled) return null;
  const folder = result.filePaths[0];
  await preferences.update(prefs => { prefs.folder = folder; });
  return folder;
});
handle('open-folder', async () => {
  const folder = completedFolder;
  const stat = folder && await fs.stat(folder).catch(() => null);
  if (!stat?.isDirectory() || await shell.openPath(folder)) {
    throw new Error('Could not open the completed archive folder.');
  }
});
handle('load-preferences', async () => {
  const prefs = await preferences.read();
  return {
    savedToken: Boolean(prefs.encryptedToken),
    repos: prefs.repos,
    folder: downloadFolder(prefs)
  };
});
handle('save-token', async token => {
  if (typeof token !== 'string' || !/^[!-~]{1,4096}$/.test(token.trim())) {
    throw new Error('Enter a valid GitHub token before saving.');
  }
  if (!secureStorageAvailable()) throw new Error('Secure OS token storage is unavailable.');
  const encrypted = safeStorage.encryptString(token.trim()).toString('base64');
  await preferences.update(prefs => { prefs.encryptedToken = encrypted; });
});
handle('clear-token', () => preferences.update(prefs => { delete prefs.encryptedToken; }).then(() => undefined));
async function rememberRepo(repo) {
  const prefs = await preferences.update(current => {
    current.repos = uniqueRepos([repo, ...current.repos]).slice(0, 200);
  });
  return prefs.repos;
}

handle('add-repo', rememberRepo);
handle('remove-repos', async repos => {
  if (!Array.isArray(repos)) throw new Error('Invalid selection.');
  const selected = new Set(uniqueRepos(repos).map(repo => repo.toLowerCase()));
  const prefs = await preferences.update(value => {
    value.repos = value.repos.filter(repo => !selected.has(repo.toLowerCase()));
  });
  return prefs.repos;
});
handle('cancel', cancel);
handle('archive-many', async (input, sender) => {
  if (active) throw new Error('An archive is already running.');
  if (!Array.isArray(input?.repos) || !input.repos.length || input.repos.length > 100) {
    throw new Error('Select 1 to 100 repositories.');
  }
  if (typeof input.token !== 'string' || !/^[!-~]{0,4096}$/.test(input.token.trim())) {
    throw new Error('Invalid GitHub token format.');
  }
  const repos = uniqueRepos(input.repos);
  const controller = new AbortController();
  active = controller;
  completedFolder = undefined;
  const results = [];
  const progress = message => {
    if (!sender.isDestroyed()) sender.send('archive-progress', message);
  };
  try {
    const prefs = await preferences.read();
    const folder = downloadFolder(prefs);
    let token = input.token.trim();
    if (!token && input.useSavedToken && prefs.encryptedToken) {
      if (!secureStorageAvailable()) throw new Error('Secure OS token storage is unavailable.');
      try {
        token = safeStorage.decryptString(Buffer.from(prefs.encryptedToken, 'base64'));
      } catch {
        throw new Error('Could not read the saved token. Clear it and enter a new token.');
      }
    }
    for (const [index, repo] of repos.entries()) {
      if (controller.signal.aborted) break;
      const position = `${index + 1}/${repos.length}`;
      progress({ stage: `Repository ${position}`, detail: repo });
      let result;
      try {
        result = await runArchive({ repo, token, folder }, message => {
          progress({ ...message, stage: `${position} · ${message.stage}` });
        }, controller.signal);
      } catch (error) {
        if (controller.signal.aborted) break;
        results.push({ repo, ok: false, error: error.message });
        continue;
      }
      completedFolder = repos.length === 1 ? result.folder : folder;
      const entry = { repo, ok: true, ...result };
      results.push(entry);
      try {
        await rememberRepo(repo);
      } catch {
        entry.warning = 'Archive saved, but repository history could not be updated.';
      }
    }
    return { results, cancelled: controller.signal.aborted };
  } finally {
    active = undefined;
    if (quitting) app.quit();
    else if (closing) {
      closing = false;
      window.close();
    }
  }
});
