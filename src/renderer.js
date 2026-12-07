'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const downloader = window.downloader;
  let busy = false;
  let addingRepo = false;
  let history = [];
  let owners = [];
  let lanRunning = false;
  const checked = () => [...document.querySelectorAll('.repo-check:checked')].map(el => el.value);

  function renderHistory() {
    const selected = new Set(checked().map(repo => repo.toLowerCase()));
    $('history').replaceChildren();
    if (!history.length) {
      $('history').textContent = 'No repositories in the list yet.';
      return;
    }
    for (const repo of history) {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.className = 'repo-check';
      box.value = repo;
      box.checked = selected.has(repo.toLowerCase());
      label.append(box, document.createTextNode(`https://github.com/${repo}`));
      $('history').append(label);
    }
  }

  function showError(error) {
    $('error').textContent = error.message;
  }

  function renderOwners() {
    $('owners-status').textContent = owners.length
      ? `Syncing new repositories from: ${owners.join(', ')}`
      : 'Not syncing any accounts. Use "Add all from user" with the sync option to start.';
    $('clear-owners').disabled = !owners.length;
  }

  async function loadPreferences() {
    const prefs = await downloader.loadPreferences();
    history = prefs.repos;
    owners = prefs.owners || [];
    $('sync-starred').checked = prefs.syncStarred === true;
    $('folder').value = prefs.folder;
    $('use-saved').checked = prefs.savedToken;
    $('use-saved').disabled = !prefs.savedToken;
    $('clear-token').disabled = !prefs.savedToken;
    renderHistory();
    renderOwners();
    renderLanAddresses(prefs.lanAddresses, prefs.lanHost);
    showLan(prefs.lan);
    $('schedule-enabled').checked = prefs.schedule.enabled;
    $('schedule-time').value = prefs.schedule.time;
    showSchedule(prefs.schedule);
  }

  function renderLanAddresses(addresses, selected) {
    const select = $('lan-address-select');
    select.innerHTML = '';
    if (!addresses || !addresses.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'No network address detected';
      select.append(option);
      select.disabled = true;
      return;
    }
    for (const address of addresses) {
      const option = document.createElement('option');
      option.value = address;
      option.textContent = address;
      select.append(option);
    }
    if (selected && addresses.includes(selected)) select.value = selected;
  }

  function showLan(lan) {
    lanRunning = Boolean(lan);
    $('lan-toggle').textContent = lan ? 'Stop LAN server' : 'Start LAN server';
    $('lan-status').hidden = !lan;
    $('lan-no-code').disabled = lanRunning;
    $('lan-address-select').disabled = lanRunning || $('lan-address-select').options.length === 0
      || !$('lan-address-select').value;
    if (lan) $('lan-no-code').checked = lan.code === null;
    $('lan-address').textContent = lan ? lan.url : '';
    $('lan-code').textContent = lan
      ? (lan.code ? `Access code: ${lan.code}` : 'Anyone who can reach this page can add repositories.')
      : '';
  }

  function showSchedule(schedule) {
    $('schedule-status').textContent = schedule.next
      ? `Next backup: ${new Date(schedule.next).toLocaleString()}`
      : 'Daily backups are off.';
  }

  function setBusy(value) {
    busy = value;
    $('start').disabled = value || addingRepo;
    $('latest-release-only').disabled = value;
    $('add-repo').disabled = value || addingRepo;
    $('add-owner').disabled = value || addingRepo;
    $('add-starred').disabled = value || addingRepo;
    $('browse').disabled = value;
    $('reset-folder').disabled = value;
    $('remove-selected').disabled = value;
    $('cancel').hidden = !value;
    $('progress').hidden = !value;
  }

  loadPreferences().catch(showError).finally(() => {
    $('start').disabled = false;
    $('add-repo').disabled = false;
    $('add-owner').disabled = false;
    $('add-starred').disabled = false;
  });
  $('add-repo').addEventListener('click', async () => {
    if (busy || addingRepo) return;
    const input = $('repo');
    const value = input.value;
    if (!value.trim()) {
      showError(new Error('Enter a GitHub repository URL to add it to the list.'));
      input.focus();
      return;
    }
    addingRepo = true;
    $('start').disabled = true;
    $('add-repo').disabled = true;
    $('error').textContent = '';
    try {
      history = await downloader.addRepo(value);
      renderHistory();
      if (input.value === value) input.value = '';
      if (!busy) $('detail').textContent = `Saved ${history[0]} to the list.`;
    } catch (error) {
      showError(error);
    } finally {
      addingRepo = false;
      $('start').disabled = busy;
      $('add-repo').disabled = busy;
      $('add-owner').disabled = busy;
    }
  });
  $('add-owner').addEventListener('click', async () => {
    if (busy || addingRepo) return;
    const input = $('repo');
    const value = input.value;
    if (!value.trim()) {
      showError(new Error('Enter a GitHub username or organisation to add all of its repositories.'));
      input.focus();
      return;
    }
    addingRepo = true;
    $('start').disabled = true;
    $('add-repo').disabled = true;
    $('add-owner').disabled = true;
    $('error').textContent = '';
    if (!busy) $('detail').textContent = 'Fetching repositories…';
    try {
      const result = await downloader.addOwnerRepos({
        owner: value, token: $('token').value,
        useSavedToken: $('use-saved').checked, track: $('track-owner').checked
      });
      history = result.repos;
      owners = result.owners;
      renderHistory();
      renderOwners();
      if (input.value === value) input.value = '';
      if (!busy) {
        $('detail').textContent = `Added ${result.added} new repository(ies) from ${result.owner} `
          + `(${result.found} found).`
          + ($('track-owner').checked ? ' The daily backup will keep it in sync.' : '');
      }
    } catch (error) {
      showError(error);
    } finally {
      addingRepo = false;
      $('start').disabled = busy;
      $('add-repo').disabled = busy;
      $('add-owner').disabled = busy;
    }
  });
  $('add-starred').addEventListener('click', async () => {
    if (busy || addingRepo) return;
    addingRepo = true;
    $('start').disabled = true;
    $('add-repo').disabled = true;
    $('add-owner').disabled = true;
    $('add-starred').disabled = true;
    $('error').textContent = '';
    if (!busy) $('detail').textContent = 'Fetching starred repositories…';
    try {
      const result = await downloader.addStarredRepos({
        token: $('token').value, useSavedToken: $('use-saved').checked
      });
      history = result.repos;
      renderHistory();
      if (!busy) {
        $('detail').textContent = `Added ${result.added} new starred repository(ies) (${result.found} found).`;
      }
    } catch (error) {
      showError(error);
    } finally {
      addingRepo = false;
      $('start').disabled = busy;
      $('add-repo').disabled = busy;
      $('add-owner').disabled = busy;
      $('add-starred').disabled = busy;
    }
  });
  $('clear-owners').addEventListener('click', async () => {
    $('clear-owners').disabled = true;
    try {
      owners = await downloader.clearOwners();
      renderOwners();
      $('error').textContent = '';
    } catch (error) {
      showError(error);
      renderOwners();
    }
  });
  $('sync-starred').addEventListener('change', async () => {
    const wanted = $('sync-starred').checked;
    $('sync-starred').disabled = true;
    try {
      $('sync-starred').checked = await downloader.setStarredSync(wanted);
      $('error').textContent = '';
    } catch (error) {
      $('sync-starred').checked = !wanted;
      showError(error);
    } finally {
      $('sync-starred').disabled = false;
    }
  });
  $('browse').addEventListener('click', async () => {
    $('browse').disabled = true;
    try {
      const folder = await downloader.chooseFolder();
      if (folder) $('folder').value = folder;
    } catch (error) { showError(error); }
    finally { $('browse').disabled = busy; }
  });
  $('reset-folder').addEventListener('click', async () => {
    $('reset-folder').disabled = true;
    try {
      $('folder').value = await downloader.resetFolder();
      $('error').textContent = '';
    } catch (error) { showError(error); }
    finally { $('reset-folder').disabled = busy; }
  });
  $('lan-toggle').addEventListener('click', async () => {
    $('lan-toggle').disabled = true;
    $('lan-no-code').disabled = true;
    $('lan-address-select').disabled = true;
    try {
      if (lanRunning) {
        await downloader.stopLan();
        showLan();
      } else {
        showLan(await downloader.startLan({
          allowWithoutCode: $('lan-no-code').checked,
          host: $('lan-address-select').value
        }));
      }
      $('error').textContent = '';
    } catch (error) { showError(error); }
    finally {
      $('lan-toggle').disabled = false;
      $('lan-no-code').disabled = lanRunning;
      $('lan-address-select').disabled = lanRunning || $('lan-address-select').options.length === 0
        || !$('lan-address-select').value;
    }
  });
  $('save-schedule').addEventListener('click', async () => {
    $('save-schedule').disabled = true;
    try {
      showSchedule(await downloader.saveSchedule({
        enabled: $('schedule-enabled').checked, time: $('schedule-time').value
      }));
      $('error').textContent = '';
    } catch (error) { showError(error); }
    finally { $('save-schedule').disabled = false; }
  });
  downloader.onRepositoriesUpdated(repos => {
    history = repos;
    renderHistory();
  });
  $('save-token').addEventListener('click', async () => {
    try {
      await downloader.saveToken($('token').value);
      await loadPreferences();
      $('token').value = '';
      $('detail').textContent = 'Shared token saved beside the app.';
      $('error').textContent = '';
    } catch (error) { showError(error); }
  });
  $('clear-token').addEventListener('click', async () => {
    try {
      await downloader.clearToken();
      await loadPreferences();
      $('token').value = '';
      $('detail').textContent = 'Saved token cleared.';
      $('error').textContent = '';
    } catch (error) { showError(error); }
  });
  $('select-all').addEventListener('click', () => document.querySelectorAll('.repo-check').forEach(el => { el.checked = true; }));
  $('clear-selection').addEventListener('click', () => document.querySelectorAll('.repo-check').forEach(el => { el.checked = false; }));
  $('remove-selected').addEventListener('click', async () => {
    if (busy) return;
    try {
      history = await downloader.removeRepos(checked());
      renderHistory();
    } catch (error) { showError(error); }
  });
  downloader.onProgress(({ stage, detail }) => {
    $('stage').textContent = stage;
    $('detail').textContent = detail;
  });
  $('cancel').addEventListener('click', () => downloader.cancel().catch(showError));
  function startBackup(stage) {
    setBusy(true);
    $('open').hidden = true;
    $('result').textContent = '';
    $('error').textContent = '';
    $('stage').textContent = stage;
    $('detail').textContent = '';
  }

  async function showResults({ results, cancelled }) {
    const completed = results.filter(result => result.ok);
    const saved = completed.filter(result => !result.skipped);
    const unchanged = completed.length - saved.length;
    const errors = results.flatMap(result => {
      const message = result.ok ? result.warning : result.error;
      return message ? [`${result.repo}: ${message}`] : [];
    });
    const newReleases = completed.reduce((total, result) => total + result.releases, 0);
    const skippedReleases = completed.reduce((total, result) => total + result.skippedReleases, 0);
    $('result').textContent = `${saved.length} repository ZIP(s) saved. ${saved.map(result => result.filename).join(', ')} ` +
      `${unchanged} unchanged. Release ZIPs: ${newReleases} new, ${skippedReleases} already saved.`;
    $('error').textContent = errors.join('\n');
    $('stage').textContent = cancelled ? 'Cancelled' : errors.length ? 'Completed with errors' : 'Complete';
    $('detail').textContent = '';
    $('open').hidden = completed.length === 0;
    try {
      history = (await downloader.loadPreferences()).repos;
      renderHistory();
    } catch (error) {
      $('error').textContent = [...errors, error.message].join('\n');
    }
  }

  downloader.onScheduledBackup(async message => {
    if (message.starting) {
      startBackup('Starting scheduled backup');
      showSchedule(message.schedule);
      return;
    }
    try {
      if (message.error) {
        $('stage').textContent = 'Scheduled backup failed';
        showError(new Error(message.error));
      } else {
        await showResults(message);
      }
    } finally {
      setBusy(false);
    }
  });

  function looksLikeRepo(value) {
    return /^(?:https:\/\/github\.com\/|git@github\.com:)?[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_.-]{1,104}\/?$/i
      .test(value.trim());
  }
  $('start').addEventListener('click', async () => {
    if (busy) return;
    const repos = checked();
    const typed = $('repo').value.trim();
    if (typed && looksLikeRepo(typed)) {
      repos.push(typed);
    } else if (typed && !repos.length) {
      $('error').textContent =
        'That looks like an account name, not a repository. Click "Add all from user" to add all its repos, or enter a full owner/repo.';
      return;
    }
    if (!repos.length) {
      $('error').textContent = 'Enter a repository URL or select a repository from the list.';
      return;
    }
    startBackup('Starting');
    try {
      await showResults(await downloader.archiveMany({
        repos, token: $('token').value, useSavedToken: $('use-saved').checked,
        latestReleaseOnly: $('latest-release-only').checked
      }));
    } catch (error) {
      $('stage').textContent = 'Failed';
      showError(error);
    } finally {
      setBusy(false);
    }
  });
  $('open').addEventListener('click', () => downloader.openFolder().catch(showError));
})();
