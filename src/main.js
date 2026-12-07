'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { isApplicationPage } = require('./application-page');
const { runArchive, listOwnerRepos, listStarredRepos } = require('./worker');
const { createPreferences, uniqueRepos, uniqueOwners } = require('./preferences');
const { createSharedSettings } = require('./shared-settings');
const { startLanServer, listAddresses } = require('./lan-server');
const { createSchedule } = require('./schedule');

const MAX_REPOSITORIES = 1000;
const page = path.join(__dirname, 'index.html');
let window;
let preferences;
let sharedSettings;
let active;
let quitting = false;
let closing = false;
let completedFolder;
let lan;
let lanStarting = false;
let schedule;
let scheduledPreparing = false;
const scheduleTime = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

function sendToWindow(channel, message) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, message);
}

function applicationDirectory() {
  const portableDirectory = process.env.PORTABLE_EXECUTABLE_DIR;
  if (!app.isPackaged) return app.getAppPath();
  // The portable launcher extracts Electron to a temporary directory.
  return portableDirectory && path.isAbsolute(portableDirectory)
    ? portableDirectory
    : path.dirname(app.getPath('exe'));
}

function downloadFolder(prefs) {
  if (typeof prefs.folder === 'string' && path.isAbsolute(prefs.folder)) return prefs.folder;
  return path.join(applicationDirectory(), 'Downloads');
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
  window.on('closed', () => {
    lan?.close();
    lan = undefined;
    window = undefined;
    if (schedule) schedule.configure(schedule.status());
  });
  window.loadFile(page);
}

app.whenReady().then(async () => {
  preferences = createPreferences(path.join(app.getPath('userData'), 'preferences.json'));
  sharedSettings = createSharedSettings(applicationDirectory());
  schedule = createSchedule(runScheduledBackup, () => Boolean(window) && !active && !quitting,
    error => sendToWindow('scheduled-backup', { error: error.message }));
  const prefs = await preferences.read().catch(() => ({}));
  if (typeof prefs.schedule?.time === 'string' && scheduleTime.test(prefs.schedule.time)) {
    schedule.configure({ enabled: prefs.schedule.enabled === true, time: prefs.schedule.time });
  }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('before-quit', event => {
  if (!active) return;
  event.preventDefault();
  quitting = true;
  cancel();
});
app.on('will-quit', () => schedule?.close());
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
handle('reset-folder', async () => {
  const prefs = await preferences.update(value => { delete value.folder; });
  return downloadFolder(prefs);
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
    savedToken: await sharedSettings.hasToken() || Boolean(prefs.encryptedToken),
    repos: await sharedSettings.readRepos(prefs.repos),
    owners: await sharedSettings.readOwners([]),
    syncStarred: await sharedSettings.readStarredSync(),
    folder: downloadFolder(prefs),
    schedule: schedule.status(),
    lan: lan && { url: lan.url, code: lan.code },
    lanAddresses: listAddresses(),
    lanHost: prefs.lanHost || null
  };
});
handle('save-token', async token => {
  if (typeof token !== 'string' || !/^[!-~]{1,4096}$/.test(token.trim())) {
    throw new Error('Enter a valid GitHub token before saving.');
  }
  await sharedSettings.saveToken(token.trim());
  await clearLegacyToken();
});
async function clearLegacyToken() {
  if ((await preferences.read()).encryptedToken) {
    await preferences.update(prefs => { delete prefs.encryptedToken; });
  }
}
handle('clear-token', async () => {
  await sharedSettings.clearToken();
  await clearLegacyToken();
});
async function resolveToken(rawToken, useSavedToken) {
  let token = (typeof rawToken === 'string' ? rawToken : '').trim();
  if (!token && useSavedToken) token = await sharedSettings.readToken();
  if (!token && useSavedToken) {
    const prefs = await preferences.read();
    if (prefs.encryptedToken) {
      if (!secureStorageAvailable()) throw new Error('Secure OS token storage is unavailable.');
      try {
        token = safeStorage.decryptString(Buffer.from(prefs.encryptedToken, 'base64'));
      } catch {
        throw new Error('Could not read the saved token. Clear it and enter a new token.');
      }
    }
  }
  return token;
}

async function rememberRepo(repo) {
  const [normalized] = uniqueRepos([repo]);
  const prefs = await preferences.read();
  return sharedSettings.updateRepos(prefs.repos, repos => {
    const updated = uniqueRepos([normalized, ...repos]);
    if (updated.length > MAX_REPOSITORIES) throw new Error('The repository list is full. Remove an entry before adding another.');
    return updated;
  });
}

// Merge every repository owned by the given account into the shared list. Returns the
// updated list plus how many were newly added. Caps at MAX_REPOSITORIES.
async function mergeOwnerRepos(found, fallbackRepos) {
  let added = 0;
  const repos = await sharedSettings.updateRepos(fallbackRepos, current => {
    const merged = uniqueRepos([...current, ...found]);
    if (merged.length > MAX_REPOSITORIES) {
      throw new Error(`Adding these repositories would exceed the ${MAX_REPOSITORIES.toLocaleString('en-US')} repository limit. Remove some entries first.`);
    }
    added = merged.length - current.length;
    return merged;
  });
  return { repos, added };
}

async function addOwnerRepos(input) {
  if (typeof input?.token !== 'string' || !/^[!-~]{0,4096}$/.test(input.token.trim())) {
    throw new Error('Invalid GitHub token format.');
  }
  const token = await resolveToken(input.token, input.useSavedToken === true);
  const controller = new AbortController();
  const { owner, repos: found } = await listOwnerRepos(input?.owner, token, controller.signal);
  if (!found.length) {
    throw new Error('No repositories found for that account. Check the name, and that the token can see them.');
  }
  const prefs = await preferences.read();
  const { repos, added } = await mergeOwnerRepos(found, prefs.repos);
  const owners = input?.track === true
    ? await sharedSettings.updateOwners([], current => [...current, owner])
    : await sharedSettings.readOwners([]);
  return { repos, owners, owner, found: found.length, added };
}

async function addStarredRepos(input) {
  if (typeof input?.token !== 'string' || !/^[!-~]{0,4096}$/.test(input.token.trim())) {
    throw new Error('Invalid GitHub token format.');
  }
  const token = await resolveToken(input.token, input.useSavedToken === true);
  if (!token) throw new Error('A GitHub token is required to import starred repositories.');
  const controller = new AbortController();
  const found = await listStarredRepos(token, controller.signal);
  if (!found.length) throw new Error('No starred repositories found for that token.');
  const prefs = await preferences.read();
  const { repos, added } = await mergeOwnerRepos(found, prefs.repos);
  return { repos, found: found.length, added };
}

handle('add-repo', rememberRepo);
handle('add-owner-repos', addOwnerRepos);
handle('add-starred-repos', addStarredRepos);
handle('set-starred-sync', enabled => sharedSettings.setStarredSync(enabled === true));
handle('clear-owners', () => sharedSettings.updateOwners([], () => []));
handle('remove-repos', async repos => {
  if (!Array.isArray(repos)) throw new Error('Invalid selection.');
  const selected = new Set(uniqueRepos(repos).map(repo => repo.toLowerCase()));
  const prefs = await preferences.read();
  return sharedSettings.updateRepos(prefs.repos, current => current.filter(repo => !selected.has(repo.toLowerCase())));
});
handle('list-lan-addresses', async () => {
  const prefs = await preferences.read();
  return { addresses: listAddresses(), selected: prefs.lanHost || null };
});
handle('start-lan', async options => {
  const opts = options && typeof options === 'object' ? options : { allowWithoutCode: options === true };
  if (lan) return { url: lan.url, code: lan.code };
  if (lanStarting) throw new Error('The LAN server is already starting.');
  lanStarting = true;
  const ownerWindow = window;
  try {
    const available = listAddresses();
    const prefs = await preferences.read();
    let host = typeof opts.host === 'string' && opts.host ? opts.host : prefs.lanHost;
    if (host && !available.includes(host)) host = undefined;
    const server = await startLanServer({
      addRepo: async repo => {
        const repos = await rememberRepo(repo);
        sendToWindow('repositories-updated', repos);
      },
      addOwner: async value => {
        const token = await resolveToken('', true).catch(() => '');
        const { owner, repos: found } = await listOwnerRepos(value, token);
        if (!found.length) throw new Error('No repositories found for that account.');
        const prefs = await preferences.read();
        const { repos, added } = await mergeOwnerRepos(found, prefs.repos);
        sendToWindow('repositories-updated', repos);
        return { owner, added, found: found.length };
      },
      addStarred: async () => {
        const token = await resolveToken('', true).catch(() => '');
        if (!token) throw new Error('No saved token, so starred repositories cannot be imported.');
        const found = await listStarredRepos(token);
        if (!found.length) throw new Error('No starred repositories found for the saved token.');
        const prefs = await preferences.read();
        const { repos, added } = await mergeOwnerRepos(found, prefs.repos);
        sendToWindow('repositories-updated', repos);
        return { added, found: found.length };
      }
    }, { host, allowWithoutCode: opts.allowWithoutCode === true });
    if (window !== ownerWindow || quitting) {
      server.close();
      throw new Error('The app is closing.');
    }
    lan = server;
    if (server.host && server.host !== prefs.lanHost) {
      await preferences.update(current => { current.lanHost = server.host; });
    }
    return { url: lan.url, code: lan.code };
  } finally {
    lanStarting = false;
  }
});
handle('stop-lan', () => {
  lan?.close();
  lan = undefined;
});
handle('save-schedule', async value => {
  if (typeof value?.enabled !== 'boolean' || typeof value.time !== 'string' || !scheduleTime.test(value.time)) {
    throw new Error('Choose a valid daily backup time.');
  }
  const settings = { enabled: value.enabled, time: value.time };
  await preferences.update(prefs => { prefs.schedule = settings; });
  schedule.configure(settings);
  return schedule.status();
});

// Before a scheduled backup, pull in any repositories created under tracked
// accounts since last time. Each account is best-effort: one that cannot be
// listed is skipped so the backup still runs.
async function syncTrackedOwners(prefs) {
  const owners = await sharedSettings.readOwners([]).catch(() => []);
  const syncStarred = await sharedSettings.readStarredSync().catch(() => false);
  if (!owners.length && !syncStarred) return;
  const token = await resolveToken('', true).catch(() => '');
  let changed = false;
  for (const owner of owners) {
    if (!window || quitting) return;
    try {
      const { repos: found } = await listOwnerRepos(owner, token);
      if (!found.length) continue;
      const { added } = await mergeOwnerRepos(found, prefs.repos);
      if (added > 0) changed = true;
    } catch {
      // Skip an account that cannot be listed right now.
    }
  }
  if (syncStarred && token) {
    if (!window || quitting) return;
    try {
      const found = await listStarredRepos(token);
      if (found.length) {
        const { added } = await mergeOwnerRepos(found, prefs.repos);
        if (added > 0) changed = true;
      }
    } catch {
      // Skip starred sync if it cannot be listed right now.
    }
  }
  if (changed) sendToWindow('repositories-updated', await sharedSettings.readRepos(prefs.repos));
}

async function runScheduledBackup() {
  scheduledPreparing = true;
  sendToWindow('scheduled-backup', { starting: true, schedule: schedule.status() });
  try {
    const prefs = await preferences.read();
    await syncTrackedOwners(prefs);
    const repos = await sharedSettings.readRepos(prefs.repos);
    if (!window || quitting) return;
    if (!repos.length) throw new Error('No saved repositories to back up.');
    const result = await archiveMany({ repos, token: '', useSavedToken: true, latestReleaseOnly: true },
      message => sendToWindow('archive-progress', message));
    sendToWindow('scheduled-backup', result);
  } finally {
    scheduledPreparing = false;
  }
}

handle('cancel', cancel);
handle('archive-many', (input, sender) => {
  if (scheduledPreparing) throw new Error('A scheduled archive is already running.');
  return archiveMany(input, message => {
    if (!sender.isDestroyed()) sender.send('archive-progress', message);
  });
});

async function archiveMany(input, progress) {
  if (active) throw new Error('An archive is already running.');
  if (!Array.isArray(input?.repos) || !input.repos.length || input.repos.length > MAX_REPOSITORIES) {
    throw new Error(`Select up to ${MAX_REPOSITORIES.toLocaleString('en-US')} repositories per batch.`);
  }
  if (typeof input.token !== 'string' || !/^[!-~]{0,4096}$/.test(input.token.trim())) {
    throw new Error('Invalid GitHub token format.');
  }
  const repos = uniqueRepos(input.repos);
  const controller = new AbortController();
  active = controller;
  completedFolder = undefined;
  const results = [];
  try {
    const prefs = await preferences.read();
    const folder = downloadFolder(prefs);
    const token = await resolveToken(input.token, input.useSavedToken === true);
    for (const [index, repo] of repos.entries()) {
      if (controller.signal.aborted) break;
      const position = `${index + 1}/${repos.length}`;
      progress({ stage: `Repository ${position}`, detail: repo });
      let result;
      try {
        result = await runArchive({ repo, token, folder, latestReleaseOnly: input.latestReleaseOnly === true }, message => {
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
        entry.warning = 'Backup finished, but the shared repository list could not be updated.';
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
}
