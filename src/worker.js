'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { openPromise } = require('yauzl');
const { spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');
const { ZipArchive } = require('archiver');
const lockfile = require('proper-lockfile');
const { listReleaseArchives, releaseFilename } = require('./release-archives');
function parseRepo(raw) {
  const match = typeof raw === 'string' && raw.trim().match(
    /^(?:https:\/\/github\.com\/|git@github\.com:)?([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9_.-]{1,104})\/?$/i
  );
  const repo = match && match[2].replace(/\.git$/i, '');
  if (!repo || repo === '.' || repo === '..' || repo.length > 100) {
    throw new Error('Enter a GitHub URL such as https://github.com/owner/repo.');
  }
  return { owner: match[1], repo };
}
function parseOwner(raw) {
  const match = typeof raw === 'string' && raw.trim().match(
    /^(?:https:\/\/github\.com\/|git@github\.com:)?([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)(?:\/[a-z0-9_.-]{1,104})?\/?$/i
  );
  if (!match) throw new Error('Enter a GitHub username or organisation such as rickevans86.');
  return match[1];
}
// Lists every repository owned by `owner` that the token can see. When the token
// belongs to that same account, /user/repos returns its private repositories too.
// Forks are owned repositories, so they are included.
async function listOwnerRepos(owner, token, signal) {
  const target = parseOwner(owner);
  let repositories;
  if (token) {
    let login;
    try {
      login = (await (await api('/user', token, signal)).json())?.login;
    } catch {
      login = undefined;
    }
    if (typeof login === 'string' && login.toLowerCase() === target.toLowerCase()) {
      repositories = await listAll('/user/repos?affiliation=owner&sort=full_name', token, signal);
    }
  }
  if (!repositories) {
    repositories = await listAll(`/users/${encodeURIComponent(target)}/repos?type=owner&sort=full_name`, token, signal);
  }
  const repos = [];
  for (const entry of repositories) {
    if (entry && typeof entry.full_name === 'string'
        && entry.owner && typeof entry.owner.login === 'string'
        && entry.owner.login.toLowerCase() === target.toLowerCase()) {
      repos.push(entry.full_name);
    }
  }
  return { owner: repos.length ? repos[0].split('/')[0] : target, repos };
}
// Lists every repository the token's own account has starred (/user/starred).
// A token is required, since stars belong to an authenticated user.
async function listStarredRepos(token, signal) {
  if (!token) throw new Error('A GitHub token is required to import starred repositories.');
  const repositories = await listAll('/user/starred?sort=created', token, signal);
  const repos = [];
  for (const entry of repositories) {
    if (entry && typeof entry.full_name === 'string') repos.push(entry.full_name);
  }
  return repos;
}
function stamp(d) {
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}
function gitFailureHint(stderr, operation) {
  if (/authentication failed|repository not found|could not read username|requested url returned error: (?:401|403|404)/i.test(stderr)) {
    return 'Check that the GitHub token includes this repository and Contents: Read permission.';
  }
  if (/certificate|SSL|schannel/i.test(stderr)) return 'Git could not verify the HTTPS connection. Check Git for Windows certificate and proxy settings.';
  if (/could not resolve|failed to connect|timed out|connection reset|operation too slow/i.test(stderr)) {
    return 'Git could not connect to GitHub. Check your network and proxy settings.';
  }
  if (/filename too long|invalid path|unable to create file/i.test(stderr)) {
    return 'Git could not create a working file. Check Windows path restrictions and available disk space.';
  }
  if (/no space left|disk full|not enough space/i.test(stderr)) return 'Free disk space in the Windows temporary directory and retry.';
  return ['fetch the repository history', 'check repository refs'].includes(operation)
    ? 'Check the GitHub token, network connection and Git for Windows settings.'
    : 'Check the Windows temporary folder permissions, available space and Git for Windows settings.';
}

function git(args, cwd, token, report, signal, operation, captureOutput = false) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : os.devNull, GIT_LFS_SKIP_SMUDGE: '1' };
    for (const key of Object.keys(env)) {
      if (/^GIT_(?:TRACE|CONFIG|DIR$|WORK_TREE$|INDEX_FILE$|OBJECT_DIRECTORY$|ALTERNATE_OBJECT_DIRECTORIES$|EXEC_PATH$)/i.test(key) && key !== 'GIT_CONFIG_GLOBAL') {
        delete env[key];
      }
    }
    if (token) {
      env.GIT_CONFIG_COUNT = '1';
      env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader';
      env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
    }
    const bundledGit = process.platform === 'win32' && process.resourcesPath && !process.defaultApp;
    const gitExecutable = bundledGit ? path.join(process.resourcesPath, 'git', 'cmd', 'git.exe') : 'git';
    const child = spawn(gitExecutable, [
      '-c', 'http.followRedirects=false', '-c', 'http.lowSpeedLimit=1', '-c', 'http.lowSpeedTime=90', ...args
    ], {
      cwd, env, signal, windowsHide: true, stdio: ['ignore', captureOutput ? 'pipe' : 'ignore', 'pipe']
    });
    const output = [];
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', chunk => output.push(chunk));
    let spawnError;
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', data => {
      stderr = (stderr + data).slice(-8192);
      const progress = data.match(/(?:Receiving objects|Resolving deltas|Updating files): +[0-9]+%/g);
      if (progress) report(progress.at(-1));
    });
    child.on('error', error => { spawnError = error; });
    child.on('close', code => {
      if (signal?.aborted) return reject(signal.reason);
      if (spawnError) {
        const code = spawnError.code ? ` (${spawnError.code})` : '';
        if (!bundledGit) {
          return reject(new Error(`Cannot start Git${code}. Install Git and ensure it is on PATH for development.`));
        }
        const present = fs.existsSync(gitExecutable);
        return reject(new Error(present
          ? `Could not start the bundled Git executable${code}. Windows blocked it from running — check antivirus or quarantine, or right-click the app and Unblock it, then re-extract or reinstall GitHub Downloader. Path: ${gitExecutable}`
          : `The bundled Git executable is missing${code}. Fully extract the ZIP to a folder before running the portable app, or reinstall GitHub Downloader. Expected at: ${gitExecutable}`));
      }
      if (code !== 0) return reject(new Error(
        `Git could not ${operation} (exit ${code}). ${gitFailureHint(stderr, operation)}`
      ));
      resolve(output.join(''));
    });
  });
}

async function api(endpoint, token, signal, accept = 'application/vnd.github+json', allowNotFound = false) {
  const url = new URL(endpoint, 'https://api.github.com');
  if (url.origin !== 'https://api.github.com') throw new Error('Unexpected GitHub API URL.');
  const requestSignal = AbortSignal.any([AbortSignal.timeout(15 * 60_000), ...(signal ? [signal] : [])]);
  let response;
  try {
    response = await fetch(url, { headers: {
      Accept: accept, 'User-Agent': 'Github-Downloader-Electron', 'X-GitHub-Api-Version': '2022-11-28',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }, redirect: 'follow', signal: requestSignal });
  } catch {
    signal?.throwIfAborted();
    throw new Error('GitHub request failed. Check your connection and try again.');
  }
  if (response.ok || (allowNotFound && response.status === 404)) return response;
  await response.body?.cancel();
  const { status, headers } = response;
  if (status === 429 || (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')))) {
    throw new Error('GitHub API rate limit reached. Try again later or use a token for public repositories.');
  }
  if (status === 401) throw new Error('GitHub rejected the token. Check that it is valid and has not expired.');
  if (status === 403 || status === 404) {
    throw new Error(`GitHub denied access or could not find the repository or release (HTTP ${status}). Check the URL and token Contents permissions.`);
  }
  throw new Error(`GitHub API request failed (HTTP ${status}). Try again later.`);
}
async function listAll(endpoint, token, signal) {
  const all = [];
  for (let page = 1; ; page++) {
    const separator = endpoint.includes('?') ? '&' : '?';
    const response = await api(`${endpoint}${separator}per_page=100&page=${page}`, token, signal);
    const batch = await response.json();
    if (!Array.isArray(batch)) throw new Error('Unexpected GitHub API response.');
    all.push(...batch);
    if (!/;\s*rel="next"/.test(response.headers.get('link') || '')) break;
    if (page >= 1000) throw new Error('Too many pages of GitHub release data.');
  }
  return all;
}
function safeAssetName(name) {
  return Array.from(String(name || 'asset.bin')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')).slice(0, 50).join('')
    .replace(/[. ]+$/, '') || 'asset.bin';
}

function githubId(id) {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid GitHub release or asset ID.');
  return id;
}

async function saveAsset(owner, repo, asset, folder, token, signal) {
  const id = githubId(asset.id);
  const endpoint = `/repos/${owner}/${repo}/releases/assets/${id}`;
  let response = await api(endpoint, token, signal, 'application/octet-stream');
  const contentType = response.headers.get('content-type') || '';
  if (new URL(response.url).origin === 'https://api.github.com' &&
      !response.headers.has('content-disposition') && contentType.includes('json')) {
    // Some public API responses return metadata instead of bytes.
    await response.body?.cancel();
    const url = new URL(asset.browser_download_url);
    if (url.origin !== 'https://github.com' ||
        !url.pathname.toLowerCase().startsWith(`/${owner}/${repo}/releases/download/`.toLowerCase())) {
      throw new Error('Unexpected GitHub release download URL.');
    }
    response = await fetch(url, { signal: AbortSignal.any([
      AbortSignal.timeout(15 * 60_000), ...(signal ? [signal] : [])
    ]) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Asset download failed (HTTP ${response.status}). Check release access.`);
    }
  }
  if (!response.body) throw new Error('Empty release asset download response.');
  const file = path.join(folder, `${id}_${safeAssetName(asset.name)}`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(file, { flags: 'wx' }), { signal });
  if (!Number.isSafeInteger(asset.size) || (await fsp.stat(file)).size !== asset.size) {
    throw new Error(`Release asset ${id} failed size verification.`);
  }
}

async function zipDirectory(source, output, signal, comment) {
  const archive = new ZipArchive({ forceZip64: true, zlib: { level: 6 }, comment });
  archive.on('warning', error => archive.destroy(error));
  const writing = pipeline(archive, fs.createWriteStream(output, { flags: 'wx' }), { signal });
  try {
    archive.directory(source, false);
    archive.finalize().catch(error => archive.destroy(error));
    await writing;
  } finally {
    archive.abort();
  }
}

async function ensureDestination(folder) {
  if (!path.isAbsolute(folder)) throw new Error('Choose a valid ZIP destination with Browse.');
  try {
    if ((await fsp.stat(folder)).isDirectory()) return;
    throw new Error('The ZIP destination is a file. Choose a folder with Browse.');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      if (['EACCES', 'EPERM', 'ENOTDIR'].includes(error.code)) {
        throw new Error('The ZIP destination is inaccessible. Choose an available folder with Browse.');
      }
      throw error;
    }
  }
  try {
    await fsp.mkdir(folder);
  } catch (error) {
    if (error.code === 'EEXIST' && (await fsp.stat(folder).catch(() => null))?.isDirectory()) return;
    throw new Error('Could not create the ZIP destination. Check that its parent folder is accessible or choose an existing folder with Browse.');
  }
}

async function publishZip(source, output, signal, comment) {
  const pending = await fsp.mkdtemp(path.join(path.dirname(output), '.github-downloader-'));
  try {
    const stagedZip = path.join(pending, 'archive.part');
    await zipDirectory(source, stagedZip, signal, comment);
    signal?.throwIfAborted();
    try {
      await fsp.link(stagedZip, output);
    } catch (error) {
      if (error.code === 'EEXIST') {
        throw new Error(`File already exists: ${path.basename(output)}.`);
      }
      if (['EPERM', 'ENOTSUP', 'EXDEV', 'EOPNOTSUPP', 'ENOSYS'].includes(error.code)) {
        throw new Error('Destination must support hard links for safe archive publication. Choose a local NTFS folder.');
      }
      throw error;
    }
  } finally {
    await fsp.rm(pending, { recursive: true, force: true }).catch(() => {});
  }
}

async function latestRelease(endpoint, token, signal) {
  const response = await api(`${endpoint}/latest`, token, signal, undefined, true);
  if (response.status === 404) {
    await response.body?.cancel();
    return [];
  }
  return [await response.json()];
}

async function saveReleases({ owner, repo }, folder, temp, token, report, signal, latestOnly = false) {
  report({ stage: 'Releases', detail: 'Checking for releases to save...' });
  const endpoint = `/repos/${owner}/${repo}/releases`;
  const releases = await (latestOnly ? latestRelease(endpoint, token, signal) : listAll(endpoint, token, signal));
  const counts = { releases: 0, skippedReleases: 0, assets: 0 };
  const root = path.join(folder, 'Releases');
  await ensureDestination(root);
  if (!releases.length) return counts;

  let unlock;
  try {
    unlock = await lockfile.lock(root, { retries: { retries: 4, minTimeout: 250 } });
  } catch {
    throw new Error('Could not lock the Releases folder. Retry after other copies finish backing up this repository.');
  }
  try {
    const { archives, names } = await listReleaseArchives(root);
    for (const [index, release] of releases.entries()) {
      signal?.throwIfAborted();
      const id = githubId(release.id);
      const existing = archives.get(id);
      if (existing && existing !== `release-${id}.zip`) {
        counts.skippedReleases++;
        continue;
      }

      if (existing) names.delete(existing.toLowerCase());
      const filename = releaseFilename(release.tag_name, id, names);
      const output = path.join(root, filename);
      if (existing) {
        const previous = path.join(root, existing);
        if (filename !== existing) {
          await fsp.link(previous, output);
          await fsp.unlink(previous);
          archives.set(id, filename);
        }
        names.add(filename.toLowerCase());
        counts.skippedReleases++;
        continue;
      }

      const stage = await fsp.mkdtemp(path.join(temp, 'release-'));
      try {
        const assets = await listAll(`${endpoint}/${id}/assets`, token, signal);
        await fsp.writeFile(path.join(stage, 'release.json'), JSON.stringify(release, null, 2));
        await fsp.writeFile(path.join(stage, 'assets.json'), JSON.stringify(assets, null, 2));
        for (const [assetIndex, asset] of assets.entries()) {
          report({ stage: 'Releases', detail: `Release ${index + 1}/${releases.length}: asset ${assetIndex + 1}/${assets.length} (${asset.name})` });
          await saveAsset(owner, repo, asset, stage, token, signal);
        }
        await publishZip(stage, output, signal);
        names.add(filename.toLowerCase());
        archives.set(id, filename);
        counts.releases++;
        counts.assets += assets.length;
      } finally {
        await fsp.rm(stage, { recursive: true, force: true }).catch(() => {});
      }
    }
  } finally {
    await unlock();
  }
  return counts;
}

function repositoryFingerprint(metadata, refs) {
  const sortedRefs = refs.split(/\r?\n/).filter(Boolean).sort();
  const hash = createHash('sha256');
  hash.update(JSON.stringify([metadata.id, metadata.default_branch, sortedRefs]));
  return `repository-state-v1:${hash.digest('hex')}`;
}

async function lastRepositoryFingerprint(folder, repositoryName) {
  const latest = (await fsp.readdir(folder, { withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.startsWith(repositoryName) &&
      /^\(\d{8}-\d{4}\)\.zip$/.test(entry.name.slice(repositoryName.length)))
    .map(entry => entry.name).sort().at(-1);
  if (!latest) return null;
  const zip = await openPromise(path.join(folder, latest)).catch(() => null);
  if (!zip) return null;
  try {
    return /^repository-state-v1:[0-9a-f]{64}$/.test(zip.comment) ? zip.comment : null;
  } finally {
    zip.close();
  }
}

async function runArchive(input, report, signal) {
  const { owner, repo } = parseRepo(input?.repo);
  const token = (input?.token ?? '').trim();
  if (!/^[!-~]{0,4096}$/.test(token)) throw new Error('Invalid GitHub token format.');
  const folder = String(input?.folder || '');
  await ensureDestination(folder);
  const startTime = new Date();
  let filename;
  let output;
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'github-downloader-'));
  const stage = path.join(temp, 'archive');
  try {
    await fsp.mkdir(stage);
    report({ stage: 'Repository', detail: 'Checking GitHub access...' });
    const metadata = await (await api(`/repos/${owner}/${repo}`, token, signal)).json();
    const canonical = parseRepo(metadata.full_name);
    const remote = `https://github.com/${canonical.owner}/${canonical.repo}.git`;
    const mirror = path.join(stage, 'git-mirror.git');
    const source = path.join(stage, 'source');
    const repositoryName = `${canonical.owner}_${canonical.repo}`;
    const repositoryFolder = path.join(folder, repositoryName.replace(/\.+$/, dots => '%2E'.repeat(dots.length)));
    await ensureDestination(repositoryFolder);
    const lastFingerprint = await lastRepositoryFingerprint(repositoryFolder, repositoryName);
    if (lastFingerprint) {
      report({ stage: 'History', detail: 'Checking Git refs for changes...' });
      const refs = await git(['ls-remote', '--refs', remote], temp, token, () => {}, signal,
        'check repository refs', true);
      if (repositoryFingerprint(metadata, refs) === lastFingerprint) {
        const releaseCounts = await saveReleases(canonical, repositoryFolder, temp, token, report, signal, input.latestReleaseOnly === true);
        report({ stage: 'Complete', detail: 'Repository unchanged. Skipped the repository ZIP.' });
        return { skipped: true, folder: repositoryFolder, ...releaseCounts };
      }
    }
    filename = `${repositoryName}(${stamp(startTime)}).zip`;
    output = path.join(repositoryFolder, filename);
    if (await fsp.stat(output).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    })) throw new Error(`File already exists: ${filename}. Retry next minute or move the existing file.`);

    report({ stage: 'History', detail: 'Cloning the Git mirror...' });
    await git(['clone', '--mirror', '--progress', remote, mirror], temp, token,
      detail => report({ stage: 'History', detail }), signal, 'fetch the repository history');
    const mirrorRefs = await git(['--git-dir=' + mirror, 'for-each-ref', '--format=%(objectname)%09%(refname)'],
      temp, '', () => {}, signal, 'read the mirror refs', true);
    report({ stage: 'Source', detail: 'Checking out the default branch from the mirror...' });
    await git(['clone', '--shared', '-c', 'core.longpaths=true', '-c', 'core.symlinks=false', '-c', 'core.protectNTFS=true', mirror, source],
      temp, '', detail => report({ stage: 'Source', detail }), signal, 'check out the working files');
    await fsp.rm(path.join(source, '.git'), { recursive: true, force: true });
    const releaseCounts = await saveReleases(canonical, repositoryFolder, temp, token, report, signal, input.latestReleaseOnly === true);
    await fsp.writeFile(path.join(stage, 'repository.json'), JSON.stringify(metadata, null, 2));
    await fsp.writeFile(path.join(stage, 'ARCHIVE_INFO.txt'), [
      `Repository: ${owner}/${repo}`, `Archived at: ${startTime.toISOString()}`,
      `Default branch: ${metadata.default_branch}`,
      '', 'source/ contains the default branch working files.',
      'git-mirror.git/ contains all Git refs, branches, tags and full Git history.',
      'GitHub releases are saved as separate ZIPs in the destination Releases folder.',
      '', 'Git LFS objects and submodule contents are NOT included automatically.',
      'GitHub Actions artifacts, packages, wikis and deleted releases are not included.'
    ].join('\n'));
    report({ stage: 'ZIP', detail: 'Compressing archive...' });
    await publishZip(stage, output, signal, repositoryFingerprint(metadata, mirrorRefs));
    report({ stage: 'Complete', detail: filename });
    return { filename, output, folder: repositoryFolder, ...releaseCounts };
  } finally {
    await fsp.rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}
module.exports = { runArchive, parseRepo, parseOwner, listOwnerRepos, listStarredRepos, stamp, listAll, zipDirectory, saveReleases };
