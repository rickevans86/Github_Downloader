'use strict';
const element = id => document.getElementById(id);
const selected = new Set();
let signature;
let configured = false;

async function request(route, body) {
  const response = await fetch('/api/' + route, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function renderRepos(repos) {
  const current = JSON.stringify(repos);
  if (signature === current) return;
  signature = current;
  for (const repo of selected) if (!repos.includes(repo)) selected.delete(repo);
  element('repos').replaceChildren(...repos.map(repo => {
    const item = document.createElement('li');
    const label = document.createElement('label');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.value = repo;
    check.checked = selected.has(repo);
    check.addEventListener('change', () => {
      if (check.checked) selected.add(repo);
      else selected.delete(repo);
    });
    label.append(check, ' ' + repo);
    const remove = document.createElement('button');
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', 'Remove ' + repo);
    remove.addEventListener('click', () => act(remove, 'remove', { repo }));
    item.append(label, remove);
    return item;
  }));
  if (!repos.length) element('repos').textContent = 'No saved repositories.';
}

async function refresh() {
  const { repos, status, schedule } = await request('state');
  renderRepos(repos);
  for (const id of ['backup-selected', 'backup-all']) element(id).disabled = status.running;
  element('cancel').hidden = !status.running;
  element('status').textContent = [status.stage, status.repo, status.detail,
    status.running ? `${status.results.length}/${status.total} finished` : ''].filter(Boolean).join(' · ');
  element('results').replaceChildren(...status.results.map(result => {
    const item = document.createElement('li');
    item.textContent = result.repo + ' — ' + (result.ok
      ? (result.skipped ? 'Unchanged' : result.filename) + ` · ${result.releases ?? 0} new releases`
      : result.error);
    return item;
  }));
  if (!configured) {
    element('enabled').checked = schedule.enabled;
    element('time').value = schedule.time;
    configured = true;
  }
  element('next').textContent = schedule.next ? 'Next backup: ' +
    new Date(schedule.next).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    + ' (displayed in this device’s time zone)' : 'Daily backups are off.';
}

async function act(button, route, body, after) {
  button.disabled = true;
  try {
    await request(route, body);
    element('error').textContent = '';
    after?.();
  } catch (error) {
    element('error').textContent = error.message;
  } finally {
    button.disabled = false;
    await refresh().catch(error => { element('error').textContent = error.message; });
  }
}

function bindForm(id, getBody, clear) {
  element(id).addEventListener('submit', event => {
    event.preventDefault();
    act(event.submitter, id, getBody(), clear);
  });
}
bindForm('add', () => ({ repo: element('repo').value }), () => { element('repo').value = ''; });
bindForm('import-owner', () => ({ owner: element('owner').value }));
bindForm('schedule', () => ({ enabled: element('enabled').checked, time: element('time').value }));
element('import-starred').addEventListener('click', event => act(event.currentTarget, 'import-starred', {}));
element('cancel').addEventListener('click', event => act(event.currentTarget, 'cancel', {}));
for (const mode of ['selected', 'all']) element('backup-' + mode).addEventListener('click', event => {
  const body = { latestOnly: element('latest').checked };
  if (mode === 'selected') body.repos = [...selected];
  act(event.currentTarget, 'backup', body);
});
for (const [id, check] of [['select-all', true], ['select-none', false]]) {
  element(id).addEventListener('click', () => {
    selected.clear();
    for (const input of element('repos').querySelectorAll('input')) {
      input.checked = check;
      if (check) selected.add(input.value);
    }
  });
}
async function poll() {
  try { await refresh(); }
  catch (error) { element('status').textContent = error.message; }
  setTimeout(poll, 3000);
}
poll();
