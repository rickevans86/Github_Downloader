'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');
const archiver = require('archiver');
function parseRepo(raw) {
  const text = String(raw || '').trim();
  const match = text.match(/^(?:https:\/\/github\.com\/|git@github\.com:)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i);
  if (!match || match[1] === '.' || match[2] === '.') throw new Error('Enter a GitHub URL such as https://github.com/owner/repo');
  return { owner: match[1], repo: match[2] };
}
function stamp(d) {
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}
function cleanFilename(s) { return s.replace(/[^a-zA-Z0-9_.-]/g, '_').toLowerCase(); }
function git(args, cwd, token, report) {
  return new Promise((resolve, reject) => {
    const safeEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
    if (token) {
      safeEnv.GIT_CONFIG_COUNT = '1';
      safeEnv.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader';
      safeEnv.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
    }
    const child = spawn('git', args, { cwd, env: safeEnv, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    let stderr = '';
    child.stderr.on('data', (data) => {
      stderr = (stderr + data.toString()).slice(-6000);
      const line = data.toString().trim();
      if (line && !/authorization|token|password/i.test(line)) report(line.slice(0, 200));
    });
    child.on('error', (err) => reject(new Error(`Cannot start Git. Install Git for Windows and ensure git is on PATH. ${err.message}`)));
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(`Git exited with code ${code}. ${token ? 'Check repository access and token permissions. ' : ''}${stderr.replaceAll(token || '\u0000', '[REDACTED]').slice(-400)}`)));
  });
}
async function api(endpoint, token, accept = 'application/vnd.github+json') {
  const response = await fetch(`https://api.github.com${endpoint}`, { headers: {
    'Accept': accept, 'User-Agent': 'Github-Downloader-Electron', 'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  }, redirect: 'follow' });
  if (!response.ok) throw new Error(`GitHub API returned HTTP ${response.status} for ${endpoint}. ${response.status === 403 ? 'Check API rate limits or token permissions.' : ''}`);
  return response;
}
async function listAll(endpoint, token) {
  const all = [];
  for (let page = 1; ; page++) {
    const separator = endpoint.includes('?') ? '&' : '?';
    const response = await api(`${endpoint}${separator}per_page=100&page=${page}`, token);
    const batch = await response.json();
    if (!Array.isArray(batch)) throw new Error('Unexpected GitHub API response.');
    all.push(...batch);
    if (batch.length < 100) break;
    if (page >= 1000) throw new Error('Too many pages of GitHub releases.');
  }
  return all;
}
function safeAssetName(name) {
  const base = path.basename(String(name || 'asset.bin').replaceAll('\\','/'));
  return base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'asset.bin';
}
async function saveAsset(owner, repo, releaseId, asset, folder, token) {
  const endpoint = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/assets/${asset.id}`;
  let response = await api(endpoint, token, 'application/octet-stream');
  if ((response.headers.get('content-type') || '').includes('json')) {
    response = await fetch(asset.browser_download_url, { headers: {
      'User-Agent': 'Github-Downloader-Electron', ...(token ? { Authorization: `Bearer ${token}` } : {})
    }});
    if (!response.ok) throw new Error(`Asset download failed (HTTP ${response.status}): ${asset.name}`);
  }
  if (!response.body) throw new Error(`Empty download response for ${asset.name}`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(path.join(folder, `${asset.id}_${safeAssetName(asset.name)}`)));
}
async function zipDirectory(source, output) {
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(output, { flags: 'wx' });
    const archive = archiver('zip', { zlib: { level: 6 } });
    out.on('close', resolve);
    out.on('error', reject);
    archive.on('error', reject);
    archive.on('warning', reject);
    archive.pipe(out);
    archive.directory(source, false);
    archive.finalize().catch(reject);
  });
}
async function runArchive(input, report) {
  const { owner, repo } = parseRepo(input?.repo);
  const token = String(input?.token || '').trim();
  const folder = String(input?.folder || '');
  if (!folder || !path.isAbsolute(folder)) throw new Error('Choose a valid destination folder.');
  const info = await fsp.stat(folder).catch(() => null);
  if (!info?.isDirectory()) throw new Error('Destination folder does not exist.');
  const startTime = new Date();
  const filename = `${cleanFilename(owner)}_${cleanFilename(repo)}(${stamp(startTime)}).zip`;
  const output = path.join(folder, filename);
  if (fs.existsSync(output)) throw new Error(`File already exists: ${filename}. Wait one minute and retry or move the existing file.`);
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'github-downloader-'));
  const stage = path.join(temp, 'archive');
  await fsp.mkdir(stage);
  let completed = false;
  try {
    report({ stage: 'Repository', detail: 'Checking GitHub access...' });
    const metadata = await (await api(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, token)).json();
    const remote = `https://github.com/${owner}/${repo}.git`;
    report({ stage: 'Source', detail: 'Cloning the default branch and working files...' });
    await git(['clone', '--progress', remote, path.join(stage, 'source')], temp, token, (line) => report({stage:'Source',detail:line}));
    report({ stage: 'History', detail: 'Cloning all Git refs, branches, and tags into a bare mirror...' });
    await git(['clone', '--mirror', '--progress', remote, path.join(stage, 'git-mirror.git')], temp, token, (line) => report({stage:'History',detail:line}));
    report({ stage: 'Releases', detail: 'Finding all published GitHub releases...' });
    const releases = await listAll(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases`, token);
    const releaseRoot = path.join(stage, 'releases');
    await fsp.mkdir(releaseRoot);
    let assetCount = 0;
    for (let i = 0; i < releases.length; i++) {
      const release = releases[i];
      const dir = path.join(releaseRoot, `${String(i+1).padStart(3,'0')}_${safeAssetName(release.tag_name || `release_${release.id}`)}`);
      await fsp.mkdir(dir);
      await fsp.writeFile(path.join(dir, 'release.json'), JSON.stringify(release, null, 2));
      const assets = await listAll(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/${release.id}/assets`, token);
      for (let j = 0; j < assets.length; j++) {
        report({stage:'Releases',detail:`Release ${i+1}/${releases.length}: asset ${j+1}/${assets.length} (${assets[j].name})`});
        await saveAsset(owner, repo, release.id, assets[j], dir, token);
        assetCount++;
      }
    }
    await fsp.writeFile(path.join(stage, 'repository.json'), JSON.stringify(metadata, null, 2));
    await fsp.writeFile(path.join(stage, 'ARCHIVE_INFO.txt'), [
      `Repository: ${owner}/${repo}`, `Archived at: ${startTime.toISOString()}`,
      `Default branch: ${metadata.default_branch}`, `Releases: ${releases.length}`, `Release assets: ${assetCount}`,
      '', 'source/ contains the default branch working tree and its .git directory.',
      'git-mirror.git/ contains all Git refs, branches, tags and full Git history.',
      'releases/ contains release metadata and downloaded assets.',
      '', 'Git LFS objects and submodule contents are NOT included automatically.',
      'GitHub Actions artifacts, packages, wikis and deleted releases are not included.'
    ].join('\n'));
    report({ stage: 'ZIP', detail: 'Compressing archive...' });
    await zipDirectory(stage, output);
    completed = true;
    report({ stage: 'Complete', detail: filename });
    return { filename, output, folder, releases: releases.length, assets: assetCount };
  } finally {
    await fsp.rm(temp, { recursive: true, force: true }).catch(() => {});
    if (!completed) await fsp.rm(output, { force: true }).catch(() => {});
  }
}
module.exports = { runArchive, parseRepo, stamp };
