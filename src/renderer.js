'use strict';
const $ = id => document.getElementById(id);
let busy = false, history = [];
const checked = () => [...document.querySelectorAll('.repo-check:checked')].map(el => el.value);
function renderHistory() {
  $('history').replaceChildren();
  if (!history.length) { $('history').textContent = 'No previous repositories yet.'; return; }
  for (const repo of history) {
    const label = document.createElement('label');
    const box = document.createElement('input'); box.type='checkbox'; box.className='repo-check'; box.value=repo;
    label.append(box, document.createTextNode(repo)); $('history').append(label);
  }
}
window.downloader.loadPreferences().then(prefs => {
  history = prefs.repos; $('folder').value = prefs.folder;
  $('token').value = prefs.token; $('remember').checked = !!prefs.token;
  renderHistory();
}).catch(e => { $('error').textContent = e.message; });
$('browse').addEventListener('click', async () => {
  const folder = await window.downloader.chooseFolder();
  if (folder) { $('folder').value = folder; await window.downloader.saveFolder(folder); }
});
$('save-token').addEventListener('click', async () => {
  try {
    await window.downloader.saveToken($('remember').checked ? $('token').value : '');
    $('detail').textContent = $('remember').checked ? 'Token saved securely.' : 'Saved token cleared.';
    $('error').textContent = '';
  } catch(e) { $('error').textContent = e.message; }
});
$('select-all').addEventListener('click', () => document.querySelectorAll('.repo-check').forEach(el => el.checked=true));
$('clear-selection').addEventListener('click', () => document.querySelectorAll('.repo-check').forEach(el => el.checked=false));
$('remove-selected').addEventListener('click', async () => {
  if (busy) return;
  try { history = await window.downloader.removeRepos(checked()); renderHistory(); }
  catch(e) { $('error').textContent = e.message; }
});
window.downloader.onProgress(({stage,detail}) => { $('stage').textContent = stage; $('detail').textContent = detail; });
$('start').addEventListener('click', async () => {
  if (busy) return;
  const repos = checked();
  if ($('repo').value.trim()) repos.push($('repo').value.trim());
  if (!repos.length) { $('error').textContent = 'Enter a repository URL or select a previous repository.'; return; }
  busy = true; $('start').disabled=true; $('browse').disabled=true; $('open').hidden=true;
  $('result').textContent=''; $('error').textContent=''; $('stage').textContent='Starting';
  try {
    const results = await window.downloader.archiveMany({repos,token:$('token').value,folder:$('folder').value});
    const good = results.filter(r=>r.ok), bad = results.filter(r=>!r.ok);
    $('result').textContent = `${good.length} archive(s) saved. ${good.map(r=>r.filename).join(', ')}`;
    if (bad.length) $('error').textContent = bad.map(r=>`${r.repo}: ${r.error}`).join(' | ');
    $('stage').textContent = bad.length ? 'Completed with errors' : 'Complete';
    $('open').hidden = good.length === 0;
    history = (await window.downloader.loadPreferences()).repos;
    renderHistory();
  } catch(e) { $('stage').textContent='Failed'; $('error').textContent=e.message || String(e); }
  finally { busy=false; $('start').disabled=false; $('browse').disabled=false; }
});
$('open').addEventListener('click', () => window.downloader.openFolder($('folder').value));
